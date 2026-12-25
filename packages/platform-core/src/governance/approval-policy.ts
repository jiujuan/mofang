// Pure approval decision rules: precheck authorization, precheck outcome planning and commit-time guards.
import { isLiveExecutionState } from '@mofang/contracts/public'
import type { ToolPolicySnapshot } from '@mofang/contracts/internal'
import { PlatformError } from '../kernel/errors.js'
import { authorizeApprovalDecision } from '../identity/approval-policy.js'
import type { LocalActor } from '../identity/local-identity.js'
import type { ApprovalRecord, PendingApprovalTransition } from './approval-repo.js'

export type ApprovalPrecheckResult =
  | { kind: 'ready' }
  | { kind: 'throw'; error: PlatformError }
  | {
      kind: 'commit_and_reject'
      write:
        | { type: 'expire_bulk'; now: number }
        | { type: 'invalidate_one'; approvalId: string; now: number; reason: string }
      audit: { outcome: 'Expired' | 'Invalidated'; reasonCode: string }
      error: PlatformError
      settle: { id: string; decision: 'reject'; reason: 'approval_timed_out' | 'approval_invalidated' }
    }

export function approvalBindingMatches(
  approval: Pick<ApprovalRecord, 'commandId' | 'generation'>,
  row: { start: { id: string; generation: string | null }; execution: { state: string } } | undefined,
): boolean {
  return Boolean(row && row.start.id === approval.commandId && row.start.generation === approval.generation &&
    isLiveExecutionState(row.execution.state))
}

export function approvalRiskMatches(
  approval: Pick<ApprovalRecord, 'toolName' | 'riskLevel'>,
  policy: ToolPolicySnapshot | undefined,
): boolean {
  const binding = policy?.tools.find(tool => tool.tool_id === approval.toolName)
  return Boolean(binding && binding.risk_level === approval.riskLevel)
}

// Kept separate so callers only consume clock() after actor authorization succeeds.
export function authorizeApprovalPrecheckActor(input: {
  approval: ApprovalRecord | undefined
  actor: LocalActor
  review: boolean
  decision: 'approve' | 'reject'
}): PlatformError | undefined {
  const { approval, actor, review, decision } = input
  if (!approval || (approval.requesterId !== actor.actorId && !review)) {
    return new PlatformError('APPROVAL_NOT_ALLOWED')
  }
  try {
    authorizeApprovalDecision({
      actor, requesterId: approval.requesterId, risk: approval.riskLevel, decision,
    })
    return undefined
  } catch (error) {
    if (error instanceof PlatformError) return error
    throw error
  }
}

export function evaluateApprovalPrecheck(input: {
  approval: ApprovalRecord | undefined
  actor: LocalActor
  input: { decision: 'approve' | 'reject'; expectedRevision: number; argumentsHash: string }
  now: number
  row: Parameters<typeof approvalBindingMatches>[1]
  policy: ToolPolicySnapshot | undefined
}): ApprovalPrecheckResult {
  const { approval, now } = input
  if (!approval) return { kind: 'throw', error: new PlatformError('APPROVAL_NOT_ALLOWED') }
  if (approval.status !== 'Pending') {
    return { kind: 'throw', error: new PlatformError('APPROVAL_ALREADY_DECIDED') }
  }
  if (approval.expiresAt <= now) {
    return {
      kind: 'commit_and_reject',
      write: { type: 'expire_bulk', now },
      audit: { outcome: 'Expired', reasonCode: 'approval_timed_out' },
      error: new PlatformError('APPROVAL_EXPIRED'),
      settle: { id: approval.id, decision: 'reject', reason: 'approval_timed_out' },
    }
  }
  if (approval.argumentsHash !== input.input.argumentsHash) {
    return {
      kind: 'commit_and_reject',
      write: { type: 'invalidate_one', approvalId: approval.id, now, reason: 'approval_invalidated' },
      audit: { outcome: 'Invalidated', reasonCode: 'approval_invalidated' },
      error: new PlatformError('APPROVAL_INVALIDATED', [{ field: 'arguments_hash', code: 'changed' }]),
      settle: { id: approval.id, decision: 'reject', reason: 'approval_invalidated' },
    }
  }
  if (approval.revision !== input.input.expectedRevision) {
    return {
      kind: 'throw',
      error: new PlatformError('REVISION_CONFLICT', [{ field: 'expected_revision', code: 'stale' }]),
    }
  }
  if (!approvalBindingMatches(approval, input.row) || !approvalRiskMatches(approval, input.policy)) {
    return {
      kind: 'commit_and_reject',
      write: { type: 'invalidate_one', approvalId: approval.id, now, reason: 'approval_invalidated' },
      audit: { outcome: 'Invalidated', reasonCode: 'approval_invalidated' },
      error: new PlatformError('APPROVAL_INVALIDATED'),
      settle: { id: approval.id, decision: 'reject', reason: 'approval_invalidated' },
    }
  }
  return { kind: 'ready' }
}

export function approvalCommitGuardPasses(
  current: ApprovalRecord | undefined,
  input: { expectedRevision: number; argumentsHash: string },
  row: Parameters<typeof approvalBindingMatches>[1],
): boolean {
  return Boolean(current && current.status === 'Pending' && current.revision === input.expectedRevision &&
    current.argumentsHash === input.argumentsHash && approvalBindingMatches(current, row))
}

export function planBulkApprovalExpiry(now: number): PendingApprovalTransition {
  return { filter: { scope: 'expired_before', now }, patch: { status: 'Expired', decidedAt: null, decisionReason: null } }
}

export function planSingleApprovalExpiry(approvalId: string, now: number): PendingApprovalTransition {
  return {
    filter: { scope: 'approval', approvalId },
    patch: { status: 'Expired', decidedAt: now, decisionReason: 'approval_timed_out' },
  }
}

export function planApprovalCancellation(executionId: string, now: number): PendingApprovalTransition {
  return {
    filter: { scope: 'execution', executionId },
    patch: { status: 'Cancelled', decidedAt: now, decisionReason: 'execution_stopped' },
  }
}

export function planApprovalInvalidation(approvalId: string, now: number, reason: string): PendingApprovalTransition {
  return {
    filter: { scope: 'approval', approvalId },
    patch: { status: 'Invalidated', decidedAt: now, decisionReason: reason },
  }
}

export function planApprovalDecision(input: {
  decision: 'approve' | 'reject'
  actorId: string
  now: number
  expectedRevision: number
  approvalId: string
}) {
  const code = input.decision === 'approve' ? 'approval_granted' : 'approval_rejected'
  return {
    approvalId: input.approvalId,
    expectedRevision: input.expectedRevision,
    status: input.decision === 'approve' ? ('Approved' as const) : ('Rejected' as const),
    decidedAt: input.now,
    decidedBy: input.actorId,
    reason: code,
    decisionCode: code,
  }
}

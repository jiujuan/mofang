// Approval decision command adapter: one idempotency key per confirmed decision. A lost reply is reconciled by
// replaying the same key because approvals.decide returns the stored receipt for a replayed request.
import { approvalDecideOperation, type ApprovalDecisionResult, type ApprovalView, type OperationInput } from '@mofang/contracts/public'
import type { PlatformClient } from '@mofang/client'
import { connectionLostMessage, parseApiError, withDiagnostic, type CommandFailure } from '../lib/command-error.js'
import type { CommandFlowAdapter, CommandIntent } from './command-flow.js'

export interface ApprovalDecisionIntent extends CommandIntent {
  input: OperationInput<typeof approvalDecideOperation>
}

export function approvalDecisionIntent(
  approval: Pick<ApprovalView, 'approval_id' | 'revision' | 'arguments_hash'>,
  decision: 'approve' | 'reject',
  reason?: string,
): ApprovalDecisionIntent {
  const trimmed = reason?.trim()
  return {
    operation: approvalDecideOperation.name,
    key: crypto.randomUUID(),
    requestId: crypto.randomUUID(),
    input: {
      approval_id: approval.approval_id,
      decision,
      expected_revision: approval.revision,
      arguments_hash: approval.arguments_hash,
      ...(trimmed ? { reason: trimmed.slice(0, 256) } : {}),
    },
  }
}

const approvalErrorMessages: Readonly<Record<string, string>> = {
  APPROVAL_EXPIRED: '确认请求已过期，不再接受决定。',
  APPROVAL_ALREADY_DECIDED: '该请求已被处理，请刷新后查看结果。',
  APPROVAL_INVALIDATED: '权限、参数或资源已变化，原决定已失效。',
  APPROVAL_NOT_ALLOWED: '当前角色无权处理该确认请求。',
  REVISION_CONFLICT: '请求状态已更新，请刷新后重试。',
  ROLE_FORBIDDEN: '当前角色不能执行该确认操作。',
  KEY_CONFLICT: '幂等键与原请求不一致，请重新发起。',
}

// One wording source for decision failures shared by the task-detail card and the admin approvals page.
export function formatApprovalError(error: unknown, fallback = connectionLostMessage): string {
  const apiError = parseApiError(error)
  if (!apiError) return fallback
  return withDiagnostic(approvalErrorMessages[apiError.code] ?? apiError.message, apiError.diagnostic_id)
}

export function describeApprovalFailure(failure: CommandFailure): { rejected: string; uncertain: string } {
  return {
    rejected: failure.error ? formatApprovalError(failure.error) : failure.message,
    uncertain: failure.message,
  }
}

type ApprovalDecideClient = Pick<PlatformClient, 'decideApproval'>

// The shared command flow owns keys, locks and reconciliation; this adapter only binds the approvals.decide calls.
export function approvalDecisionAdapter(
  client: ApprovalDecideClient,
  onAccepted?: CommandFlowAdapter<ApprovalDecisionIntent, ApprovalDecisionResult>['onAccepted'],
): CommandFlowAdapter<ApprovalDecisionIntent, ApprovalDecisionResult> {
  return {
    // Replaying the original key is the lookup: a committed decision returns its stored receipt without side effects.
    async lookup(intent) {
      try {
        const result = await client.decideApproval(intent.input, {
          request_id: intent.requestId, idempotency_key: intent.key,
        })
        return { found: true, result }
      } catch (error) {
        // A structured rejection means the original key never committed, so the flow may resend it as a definite failure.
        if (parseApiError(error)) return { found: false }
        throw error
      }
    },
    send: (intent, metadata) => client.decideApproval(intent.input, metadata),
    describeFailure: describeApprovalFailure,
    ...(onAccepted ? { onAccepted } : {}),
  }
}

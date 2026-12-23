// Approval application operations: scoped reads, revision-checked one-shot decisions and audited invalidation.
import {
  approvalDecisionResultSchema, auditEntrySchema, auditListOperation, approvalDecideOperation,
  approvalGetOperation, approvalsListOperation,
  isLiveExecutionState, type ApprovalView, type CommandMetadata, type OperationInput, type ToolPolicyReasonCode,
} from '@mofang/contracts/public'
import type { ApprovalRecord, LocalTransaction, ServiceDependencies } from '../dependencies.js'
import { loadToolPolicySnapshot } from '../governance/tool-policy-snapshot.js'
import { authorizeApprovalDecision } from '../identity/approval-policy.js'
import { operationCapabilities, roleHasCapability } from '../identity/capabilities.js'
import { requireLocalActor, type LocalActor, type LocalSession } from '../identity/local-identity.js'
import { acceptCommand } from './accept-command.js'
import { PlatformError } from '../kernel/errors.js'

export interface ApprovalOperationsDeps extends ServiceDependencies {
  /** Hands a committed decision to the Worker connection; false means no live request is waiting. */
  resolveApproval?: (approvalId: string, decision: 'approve' | 'reject', reason?: ToolPolicyReasonCode) => boolean
}

// A redacted single-line label for approval lists; the task goal is never returned in full.
function taskTitle(goal: string | undefined): string {
  const line = (goal ?? '').split(/\r?\n/).map(part => part.trim()).find(Boolean) ?? ''
  return line.length > 120 ? line.slice(0, 120) + '…' : line || '未命名任务'
}

// Shared redacted approval projection: reused by approvals.get/list and the workbench overview todo list.
export function approvalViewOf(tx: LocalTransaction, record: {
  id: string; executionId: string; toolName: string; riskLevel: 'low' | 'high'; status: ApprovalView['status']
  argumentSummary: string; argumentsHash: string; requesterId: string; requestedAt: number; expiresAt: number
  decidedAt: number | null; decisionReason: string | null; revision: number
}): ApprovalView {
  const policy = loadToolPolicySnapshot(tx, record.executionId)
  const row = tx.tasks.execution(record.executionId)
  return {
    approval_id: record.id, execution_id: record.executionId, tool_name: record.toolName,
    risk_level: record.riskLevel, status: record.status, argument_summary: record.argumentSummary,
    arguments_hash: record.argumentsHash, approval_level: policy?.approval_level ?? 'auto',
    task_title: taskTitle(row?.task.goal), requester_id: record.requesterId,
    requested_at: record.requestedAt, expires_at: record.expiresAt,
    decided_at: record.decidedAt, decision_reason: record.decisionReason, revision: record.revision,
  }
}

export function createApprovalOperations({
  transaction, clock, newId, hash, resolveApproval,
}: ApprovalOperationsDeps) {
  function readScope(tx: LocalTransaction, session: LocalSession) {
    const actor = requireLocalActor(tx.identity.account(), session, operationCapabilities['approvals.list'])
    return { actor, review: roleHasCapability(actor.activeRole, 'approval.review') }
  }

  function audit(tx: LocalTransaction, input: {
    actorId: string; role: 'Admin' | 'Builder' | 'Member' | 'Approver'
    operation: string; objectId: string; outcome: string; reasonCode: string
  }) {
    tx.audit.add({
      id: newId(), actorId: input.actorId, role: input.role, operation: input.operation,
      objectType: 'approval', objectId: input.objectId, outcome: input.outcome,
      reasonCode: input.reasonCode, createdAt: clock(),
    })
  }

  function invalidate(tx: LocalTransaction, approvalId: string, reasonCode: string, actorId: string, role: 'Admin' | 'Builder' | 'Member' | 'Approver') {
    tx.approvals.invalidate(approvalId, clock(), reasonCode)
    audit(tx, { actorId, role, operation: 'approvals.decide', objectId: approvalId, outcome: 'Invalidated', reasonCode })
  }

  return {
    listApprovals(session: LocalSession, _input: OperationInput<typeof approvalsListOperation> = {}) {
      return transaction(tx => {
        const { actor, review } = readScope(tx, session)
        const items = tx.approvals.list()
          .filter(record => review || record.requesterId === actor.actorId)
          .slice(0, 64).map(record => approvalViewOf(tx, record))
        return approvalsListOperation.output.parse({ items })
      })
    },
    getApproval(session: LocalSession, raw: OperationInput<typeof approvalGetOperation>) {
      const input = approvalGetOperation.input.parse(raw)
      return transaction(tx => {
        const { actor, review } = readScope(tx, session)
        const record = tx.approvals.get(input.approval_id)
        if (!record || (!review && record.requesterId !== actor.actorId)) {
          throw new PlatformError('APPROVAL_NOT_ALLOWED')
        }
        return approvalGetOperation.output.parse(approvalViewOf(tx, record))
      })
    },
    decideApproval(
      session: LocalSession, raw: OperationInput<typeof approvalDecideOperation>, metadata: CommandMetadata,
    ) {
      const input = approvalDecideOperation.input.parse(raw)
      const requestHash = hash(JSON.stringify([
        input.approval_id, input.decision, input.expected_revision, input.arguments_hash, input.reason ?? null,
      ]))
      // A false result means no live Worker request received the decision. Record that truthfully
      // so the audit never implies an engine saw a decision that was only committed locally.
      const settle = (id: string, decision: 'approve' | 'reject', actor: LocalActor,
        reason?: ToolPolicyReasonCode) => {
        if (!resolveApproval) return
        if (resolveApproval(id, decision, reason)) return
        transaction(tx => {
          audit(tx, {
            actorId: actor.actorId, role: actor.activeRole, operation: 'approvals.decide', objectId: id,
            outcome: 'Undelivered', reasonCode: reason ?? 'worker_unavailable',
          })
        })
      }

      // A replay wins before any validation, including a request that has since expired.
      const replay = transaction(tx => {
        const actor = requireLocalActor(tx.identity.account(), session)
        const prior = tx.requests.find(actor.actorId, approvalDecideOperation.name, metadata.idempotency_key)
        if (!prior) return undefined
        if (prior.requestHash !== requestHash) throw new PlatformError('KEY_CONFLICT')
        return approvalDecisionResultSchema.parse(JSON.parse(prior.receiptJson))
      })
      if (replay) return replay

      type Ready = { ready: { actor: LocalActor; approval: ApprovalRecord } }
      type Rejected = {
        error: PlatformError
        settle?: { id: string; decision: 'approve' | 'reject'; actor: LocalActor; reason?: ToolPolicyReasonCode }
      }
      // Checks that invalidate an approval must commit before the rejection is returned.
      const check: Ready | Rejected = transaction(tx => {
        const actor = requireLocalActor(tx.identity.account(), session)
        const approval = tx.approvals.get(input.approval_id)
        if (!approval) throw new PlatformError('APPROVAL_NOT_ALLOWED')
        const review = roleHasCapability(actor.activeRole, 'approval.review')
        if (approval.requesterId !== actor.actorId && !review) throw new PlatformError('APPROVAL_NOT_ALLOWED')
        // Own decisions use approval.confirm; another actor's request needs approval.review.
        authorizeApprovalDecision({
          actor, requesterId: approval.requesterId, risk: approval.riskLevel, decision: input.decision,
        })
        const now = clock()
        if (approval.status !== 'Pending') throw new PlatformError('APPROVAL_ALREADY_DECIDED')
        if (approval.expiresAt <= now) {
          tx.approvals.expire(now)
          audit(tx, { actorId: actor.actorId, role: actor.activeRole, operation: 'approvals.decide',
            objectId: approval.id, outcome: 'Expired', reasonCode: 'approval_timed_out' })
          return { error: new PlatformError('APPROVAL_EXPIRED'),
            settle: { id: approval.id, decision: 'reject' as const, actor, reason: 'approval_timed_out' as const } }
        }
        if (approval.argumentsHash !== input.arguments_hash) {
          invalidate(tx, approval.id, 'approval_invalidated', actor.actorId, actor.activeRole)
          return { error: new PlatformError('APPROVAL_INVALIDATED', [{ field: 'arguments_hash', code: 'changed' }]),
            settle: { id: approval.id, decision: 'reject' as const, actor, reason: 'approval_invalidated' as const } }
        }
        if (approval.revision !== input.expected_revision) {
          throw new PlatformError('REVISION_CONFLICT', [{ field: 'expected_revision', code: 'stale' }])
        }

        // Re-check the live execution and its fixed policy snapshot before a decision can release work.
        const row = tx.tasks.execution(approval.executionId)
        const policy = loadToolPolicySnapshot(tx, approval.executionId)
        const binding = policy?.tools.find(tool => tool.tool_id === approval.toolName)
        if (!row || row.start.id !== approval.commandId || row.start.generation !== approval.generation ||
            !isLiveExecutionState(row.execution.state) || !binding ||
            binding.risk_level !== approval.riskLevel) {
          invalidate(tx, approval.id, 'approval_invalidated', actor.actorId, actor.activeRole)
          return { error: new PlatformError('APPROVAL_INVALIDATED'),
            settle: { id: approval.id, decision: 'reject' as const, actor, reason: 'approval_invalidated' as const } }
        }
        return { ready: { actor, approval } }
      })
      if ('error' in check) {
        if (check.settle) settle(check.settle.id, check.settle.decision, check.settle.actor, check.settle.reason)
        throw check.error
      }
      const { actor, approval } = check.ready

      const result = transaction(tx => acceptCommand(tx.requests, {
        actorId: actor.actorId, role: actor.activeRole, operation: approvalDecideOperation.name,
        idempotencyKey: metadata.idempotency_key, requestHash,
      }, clock, newId,
      (_resourceId, previous) => approvalDecisionResultSchema.parse(JSON.parse(previous.receiptJson)),
      () => {
        const current = tx.approvals.get(approval.id)
        if (!current || current.status !== 'Pending' || current.revision !== input.expected_revision ||
            current.argumentsHash !== input.arguments_hash) throw new PlatformError('APPROVAL_INVALIDATED')
        const row = tx.tasks.execution(current.executionId)
        if (!row || row.start.id !== current.commandId || row.start.generation !== current.generation ||
            !isLiveExecutionState(row.execution.state)) throw new PlatformError('APPROVAL_INVALIDATED')

        const decisionCode = input.decision === 'approve' ? 'approval_granted' : 'approval_rejected'
        const now = clock()
        const decided = tx.approvals.decide({
          approvalId: current.id, expectedRevision: input.expected_revision,
          status: input.decision === 'approve' ? 'Approved' : 'Rejected',
          decidedAt: now, decidedBy: actor.actorId, reason: decisionCode,
        })
        if (!decided) throw new PlatformError('REVISION_CONFLICT', [{ field: 'expected_revision', code: 'stale' }])
        let consumption: 'Claimed' | 'Invalidated' = 'Invalidated'
        if (input.decision === 'approve') {
          const claimed = tx.approvals.claim({ id: newId(), approvalId: current.id, revision: decided.revision, now })
          if (claimed === 'unavailable') throw new PlatformError('APPROVAL_INVALIDATED')
          consumption = 'Claimed'
        }
        audit(tx, { actorId: actor.actorId, role: actor.activeRole, operation: 'approvals.decide',
          objectId: current.id, outcome: decided.status, reasonCode: decisionCode })
        const receipt = approvalDecisionResultSchema.parse({
          approval_id: current.id, operation_id: metadata.request_id, status: decided.status,
          consumption, revision: decided.revision, decided_at: now,
        })
        return { resourceId: current.id, result: receipt }
      }))
      settle(approval.id, input.decision, actor)
      return result
    },
    listAudit(session: LocalSession, raw: OperationInput<typeof auditListOperation>) {
      const input = auditListOperation.input.parse(raw)
      return transaction(tx => {
        requireLocalActor(tx.identity.account(), session, operationCapabilities['audit.list'])
        const items = tx.audit.list({
          ...(input.operation === undefined ? {} : { operation: input.operation }),
          ...(input.since === undefined ? {} : { since: input.since }),
          ...(input.until === undefined ? {} : { until: input.until }),
        }).slice(0, 200).map(entry => auditEntrySchema.parse({
          id: entry.id, actor_id: entry.actorId, role: entry.role, operation: entry.operation,
          object_type: entry.objectType, object_id: entry.objectId, outcome: entry.outcome,
          reason_code: entry.reasonCode, created_at: entry.createdAt,
        }))
        return auditListOperation.output.parse({ items })
      })
    },
  }
}

export type ApprovalOperations = ReturnType<typeof createApprovalOperations>

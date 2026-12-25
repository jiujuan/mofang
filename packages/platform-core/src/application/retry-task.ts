// Same-turn retry application service: idempotent acceptance that queues a new attempt execution
// for a settled failed, timed out, interrupted or cancelled turn while keeping its fixed snapshots.
import {
  retryTaskOperation, retryTaskReceiptSchema, type CommandMetadata, type RetryTaskInput, type RetryTaskReceipt,
} from '@mofang/contracts/public'
import type { LocalTransaction } from '../dependencies.js'
import type { LocalSession } from '../identity/local-identity.js'
import { actionBlockersForState, retryBlocker, selectRetrySnapshots } from '../tasks/task-policy.js'
import { acceptRetry } from '../tasks/turn-transition.js'
import { acceptStagedCommand } from './accept-command.js'
import { createDirectoryBindings } from './directory-binding.js'
import { PlatformError } from '../kernel/errors.js'
import type { TaskAcceptance, TaskAcceptanceDeps } from './task-acceptance.js'

const requiredSnapshots = ['spec', 'context', 'policy', 'environment'] as const

export function createRetryTask(deps: TaskAcceptanceDeps, acceptance: TaskAcceptance) {
  const { clock, newId, hash } = deps
  const directories = createDirectoryBindings(deps)
  const { forMember, writableWorkspace, ownedTask, taskSpec, probePinnedBinding } = acceptance

  function target(tx: LocalTransaction, actorId: string, input: RetryTaskInput) {
    const row = ownedTask(tx, actorId, input.task_id)
    writableWorkspace(tx, actorId, row.task.workspaceId)
    // Revision first: a concurrent retry bumps the task revision, so the loser reports a conflict.
    if (row.task.revision !== input.expected_revision || row.turn.id !== input.turn_id) {
      throw new PlatformError('REVISION_CONFLICT')
    }
    if (row.execution.id !== input.execution_id) {
      // A stale attempt of the same task is an execution mismatch; foreign ids stay hidden.
      const previous = tx.tasks.execution(input.execution_id)
      if (previous && previous.task.id === row.task.id && previous.task.ownerId === actorId) {
        throw new PlatformError('EXECUTION_MISMATCH')
      }
      throw new PlatformError('RESOURCE_NOT_FOUND')
    }
    const blocker = retryBlocker(row)
    if (blocker === 'pending_confirmation') throw new PlatformError('TURN_AWAITING_CONFIRMATION')
    if (blocker === 'unsettled') throw new PlatformError('TURN_NOT_SETTLED')
    if (blocker === 'delivered' || blocker === 'not_retryable') throw new PlatformError('EXECUTION_NOT_RETRYABLE')
    // A turn whose workspace state is unknown keeps its copy and needs confirmation before retrying.
    if (tx.turnWorkspaces.listByTask(row.task.id).at(-1)?.status === 'unknown') {
      throw new PlatformError('TURN_AWAITING_CONFIRMATION')
    }
    const spec = taskSpec(row)
    if (spec.binding.agent_version_id !== row.task.agentVersionId) throw new PlatformError('VERSION_CHANGED')
    return { row, spec }
  }

  async function retryTask(session: LocalSession, input: RetryTaskInput, metadata: CommandMetadata): Promise<RetryTaskReceipt> {
    const requestHash = hash(JSON.stringify([
      input.task_id, input.turn_id, input.execution_id, input.expected_revision, input.reason ?? null,
    ]))

    return acceptStagedCommand(forMember, session, {
      operation: retryTaskOperation.name,
      metadata,
      requestHash,
      // First transaction: dedupe and retry checks run before the probe; only a fresh retry reaches the catalog.
      prepare: (tx, actorId) => {
        const { spec } = target(tx, actorId, input)
        // Retry reuses the turn's fixed binding; a newer active release must not block or reroute the old attempt.
        return spec.binding
      },
      probe: pinned => probePinnedBinding(session, pinned),
      replay: (tx, actorId, prior) => {
        ownedTask(tx, actorId, prior.resourceId)
        // Replays return the attempt queued by the original request even after later attempts exist.
        return retryTaskReceiptSchema.parse(JSON.parse(prior.receiptJson))
      },
      commit: ({ tx, actorId, role, check }) => {
        const { row, spec } = target(tx, actorId, input)
        if (!check.ok) throw check.error
        const verified = check.verify(tx)
        if (!verified.ok) throw verified.error
        const { resolved } = verified.value
        if (resolved.agent_version_id !== row.task.agentVersionId || resolved.agent_id !== spec.binding.agent_id) {
          throw new PlatformError('VERSION_CHANGED')
        }
        // The retried attempt keeps the turn's fixed binding; a changed route must not silently rerun elsewhere.
        if (resolved.model_binding_id !== spec.binding.model_binding_id) {
          throw new PlatformError('INVALID_MODEL_BINDING')
        }
        if (resolved.route !== spec.binding.route || resolved.provider !== spec.binding.provider ||
            resolved.model !== spec.binding.model || resolved.runtime !== spec.binding.runtime ||
            resolved.runtime_profile_id !== spec.binding.runtime_profile_id ||
            resolved.model_policy_id !== spec.binding.model_policy_id) {
          throw new PlatformError('INVALID_MODEL_BINDING', [{ field: 'model_binding_id', code: 'binding_changed' }])
        }

        const sources = tx.executions.retrySources(row.execution.id)
        const retrySnapshots = selectRetrySnapshots(sources.snapshots)
        const kinds = new Set(retrySnapshots.map(snapshot => snapshot.kind))
        if (!requiredSnapshots.every(kind => kinds.has(kind))) throw new PlatformError('INTERNAL_ERROR')

        const now = clock()
        // Retries verify against the task's pinned directory version: a rebound or revoked directory blocks reruns.
        directories.requirePinnedTaskBinding(tx, actorId, row.task.id, row.task.workspaceId, now)
        const executionId = newId()
        const commandId = newId()
        const eventId = newId()
        const requestId = newId()
        const attemptNo = row.execution.attemptNo + 1
        const sequence = row.session.lastSequence + 1
        const revision = row.task.revision + 1
        const deliveries = sources.deliveries.map(item => ({ id: newId(), ...item }))
        const receipt: RetryTaskReceipt = {
          task_id: row.task.id, session_id: row.session.id, turn_id: row.turn.id, turn_no: row.turn.turnNo,
          execution_id: executionId, attempt_no: attemptNo, agent_version_id: resolved.agent_version_id, revision,
          execution_state: 'Queued', task_result: 'pending', connection_state: 'not_started', approval_summary: [],
          delivery_items: deliveries.map(item => ({ key: item.itemKey, required: item.required, status: 'pending' })),
          allowed_actions: ['cancel'], action_blockers: actionBlockersForState('Queued'),
          diagnostic_id: row.task.diagnosticId,
          event_cursor: { sequence, event_id: eventId },
        }
        tx.requests.add({
          id: requestId, actorId, role, operation: retryTaskOperation.name, idempotencyKey: metadata.idempotency_key,
          requestHash, resourceId: row.task.id, acceptedAt: now, receiptJson: JSON.stringify(receipt),
        })
        acceptRetry(tx, {
          requestId, taskId: row.task.id, ownerId: actorId, sessionId: row.session.id, turnId: row.turn.id,
          previousExecutionId: row.execution.id,
          expected: { revision: row.task.revision, lastSequence: row.session.lastSequence },
          execution: { id: executionId, attemptNo, createdAt: now },
          // Snapshots are copied as new rows for the new execution; the failed attempt's records stay untouched.
          snapshots: retrySnapshots.map(snapshot => ({
            id: newId(), kind: snapshot.kind, sequence: snapshot.sequence, schemaVersion: snapshot.schemaVersion,
            contentJson: snapshot.contentJson, digest: snapshot.digest,
          })),
          deliveries, commandId, eventId, revision, sequence,
        })
        return receipt
      },
    })
  }

  return { retryTask }
}

import {
  continueTaskOperation, mvpContinueTaskSchema, taskReceiptSchema,
  type CommandMetadata, type ContinueTaskInput, type TaskReceipt,
} from '@mofang/contracts/public'
import type { LocalTransaction } from '../dependencies.js'
import type { LocalSession } from '../identity/local-identity.js'
import { actionBlockersForState, continuationBlocker } from '../tasks/task-policy.js'
import { PlatformError } from './platform-error.js'
import { createTaskAcceptance, type TaskAcceptanceDeps } from './task-acceptance.js'

export function createContinueTask(deps: TaskAcceptanceDeps) {
  const { clock, newId, hash } = deps
  const { forMember, ownedTask, taskSpec, contextFor, snapshotsFor, probeActiveBinding, preflightInputRefs, turnInputsFor } = createTaskAcceptance(deps)

  async function continueTask(session: LocalSession, raw: ContinueTaskInput, metadata: CommandMetadata): Promise<TaskReceipt> {
    const parsed = mvpContinueTaskSchema.safeParse(raw)
    if (!parsed.success) throw new PlatformError('MALFORMED_REQUEST')
    const input = parsed.data
    const requestHash = hash(JSON.stringify([
      input.task_id, input.session_id, input.expected_turn_id, input.message,
      input.input_refs, input.artifact_refs ?? [],
    ]))

    function replay(tx: LocalTransaction, actorId: string): TaskReceipt | undefined {
      const prior = tx.requests.find(actorId, continueTaskOperation.name, metadata.idempotency_key)
      if (!prior) return
      if (prior.requestHash !== requestHash) throw new PlatformError('KEY_CONFLICT')
      ownedTask(tx, actorId, prior.resourceId)
      // Replays return the turn and execution accepted by the original request even after later turns exist.
      return taskReceiptSchema.parse(JSON.parse(prior.receiptJson))
    }

    function target(tx: LocalTransaction, actorId: string) {
      const row = ownedTask(tx, actorId, input.task_id)
      if (row.session.id !== input.session_id) throw new PlatformError('RESOURCE_NOT_FOUND')
      if (row.turn.id !== input.expected_turn_id) throw new PlatformError('REVISION_CONFLICT')
      const blocker = continuationBlocker(row)
      if (blocker === 'pending_confirmation') throw new PlatformError('TURN_AWAITING_CONFIRMATION')
      if (blocker) throw new PlatformError('TURN_NOT_SETTLED')
      const spec = taskSpec(row)
      if (spec.binding.agent_version_id !== row.task.agentVersionId) throw new PlatformError('VERSION_CHANGED')
      return { row, spec }
    }

    // Dedupe and turn checks run before the model probe; only a fresh, continuable turn reaches the catalog.
    const prepared = forMember(session, (tx, actorId) => {
      const previous = replay(tx, actorId)
      if (previous) return { kind: 'replayed' as const, receipt: previous }
      const current = target(tx, actorId)
      return {
        kind: 'new' as const,
        workspace_id: current.row.task.workspaceId,
        agent_id: current.spec.binding.agent_id,
        agent_version_id: current.row.task.agentVersionId,
        model_binding_id: current.spec.binding.model_binding_id,
      }
    })
    if (prepared.kind === 'replayed') return prepared.receipt
    preflightInputRefs(session, prepared.workspace_id, input.input_refs)

    const checked = await probeActiveBinding(session, {
      agent_id: prepared.agent_id, agent_version_id: prepared.agent_version_id,
      model_binding_id: prepared.model_binding_id,
    })

    // The immediate transaction serializes writers and rechecks any intent accepted during the probe.
    return forMember(session, (tx, actorId) => {
      const winner = replay(tx, actorId)
      if (winner) return winner
      const { row, spec } = target(tx, actorId)
      if (!checked.ok) throw checked.error
      const { resolved, selection, profile, deliveries, environment, modelPolicy } = checked.verify(tx)
      if (resolved.agent_version_id !== row.task.agentVersionId || resolved.agent_id !== spec.binding.agent_id) {
        throw new PlatformError('VERSION_CHANGED')
      }
      if (resolved.model_binding_id !== spec.binding.model_binding_id) {
        throw new PlatformError('INVALID_MODEL_BINDING')
      }

      const now = clock()
      const turnId = newId()
      const messageId = newId()
      const executionId = newId()
      const commandId = newId()
      const eventId = newId()
      const requestId = newId()
      const turnNo = row.turn.turnNo + 1
      const sequence = row.session.lastSequence + 1
      const revision = row.task.revision + 1
      // Odd message sequences leave the even slot for a turn's assistant message, matching migration 0003.
      const message = {
        id: messageId, role: 'user' as const, content: input.message,
        sequence: turnNo * 2 - 1, createdAt: now,
      }
      const context = contextFor(tx, {
        actorId, session, sessionId: row.session.id, workspaceId: row.task.workspaceId, taskId: row.task.id,
        turnId, turnNo, message, now, inputRefs: input.input_refs, artifactRefs: input.artifact_refs ?? [],
      })
      const inputs = turnInputsFor(context, row.task.id, row.task.workspaceId)
      const turnDeliveries = deliveries.map(item => ({
        id: newId(), itemKey: item.key, required: item.required, ruleJson: JSON.stringify(item),
      }))
      const snapshots = snapshotsFor({
        spec: { binding: resolved, selection }, context, policy: {
          profile_version_id: resolved.runtime_profile_id, model_policy_version_id: resolved.model_policy_id,
          profile, model_policy: modelPolicy, deliveries,
        }, environment,
      })
      const receipt: TaskReceipt = {
        task_id: row.task.id, session_id: row.session.id, turn_id: turnId, turn_no: turnNo,
        execution_id: executionId, attempt_no: 1, agent_version_id: resolved.agent_version_id, revision,
        execution_state: 'Queued', task_result: 'pending', connection_state: 'not_started',
        approval_summary: [], delivery_items: tx.tasks.deliveries(row.task.id),
        allowed_actions: ['cancel'], action_blockers: actionBlockersForState('Queued'),
        diagnostic_id: row.task.diagnosticId,
        event_cursor: { sequence, event_id: eventId },
      }
      tx.requests.add({
        id: requestId, actorId, operation: continueTaskOperation.name, idempotencyKey: metadata.idempotency_key,
        requestHash, resourceId: row.task.id, acceptedAt: now, receiptJson: JSON.stringify(receipt),
      })
      tx.tasks.acceptTurn({
        requestId, taskId: row.task.id, ownerId: actorId, sessionId: row.session.id,
        expected: { revision: row.task.revision, lastSequence: row.session.lastSequence },
        turn: { id: turnId, turnNo, createdAt: now },
        message,
        execution: { id: executionId, createdAt: now },
        commandId, eventId, revision, sequence, snapshots, inputs, deliveries: turnDeliveries,
      })
      return receipt
    })
  }

  return { continueTask }
}

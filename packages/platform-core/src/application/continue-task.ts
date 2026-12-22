import {
  continueTaskOperation, mvpContinueTaskSchema, taskReceiptSchema,
  type CommandMetadata, type ContinueTaskInput, type TaskReceipt,
} from '@mofang/contracts/public'
import type { LocalTransaction } from '../dependencies.js'
import type { LocalSession } from '../identity/local-identity.js'
import { actionBlockersForState, continuationBlocker } from '../tasks/task-policy.js'
import { taskDeliveries } from '../tasks/task-view.js'
import { acceptTurn } from '../tasks/turn-transition.js'
import { acceptStagedCommand } from './accept-command.js'
import { createDirectoryBindings } from './directory-binding.js'
import { PlatformError } from '../kernel/errors.js'
import type { TaskAcceptance, TaskAcceptanceDeps } from './task-acceptance.js'

export function createContinueTask(deps: TaskAcceptanceDeps, acceptance: TaskAcceptance) {
  const { clock, newId, hash } = deps
  const directories = createDirectoryBindings(deps)
  const { forMember, ownedTask, taskSpec, contextFor, snapshotsFor, probeActiveBinding, preflightInputRefs, turnInputsFor } = acceptance

  function target(tx: LocalTransaction, actorId: string, input: ContinueTaskInput) {
    const row = ownedTask(tx, actorId, input.task_id)
    if (row.session.id !== input.session_id) throw new PlatformError('RESOURCE_NOT_FOUND')
    if (row.turn.id !== input.expected_turn_id) throw new PlatformError('REVISION_CONFLICT')
    const blocker = continuationBlocker(row)
    if (blocker === 'pending_confirmation') throw new PlatformError('TURN_AWAITING_CONFIRMATION')
    if (blocker) throw new PlatformError('TURN_NOT_SETTLED')
    // A turn whose workspace state is unknown keeps its copy and needs confirmation before continuing.
    if (tx.turnWorkspaces.listByTask(row.task.id).at(-1)?.status === 'unknown') {
      throw new PlatformError('TURN_AWAITING_CONFIRMATION')
    }
    const pending = tx.workspaceChanges.listByTask(row.task.id)
      .find(changeset => changeset.status === 'pending' || changeset.status === 'conflicted')
    const pair = input.pending_changeset_id !== undefined && input.pending_changeset_revision !== undefined
      ? { id: input.pending_changeset_id, revision: input.pending_changeset_revision } : undefined
    if (!pending && pair) throw new PlatformError('WORKSPACE_CONFLICT')
    if (pending && (!pair || pair.id !== pending.id || pair.revision !== pending.revision)) {
      throw new PlatformError('WORKSPACE_CONFLICT')
    }
    const spec = taskSpec(row)
    if (spec.binding.agent_version_id !== row.task.agentVersionId) throw new PlatformError('VERSION_CHANGED')
    return { row, spec }
  }

  async function continueTask(session: LocalSession, raw: ContinueTaskInput, metadata: CommandMetadata): Promise<TaskReceipt> {
    const parsed = mvpContinueTaskSchema.safeParse(raw)
    if (!parsed.success) throw new PlatformError('MALFORMED_REQUEST')
    const input = parsed.data
    const approvalLevel = input.approval_level ?? 'auto'
    // The optional level joins the hash only when supplied, so old stored requests keep their original hash.
    const requestHash = hash(JSON.stringify([
      input.task_id, input.session_id, input.expected_turn_id, input.message,
      input.input_refs, input.artifact_refs ?? [],
      ...(input.approval_level === undefined ? [] : [input.approval_level]),
      ...(input.pending_changeset_id === undefined ? [] : [input.pending_changeset_id, input.pending_changeset_revision]),
    ]))

    return acceptStagedCommand(forMember, session, {
      operation: continueTaskOperation.name,
      metadata,
      requestHash,
      // Dedupe and turn checks run before the model probe; only a fresh, continuable turn reaches the catalog.
      prepare: (tx, actorId) => {
        const { row, spec } = target(tx, actorId, input)
        return {
          workspace_id: row.task.workspaceId,
          agent_id: spec.binding.agent_id,
          agent_version_id: row.task.agentVersionId,
          model_binding_id: spec.binding.model_binding_id,
        }
      },
      preflight: prepared => preflightInputRefs(session, prepared.workspace_id, input.input_refs),
      probe: prepared => probeActiveBinding(session, {
        agent_id: prepared.agent_id, agent_version_id: prepared.agent_version_id,
        model_binding_id: prepared.model_binding_id, approval_level: approvalLevel,
      }),
      replay: (tx, actorId, prior) => {
        ownedTask(tx, actorId, prior.resourceId)
        // Replays return the turn and execution accepted by the original request even after later turns exist.
        return taskReceiptSchema.parse(JSON.parse(prior.receiptJson))
      },
      commit: ({ tx, actorId, role, check }) => {
        const { row, spec } = target(tx, actorId, input)
        if (!check.ok) throw check.error
        const verified = check.verify(tx)
        if (!verified.ok) throw verified.error
        const { resolved, selection, profile, deliveries, environment, modelPolicy, toolPolicy } = verified.value
        if (resolved.agent_version_id !== row.task.agentVersionId || resolved.agent_id !== spec.binding.agent_id) {
          throw new PlatformError('VERSION_CHANGED')
        }
        if (resolved.model_binding_id !== spec.binding.model_binding_id) {
          throw new PlatformError('INVALID_MODEL_BINDING')
        }

        const now = clock()
        // A pinned task may only continue against its frozen directory version and trust revision.
        directories.requirePinnedTaskBinding(tx, actorId, row.task.id, row.task.workspaceId, now)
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
            profile, model_policy: modelPolicy, deliveries, tool_policy: toolPolicy,
          }, environment,
        })
        const receipt: TaskReceipt = {
          task_id: row.task.id, session_id: row.session.id, turn_id: turnId, turn_no: turnNo,
          execution_id: executionId, attempt_no: 1, agent_version_id: resolved.agent_version_id, revision,
          execution_state: 'Queued', task_result: 'pending', connection_state: 'not_started',
          approval_summary: [], delivery_items: taskDeliveries(tx, row.task.id),
          allowed_actions: ['cancel'], action_blockers: actionBlockersForState('Queued'),
          diagnostic_id: row.task.diagnosticId,
          event_cursor: { sequence, event_id: eventId },
        }
        tx.requests.add({
          id: requestId, actorId, role, operation: continueTaskOperation.name, idempotencyKey: metadata.idempotency_key,
          requestHash, resourceId: row.task.id, acceptedAt: now, receiptJson: JSON.stringify(receipt),
        })
        acceptTurn(tx, {
          requestId, taskId: row.task.id, ownerId: actorId, sessionId: row.session.id,
          expected: { revision: row.task.revision, lastSequence: row.session.lastSequence },
          turn: { id: turnId, turnNo, createdAt: now },
          message,
          execution: { id: executionId, createdAt: now },
          commandId, eventId, revision, sequence, snapshots, inputs, deliveries: turnDeliveries,
        })
        return receipt
      },
    })
  }

  return { continueTask }
}

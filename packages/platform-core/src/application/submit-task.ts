import {
  cancelTaskOperation, mvpSubmitTaskSchema, submitTaskOperation, type CommandMetadata, type getTaskOperation,
  type listTasksOperation, type recentTasksOperation, type lookupRequestOperation, type OperationInput, type OperationOutput,
  type SubmitTaskInput, type TaskReceipt, type sessionEventsOperation, type TaskView,
} from '@mofang/contracts/public'
import type { LocalTransaction } from '../dependencies.js'
import type { ExecutionControl } from '../execution/execution-control.js'
import { authorizeLocalSession, type LocalSession } from '../identity/local-identity.js'
import { canCancelBeforeSend, taskListItem, taskReceipt, taskView, turnSummaries } from '../tasks/task-view.js'
import { acceptCommand } from './accept-command.js'
import type { PiCatalog } from './pi-catalog.js'
import { PlatformError } from './platform-error.js'
import type { WorkspaceDependencies } from './workspaces.js'

function ownedSpace(tx: LocalTransaction, actorId: string, id: string) {
  if (!tx.workspaces.findOwned(actorId, id)) throw new PlatformError('RESOURCE_NOT_FOUND')
}

function ownedTask(tx: LocalTransaction, actorId: string, id: string) {
  const task = tx.tasks.findOwned(actorId, id)
  if (!task) throw new PlatformError('RESOURCE_NOT_FOUND')
  ownedSpace(tx, actorId, task.task.workspaceId)
  return task
}

export function createTaskOperations(deps: WorkspaceDependencies & {
  catalog: Pick<PiCatalog, 'prepareActiveBinding'>
  execution?: Pick<ExecutionControl, 'inspect'>
}) {
  const { transaction, clock, newId, hash, catalog } = deps
  function forMember<Result>(session: LocalSession, run: (tx: LocalTransaction, actorId: string) =>
    Result & (Result extends PromiseLike<unknown> ? never : unknown),
  ) {
    return transaction<Result>(tx => {
      const actor = authorizeLocalSession(tx.identity.account(), session)
      if (!actor) throw new PlatformError('SESSION_EXPIRED')
      return run(tx, actor.actorId)
    })
  }

  async function submitTask(session: LocalSession, raw: SubmitTaskInput, metadata: CommandMetadata): Promise<TaskReceipt> {
    const parsed = mvpSubmitTaskSchema.safeParse(raw)
    if (!parsed.success) throw new PlatformError('MALFORMED_REQUEST')
    const input = parsed.data
    const requestHash = hash(JSON.stringify([
      input.workspace_id, input.agent_id, input.expected_agent_version_id, input.model_binding_id ?? null,
      input.goal, input.instructions ?? null, input.input_refs,
    ]))
    function replay(tx: LocalTransaction, actorId: string) {
      ownedSpace(tx, actorId, input.workspace_id)
      const prior = tx.requests.find(actorId, submitTaskOperation.name, metadata.idempotency_key)
      if (!prior) return
      const row = ownedTask(tx, actorId, prior.resourceId)
      if (prior.requestHash !== requestHash) throw new PlatformError('KEY_CONFLICT')
      return taskReceipt(row, tx.tasks.deliveries(row.task.id))
    }
    const previous = forMember(session, replay)
    if (previous) return previous

    const checked = await catalog.prepareActiveBinding(session, {
      agent_id: input.agent_id, agent_version_id: input.expected_agent_version_id, model_binding_id: input.model_binding_id,
    }).then(verify => ({ ok: true as const, verify }), (error: unknown) => ({ ok: false as const, error }))

    // The immediate transaction serializes writers and rechecks any intent accepted during the probe.
    return forMember(session, (tx, actorId) => {
      const winner = replay(tx, actorId)
      if (winner) return winner
      if (!checked.ok) throw checked.error
      const { resolved, selection, profile, deliveries, environment } = checked.verify(tx)
      const now = clock()
      const taskId = newId()
      const sessionId = newId()
      const turnId = newId()
      const messageId = newId()
      const executionId = newId()
      const requestId = newId()
      const eventId = newId()
      const diagnosticId = newId()
      const receipt: TaskReceipt = {
        task_id: taskId, session_id: sessionId, turn_id: turnId, turn_no: 1,
        execution_id: executionId, agent_version_id: resolved.agent_version_id,
        diagnostic_id: diagnosticId, event_cursor: { sequence: 1, event_id: eventId },
        execution_state: 'Queued', task_result: 'pending', connection_state: 'not_started', revision: 1,
        approval_summary: [], allowed_actions: ['cancel'],
        delivery_items: deliveries.map(({ key, required }) => ({ key, required, status: 'pending' })),
      }
      const authorization = {
        basis: 'local_session', actor_id: actorId, workspace_id: input.workspace_id,
        auth_version: session.authVersion, security_epoch: session.securityEpoch, checked_at: new Date(now).toISOString(),
      }
      const content = {
        spec: { binding: resolved, selection },
        context: {
          schema_version: 2, actor_id: actorId, instance_id: session.instanceId, workspace_id: input.workspace_id,
          auth_version: session.authVersion, security_epoch: session.securityEpoch,
          history_messages: [], input_refs: [], artifact_refs: [], authorization,
        },
        policy: { profile, deliveries },
        environment,
      }
      const kinds = ['spec', 'context', 'policy', 'environment'] as const
      tx.requests.add({
        id: requestId, actorId, operation: submitTaskOperation.name, idempotencyKey: metadata.idempotency_key,
        requestHash, resourceId: taskId, acceptedAt: now, receiptJson: JSON.stringify(receipt),
      })
      tx.tasks.add({
        id: taskId, requestId, ownerId: actorId, workspaceId: input.workspace_id, agentVersionId: resolved.agent_version_id,
        goal: input.goal, instructions: input.instructions ?? null, diagnosticId, acceptedAt: now,
        sessionId, turnId, messageId, executionId, commandId: newId(), eventId,
        snapshots: kinds.map(kind => {
          const contentJson = JSON.stringify(content[kind])
          return {
            id: newId(), kind, schemaVersion: kind === 'context' ? 2 : 1, contentJson, digest: hash(contentJson),
          }
        }),
        deliveries: deliveries.map(item => ({ id: newId(), itemKey: item.key, required: item.required, ruleJson: JSON.stringify(item) })),
      })
      return receipt
    })
  }

  function cancelView(tx: LocalTransaction, row: ReturnType<typeof ownedTask>): OperationOutput<typeof cancelTaskOperation> {
    const cancelled = row.execution.state === 'Cancelled'
    return {
      task_id: row.task.id, execution_id: row.execution.id, execution_state: row.execution.state as TaskView['execution_state'],
      revision: row.task.revision, diagnostic_id: row.task.diagnosticId, accepted: true,
      command_id: tx.tasks.interrupt(row.execution.id)?.id ?? null,
      confirmed_stopped: cancelled || row.execution.state === 'Interrupted' || row.execution.state === 'TimedOut' ? true
        : ['Finalizing', 'Succeeded', 'Failed'].includes(row.execution.state) ? false : null,
    }
  }
  const getTask = (session: LocalSession, input: OperationInput<typeof getTaskOperation>) =>
    forMember(session, (tx, actorId) => {
      const row = ownedTask(tx, actorId, input.task_id)
      return taskView(row, tx.tasks.deliveries(row.task.id), clock(), turnSummaries(tx.tasks.turns(row.task.id)))
    })

  return {
    submitTask,
    listTasks(session: LocalSession, input: OperationInput<typeof listTasksOperation>): OperationOutput<typeof listTasksOperation> {
      return forMember(session, (tx, actorId) => {
        ownedSpace(tx, actorId, input.workspace_id)
        const after = input.cursor ? tx.tasks.findOwned(actorId, input.cursor) : undefined
        if (input.cursor && after?.task.workspaceId !== input.workspace_id) throw new PlatformError('INVALID_CURSOR')
        const limit = input.limit ?? 30
        const rows = tx.tasks.listOwned(actorId, input.workspace_id, after, limit + 1)
        const now = clock()
        const items = rows.slice(0, limit).map(row => taskListItem(row, now))
        return { items, next_cursor: rows.length > limit ? items.at(-1)!.task_id : null }
      })
    },
    listRecentTasks(session: LocalSession, input: OperationInput<typeof recentTasksOperation>): OperationOutput<typeof recentTasksOperation> {
      return forMember(session, (tx, actorId) => {
        const after = input.cursor ? tx.tasks.findOwned(actorId, input.cursor) : undefined
        if (input.cursor && !after) throw new PlatformError('INVALID_CURSOR')
        const limit = input.limit ?? 30
        const rows = tx.tasks.listRecentOwned(actorId, after, limit + 1)
        const now = clock()
        const items = rows.slice(0, limit).map(row => taskListItem(row, now))
        return { items, next_cursor: rows.length > limit ? items.at(-1)!.task_id : null }
      })
    },
    getTask,
    async inspectTask(session: LocalSession, input: OperationInput<typeof getTaskOperation>) {
      const row = forMember(session, (tx, actorId) => ownedTask(tx, actorId, input.task_id))
      await deps.execution?.inspect(row)
      return getTask(session, input)
    },
    listSessionEvents(session: LocalSession, input: OperationInput<typeof sessionEventsOperation>):
      OperationOutput<typeof sessionEventsOperation> {
      return forMember(session, (tx, actorId) => {
        const row = tx.tasks.findSession(actorId, input.session_id)
        if (!row) throw new PlatformError('RESOURCE_NOT_FOUND')
        ownedSpace(tx, actorId, row.task.workspaceId)
        const high_watermark = { event_id: row.eventId, sequence: row.session.lastSequence }
        const after = input.after_event_id ? tx.tasks.eventSequence(row.session.id, input.after_event_id) : 0
        const gap = (from: number, to: number): OperationOutput<typeof sessionEventsOperation> => {
          const snapshot = taskView(row, tx.tasks.deliveries(row.task.id), clock(),
            turnSummaries(tx.tasks.turns(row.task.id)))
          return { frames: [{ kind: 'gap', from_sequence: from, to_sequence: to,
            reason: '游标无法恢复，请使用任务快照。', snapshot }], high_watermark, next_cursor: null }
        }
        if (after === undefined) return gap(1, high_watermark.sequence)
        const limit = input.limit ?? 50
        const frames = tx.tasks.events(row, after, limit)
        let expectedSequence = after + 1
        for (const { event } of frames) {
          if (event.sequence > expectedSequence) return gap(expectedSequence, event.sequence - 1)
          expectedSequence++
        }
        if (frames.length < limit && expectedSequence <= high_watermark.sequence) {
          return gap(expectedSequence, high_watermark.sequence)
        }
        const last = frames.at(-1)?.event
        return { frames, high_watermark, next_cursor: last && last.sequence < high_watermark.sequence
          ? { event_id: last.event_id, sequence: last.sequence } : null }
      })
    },
    cancelTask(session: LocalSession, input: OperationInput<typeof cancelTaskOperation>, metadata: CommandMetadata) {
      return forMember(session, (tx, actorId) => {
        const row = ownedTask(tx, actorId, input.task_id)
        return acceptCommand(tx.requests, {
          actorId, operation: cancelTaskOperation.name, idempotencyKey: metadata.idempotency_key,
          requestHash: hash(JSON.stringify([input.task_id, input.expected_revision, input.reason ?? null])),
        }, clock, newId, id => cancelView(tx, ownedTask(tx, actorId, id)), now => {
          if (row.task.revision !== input.expected_revision) throw new PlatformError('REVISION_CONFLICT')
          if (canCancelBeforeSend(row)) {
            tx.tasks.change(row, { state: 'Cancelled', now, eventId: newId() })
          } else if (deps.execution && ['Starting', 'Running'].includes(row.execution.state)) {
            tx.tasks.change(row, { state: 'Interrupting', now, eventId: newId(), commandId: newId(), reason: 'user_request' })
          } else if (!['Cancelled', 'Interrupting', 'Interrupted', 'TimedOut'].includes(row.execution.state)) {
            throw new PlatformError('CAPABILITY_REQUIRED')
          }
          return { resourceId: row.task.id, result: cancelView(tx, ownedTask(tx, actorId, row.task.id)) }
        })
      })
    },
    lookupTaskRequest(session: LocalSession, input: OperationInput<typeof lookupRequestOperation>): OperationOutput<typeof lookupRequestOperation> {
      return forMember(session, (tx, actorId) => {
        const { operation, idempotency_key } = input
        if (operation !== submitTaskOperation.name && operation !== cancelTaskOperation.name) throw new PlatformError('CAPABILITY_REQUIRED')
        const prior = tx.requests.find(actorId, operation, idempotency_key)
        const row = prior && tx.tasks.findOwned(actorId, prior.resourceId)
        if (!row || !tx.workspaces.findOwned(actorId, row.task.workspaceId)) return { status: 'not_found' }
        return { status: 'found', resource: { operation, task_id: row.task.id } }
      })
    },
  }
}

export type TaskOperations = ReturnType<typeof createTaskOperations>

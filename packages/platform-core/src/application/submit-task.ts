import {
  cancelTaskOperation, mvpSubmitTaskSchema, submitTaskOperation, type CommandMetadata, type getTaskOperation,
  type listTasksOperation, type lookupRequestOperation, type OperationInput, type OperationOutput,
  type SubmitTaskInput, type TaskReceipt,
} from '@mofang/contracts/public'
import type { LocalTransaction } from '../dependencies.js'
import { authorizeLocalSession, type LocalSession } from '../identity/local-identity.js'
import { canCancelBeforeSend, taskListItem, taskReceipt, taskView } from '../tasks/task-view.js'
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

export function createTaskOperations(deps: WorkspaceDependencies & { catalog: Pick<PiCatalog, 'prepareActiveBinding'> }) {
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
      const executionId = newId()
      const requestId = newId()
      const eventId = newId()
      const diagnosticId = newId()
      const receipt: TaskReceipt = {
        task_id: taskId, session_id: sessionId, execution_id: executionId, agent_version_id: resolved.agent_version_id,
        diagnostic_id: diagnosticId, event_cursor: { sequence: 1, event_id: eventId },
        execution_state: 'Queued', task_result: 'pending', connection_state: 'not_started', revision: 1,
        approval_summary: [], allowed_actions: ['cancel'],
        delivery_items: deliveries.map(({ key, required }) => ({ key, required, status: 'pending' })),
      }
      const content = {
        spec: { binding: resolved, selection },
        context: { actor_id: actorId, instance_id: session.instanceId, workspace_id: input.workspace_id,
          auth_version: session.authVersion, security_epoch: session.securityEpoch, input_refs: input.input_refs },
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
        goal: input.goal, instructions: input.instructions ?? null, diagnosticId, acceptedAt: now, sessionId, executionId,
        commandId: newId(), eventId,
        snapshots: kinds.map(kind => {
          const contentJson = JSON.stringify(content[kind])
          return { id: newId(), kind, contentJson, digest: hash(contentJson) }
        }),
        deliveries: deliveries.map(item => ({ id: newId(), itemKey: item.key, required: item.required, ruleJson: JSON.stringify(item) })),
      })
      return receipt
    })
  }

  const cancelView = (row: ReturnType<typeof ownedTask>): OperationOutput<typeof cancelTaskOperation> => ({
    task_id: row.task.id, execution_id: row.execution.id, execution_state: 'Cancelled', revision: row.task.revision,
    diagnostic_id: row.task.diagnosticId, command_id: null, accepted: true, confirmed_stopped: true,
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
    getTask(session: LocalSession, input: OperationInput<typeof getTaskOperation>) {
      return forMember(session, (tx, actorId) => {
        const row = ownedTask(tx, actorId, input.task_id)
        return taskView(row, tx.tasks.deliveries(row.task.id), clock())
      })
    },
    cancelTask(session: LocalSession, input: OperationInput<typeof cancelTaskOperation>, metadata: CommandMetadata) {
      return forMember(session, (tx, actorId) => {
        const row = ownedTask(tx, actorId, input.task_id)
        return acceptCommand(tx.requests, {
          actorId, operation: cancelTaskOperation.name, idempotencyKey: metadata.idempotency_key,
          requestHash: hash(JSON.stringify([input.task_id, input.expected_revision, input.reason ?? null])),
        }, clock, newId, id => cancelView(ownedTask(tx, actorId, id)), now => {
          if (row.task.revision !== input.expected_revision) throw new PlatformError('REVISION_CONFLICT')
          if (row.execution.state === 'Cancelled') return { resourceId: row.task.id, result: cancelView(row) }
          if (!canCancelBeforeSend(row)) throw new PlatformError('CAPABILITY_REQUIRED')
          tx.tasks.change(row, { state: 'Cancelled', now, eventId: newId() })
          return { resourceId: row.task.id, result: cancelView(ownedTask(tx, actorId, row.task.id)) }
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

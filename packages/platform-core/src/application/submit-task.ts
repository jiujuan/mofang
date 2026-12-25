// Task application operations: submission, listing, inspection, cancellation and review wiring.
import {
  cancelTaskOperation, continueTaskOperation, mvpSubmitTaskSchema,
  retryTaskOperation, submitTaskOperation, taskFilterSchema, taskReceiptSchema,
  type CommandMetadata, type getTaskOperation, type listTasksOperation, type recentTasksOperation,
  type lookupRequestOperation, type OperationInput, type OperationOutput, type SubmitTaskInput,
  type TaskReceipt, type sessionEventsOperation, type sessionMessagesOperation, type taskTimelineOperation, type TaskView,
} from '@mofang/contracts/public'
import {
  listSessionMessages as querySessionMessages, replaySessionEvents, taskTimeline as queryTaskTimeline,
} from '../events/index.js'
import type { LocalTransaction } from '../dependencies.js'
import type { ExecutionControl } from '../execution/execution-control.js'
import { isStopConfirmedExecutionState, isStopNotAppliedExecutionState } from '../execution/state-machine.js'
import { transitionExecution } from '../execution/transition.js'
import type { LocalSession } from '../identity/local-identity.js'
import { actionBlockersForState, cancelDecision } from '../tasks/task-policy.js'
import { taskRepoFilter } from '../tasks/task-overview.js'
import { initialUserMessageContent, planInitialTaskPlan } from '../tasks/turn-transition.js'
import { taskDeliveries, taskListItem, taskReceipt, taskView, turnSummaries } from '../tasks/task-view.js'
import { taskQueueWait } from './task-queue-wait.js'
import { acceptCommand, acceptStagedCommand } from './accept-command.js'
import { createContinueTask } from './continue-task.js'
import { createDirectoryBindings } from './directory-binding.js'
import { createExecutionReview } from './execution-review.js'
import { createRetryTask } from './retry-task.js'
import { createTaskContext } from './task-context.js'
import { createRuntimeDiagnostics } from './runtime-diagnostics.js'
import { PlatformError } from '../kernel/errors.js'
import { createTaskAcceptance, type TaskAcceptanceDeps } from './task-acceptance.js'

export interface TaskOperationsDeps extends TaskAcceptanceDeps {
  execution?: Pick<ExecutionControl, 'inspect' | 'stageCandidate'>
}

// Stop confirmation is derived from the state machine so cancel views and replay receipts stay aligned.
function confirmedStopped(state: string): boolean | null {
  if (isStopConfirmedExecutionState(state)) return true
  if (isStopNotAppliedExecutionState(state)) return false
  return null
}

export function createTaskOperations(deps: TaskOperationsDeps) {
  const { clock, newId, hash } = deps
  const acceptance = createTaskAcceptance(deps)
  const directories = createDirectoryBindings(deps)
  const { forMember, ownedSpace, writableWorkspace, ownedTask, contextFor, snapshotsFor, probeActiveBinding, preflightInputRefs, turnInputsFor } = acceptance
  const { continueTask } = createContinueTask(deps, acceptance)
  const { retryTask } = createRetryTask(deps, acceptance)
  const { createReview } = createExecutionReview(deps, acceptance)
  const { taskContext } = createTaskContext(deps, acceptance)
  const { runtimeDiagnostics } = createRuntimeDiagnostics(deps, acceptance)

  async function submitTask(session: LocalSession, raw: SubmitTaskInput, metadata: CommandMetadata): Promise<TaskReceipt> {
    const parsed = mvpSubmitTaskSchema.safeParse(raw)
    if (!parsed.success) throw new PlatformError('MALFORMED_REQUEST')
    const input = parsed.data
    const approvalLevel = input.approval_level ?? 'auto'
    // The optional level joins the hash only when supplied, so old stored requests keep their original hash.
    const requestHash = hash(JSON.stringify([
      input.workspace_id, input.agent_id, input.expected_agent_version_id, input.model_binding_id ?? null,
      input.goal, input.instructions ?? null, input.input_refs,
      ...(input.approval_level === undefined ? [] : [input.approval_level]),
    ]))

    return acceptStagedCommand(forMember, session, {
      operation: submitTaskOperation.name,
      metadata,
      requestHash,
      checkScope: (tx, actorId) => ownedSpace(tx, actorId, input.workspace_id),
      // Archive status is checked after replay misses so an already-accepted request still reconciles idempotently.
      prepare: (tx, actorId) => { writableWorkspace(tx, actorId, input.workspace_id); return undefined },
      preflight: () => preflightInputRefs(session, input.workspace_id, input.input_refs),
      probe: () => probeActiveBinding(session, {
        agent_id: input.agent_id, agent_version_id: input.expected_agent_version_id, model_binding_id: input.model_binding_id,
        approval_level: approvalLevel,
      }),
      replay: (tx, actorId, prior) => {
        const row = ownedTask(tx, actorId, prior.resourceId)
        return taskReceipt(row, taskDeliveries(tx, row.task.id))
      },
      commit: ({ tx, actorId, role, check }) => {
        writableWorkspace(tx, actorId, input.workspace_id)
        if (!check.ok) throw check.error
        const verified = check.verify(tx)
        if (!verified.ok) throw verified.error
        const { resolved, selection, profile, deliveries, environment, modelPolicy, toolPolicy } = verified.value
        const now = clock()
        // The submission freezes the workspace's trusted directory version; later turns verify against it.
        const binding = directories.requireTaskBinding(tx, actorId, input.workspace_id, now, role)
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
          execution_id: executionId, attempt_no: 1, agent_version_id: resolved.agent_version_id,
          diagnostic_id: diagnosticId, event_cursor: { sequence: 1, event_id: eventId },
          execution_state: 'Queued', task_result: 'pending', connection_state: 'not_started', revision: 1,
          approval_summary: [], allowed_actions: ['cancel'], action_blockers: actionBlockersForState('Queued'),
          delivery_items: deliveries.map(({ key, required }) => ({ key, required, status: 'pending' })),
        }
        const message = {
          id: messageId, role: 'user' as const, sequence: 1, createdAt: now,
          content: initialUserMessageContent(input.goal, input.instructions ?? null),
        }
        const context = contextFor(tx, {
          actorId, session, sessionId, workspaceId: input.workspace_id, taskId, turnId, turnNo: 1, message, now,
          inputRefs: input.input_refs,
        })
        const inputs = turnInputsFor(context, taskId, input.workspace_id)
        const content = {
          spec: { binding: resolved, selection },
          context,
          policy: {
            profile_version_id: resolved.runtime_profile_id, model_policy_version_id: resolved.model_policy_id,
            profile, model_policy: modelPolicy, deliveries, tool_policy: toolPolicy,
          },
          environment,
        }
        tx.requests.add({
          id: requestId, actorId, role, operation: submitTaskOperation.name, idempotencyKey: metadata.idempotency_key,
          requestHash, resourceId: taskId, acceptedAt: now, receiptJson: JSON.stringify(receipt),
        })
        // Keep the original newId() order: command id, then four fixed snapshots, then each delivery item.
        const commandId = newId()
        const initialSnapshots = snapshotsFor(content)
        const initialDeliveries = deliveries.map(item => ({
          id: newId(), itemKey: item.key, required: item.required, ruleJson: JSON.stringify(item),
        }))
        tx.tasks.add(planInitialTaskPlan({
          id: taskId, requestId, ownerId: actorId, workspaceId: input.workspace_id, agentVersionId: resolved.agent_version_id,
          goal: input.goal, instructions: input.instructions ?? null, diagnosticId, acceptedAt: now,
          sessionId, turnId, messageId, executionId, commandId, eventId,
          snapshots: initialSnapshots, deliveries: initialDeliveries, inputs,
        }))
        if (binding) {
          tx.taskWorkspaces.add({
            taskId, directoryVersionId: binding.version.id, trustRevision: binding.authorization.trustRevision,
            mode: null, workRoot: null, baseRef: null, status: 'pending', errorCode: null,
            createdAt: now, updatedAt: now, cleanedAt: null,
          })
        }
        return receipt
      },
    })
  }

  function cancelView(tx: LocalTransaction, row: ReturnType<typeof ownedTask>): OperationOutput<typeof cancelTaskOperation> {
    return {
      task_id: row.task.id, execution_id: row.execution.id, execution_state: row.execution.state as TaskView['execution_state'],
      revision: row.task.revision, diagnostic_id: row.task.diagnosticId, accepted: true,
      command_id: tx.executions.interrupt(row.execution.id)?.id ?? null,
      confirmed_stopped: confirmedStopped(row.execution.state),
    }
  }
  const getTask = (session: LocalSession, input: OperationInput<typeof getTaskOperation>) =>
    forMember(session, (tx, actorId) => {
      const row = ownedTask(tx, actorId, input.task_id)
      const now = clock()
      return taskView(row, taskDeliveries(tx, row.task.id), now, turnSummaries(tx.turns.list(row.task.id)),
        taskQueueWait(tx, row, now, directories.currentDevice()))
    })

  return {
    submitTask,
    continueTask,
    retryTask,
    taskContext,
    runtimeDiagnostics,
    listTasks(session: LocalSession, raw: OperationInput<typeof listTasksOperation>): OperationOutput<typeof listTasksOperation> {
      // Handlers validate the full public input at the boundary; here we validate only the added filter fields so
      // direct service callers keep their existing raw query behavior (LIKE metacharacters stay literal).
      const filterInput = taskFilterSchema.safeParse({
        ...(raw.status !== undefined ? { status: raw.status } : {}),
        ...(raw.agent_id !== undefined ? { agent_id: raw.agent_id } : {}),
        ...(raw.updated_after !== undefined ? { updated_after: raw.updated_after } : {}),
        ...(raw.updated_before !== undefined ? { updated_before: raw.updated_before } : {}),
      })
      if (!filterInput.success) throw new PlatformError('MALFORMED_REQUEST')
      const input = raw
      return forMember(session, (tx, actorId) => {
        ownedSpace(tx, actorId, input.workspace_id)
        const after = input.cursor ? tx.tasks.findOwned(actorId, input.cursor) : undefined
        if (input.cursor && after?.task.workspaceId !== input.workspace_id) throw new PlatformError('INVALID_CURSOR')
        const limit = input.limit ?? 30
        const filter = taskRepoFilter(filterInput.data)
        const rows = tx.tasks.listOwned(actorId, input.workspace_id, after, limit + 1, input.query, filter)
        const total = tx.tasks.countOwned(actorId, input.workspace_id, input.query, filter)
        const now = clock()
        const items = rows.slice(0, limit).map(row => taskListItem(
          row, now, turnSummaries(tx.turns.list(row.task.id)), taskQueueWait(tx, row, now, directories.currentDevice())))
        return { items, next_cursor: rows.length > limit ? items.at(-1)?.task_id ?? null : null, total }
      })
    },
    listRecentTasks(session: LocalSession, raw: OperationInput<typeof recentTasksOperation>): OperationOutput<typeof recentTasksOperation> {
      const filterInput = taskFilterSchema.safeParse({
        ...(raw.status !== undefined ? { status: raw.status } : {}),
        ...(raw.agent_id !== undefined ? { agent_id: raw.agent_id } : {}),
        ...(raw.updated_after !== undefined ? { updated_after: raw.updated_after } : {}),
        ...(raw.updated_before !== undefined ? { updated_before: raw.updated_before } : {}),
      })
      if (!filterInput.success) throw new PlatformError('MALFORMED_REQUEST')
      const input = raw
      return forMember(session, (tx, actorId) => {
        const after = input.cursor ? tx.tasks.findOwned(actorId, input.cursor) : undefined
        if (input.cursor && !after) throw new PlatformError('INVALID_CURSOR')
        const limit = input.limit ?? 30
        const filter = taskRepoFilter(filterInput.data)
        const rows = tx.tasks.listRecentOwned(actorId, after, limit + 1, input.query, filter)
        const total = tx.tasks.countRecentOwned(actorId, input.query, filter)
        const now = clock()
        const items = rows.slice(0, limit).map(row => taskListItem(
          row, now, turnSummaries(tx.turns.list(row.task.id)), taskQueueWait(tx, row, now, directories.currentDevice())))
        return { items, next_cursor: rows.length > limit ? items.at(-1)?.task_id ?? null : null, total }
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
        return replaySessionEvents(tx.events, {
          row,
          ...(input.after_event_id !== undefined ? { after_event_id: input.after_event_id } : {}),
          ...(input.limit !== undefined ? { limit: input.limit } : {}),
          snapshot: () => taskView(row, taskDeliveries(tx, row.task.id), clock(),
            turnSummaries(tx.turns.list(row.task.id)),
            taskQueueWait(tx, row, clock(), directories.currentDevice())),
        })
      })
    },
    listSessionMessages(session: LocalSession, input: OperationInput<typeof sessionMessagesOperation>):
      OperationOutput<typeof sessionMessagesOperation> {
      return forMember(session, (tx, actorId) => {
        const row = tx.tasks.findSession(actorId, input.session_id)
        if (!row) throw new PlatformError('RESOURCE_NOT_FOUND')
        ownedSpace(tx, actorId, row.task.workspaceId)
        return querySessionMessages(tx.turns, {
          row,
          ...(input.turn_id !== undefined ? { turn_id: input.turn_id } : {}),
          ...(input.cursor !== undefined ? { cursor: input.cursor } : {}),
          ...(input.limit !== undefined ? { limit: input.limit } : {}),
        })
      })
    },
    taskTimeline(session: LocalSession, input: OperationInput<typeof taskTimelineOperation>):
      OperationOutput<typeof taskTimelineOperation> {
      return forMember(session, (tx, actorId) => {
        const row = ownedTask(tx, actorId, input.task_id)
        return queryTaskTimeline({ events: tx.events, turns: tx.turns }, {
          row, ...(input.turn_id !== undefined ? { turn_id: input.turn_id } : {}),
        })
      })
    },
    createReview,
    cancelTask(session: LocalSession, input: OperationInput<typeof cancelTaskOperation>, metadata: CommandMetadata) {
      return forMember(session, (tx, actorId, role) => {
        const requestHash = hash(JSON.stringify([
          input.task_id, input.execution_id, input.expected_revision, input.reason ?? null,
        ]))
        return acceptCommand(tx.requests, {
          actorId, role, operation: cancelTaskOperation.name, idempotencyKey: metadata.idempotency_key, requestHash,
        }, clock, newId,
        (_resourceId, previous) => {
          const stored = cancelTaskOperation.output.parse(JSON.parse(previous.receiptJson))
          const row = tx.tasks.findOwned(actorId, stored.task_id)
          // Replays against the still-current execution reflect confirmed progress.
          if (row?.execution.id === stored.execution_id) return cancelView(tx, row)
          // An old turn's stop replay may only show that original execution, never the new turn.
          const old = tx.tasks.execution(stored.execution_id)
          if (!old || old.task.ownerId !== actorId || old.task.id !== stored.task_id) return stored
          const state = old.execution.state as TaskView['execution_state']
          return {
            ...stored, execution_state: state,
            command_id: tx.executions.interrupt(old.execution.id)?.id ?? null,
            confirmed_stopped: confirmedStopped(state),
          }
        },
        now => {
          const row = ownedTask(tx, actorId, input.task_id)
          if (row.execution.id !== input.execution_id) {
            const target = tx.tasks.execution(input.execution_id)
            if (target && target.task.id === row.task.id && target.task.ownerId === actorId) {
              throw new PlatformError('EXECUTION_MISMATCH')
            }
            throw new PlatformError('RESOURCE_NOT_FOUND')
          }
          if (row.task.revision !== input.expected_revision) throw new PlatformError('REVISION_CONFLICT')
          const decision = cancelDecision(row)
          if (decision === 'cancel_before_send') {
            transitionExecution(tx, row, { state: 'Cancelled', now, eventId: newId() })
          } else if (decision === 'interrupt') {
            if (!deps.execution) throw new PlatformError('CAPABILITY_REQUIRED')
            transitionExecution(tx, row, { state: 'Interrupting', now, eventId: newId(), commandId: newId(), reason: 'user_request' })
          } else if (decision === 'unsupported') {
            throw new PlatformError('CAPABILITY_REQUIRED')
          }
          return { resourceId: row.task.id, result: cancelView(tx, tx.tasks.findOwned(actorId, row.task.id) ?? row) }
        })
      })
    },
    lookupTaskRequest(session: LocalSession, input: OperationInput<typeof lookupRequestOperation>): OperationOutput<typeof lookupRequestOperation> {
      return forMember(session, (tx, actorId) => {
        const { operation, idempotency_key } = input
        if (operation !== submitTaskOperation.name && operation !== cancelTaskOperation.name &&
            operation !== continueTaskOperation.name && operation !== retryTaskOperation.name) {
          throw new PlatformError('CAPABILITY_REQUIRED')
        }
        const prior = tx.requests.find(actorId, operation, idempotency_key)
        if (!prior) return { status: 'not_found' }
        const row = tx.tasks.findOwned(actorId, prior.resourceId)
        if (!row || !tx.workspaces.findOwned(actorId, row.task.workspaceId)) return { status: 'not_found' }
        if (operation === continueTaskOperation.name || operation === retryTaskOperation.name) {
          const { task_id, turn_id, execution_id } = taskReceiptSchema.parse(JSON.parse(prior.receiptJson))
          if (task_id !== row.task.id || turn_id === undefined) throw new PlatformError('INTERNAL_ERROR')
          return { status: 'found', resource: { operation, task_id, turn_id, execution_id } }
        }
        return { status: 'found', resource: { operation, task_id: row.task.id } }
      })
    },
  }
}

export type TaskOperations = ReturnType<typeof createTaskOperations>

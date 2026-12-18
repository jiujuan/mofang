import type { TaskReceipt, TaskView } from '@mofang/contracts/public'
import type { TaskRecord } from './task-repo.js'
import {
  actionBlockersForState, allowedTaskActions, canCancelBeforeSend, canContinue, canRetry, continuationBlocker,
  isPendingConfirmationState, isTerminalExecutionState, retryBlocker,
  type ActionBlockers, type ContinuationBlocker, type RetryBlocker,
} from './task-policy.js'

const terminalResults = {
  Cancelled: 'cancelled', Interrupted: 'interrupted', TimedOut: 'timed_out', Succeeded: 'delivered',
} as const

const connectionStates: Partial<Record<TaskReceipt['execution_state'], TaskReceipt['connection_state']>> = {
  Starting: 'connecting', Running: 'connected', Interrupting: 'suspect', Recovering: 'suspect',
  Unknown: 'disconnected', NeedsAttention: 'disconnected', Finalizing: 'closed', Cancelled: 'closed',
  Failed: 'closed', Interrupted: 'closed', TimedOut: 'closed', Succeeded: 'closed',
}

export function taskResultForExecution(state: string, failurePhase: string | null = null): TaskReceipt['task_result'] {
  if (state === 'Failed') return failurePhase === 'delivery' ? 'delivery_failed' : 'execution_failed'
  return terminalResults[state as keyof typeof terminalResults] ?? 'pending'
}

export function runtimeOutcomeForExecution(state: string, failurePhase: string | null = null): TaskView['runtime_outcome'] {
  if (state === 'Finalizing' || state === 'Succeeded' || failurePhase === 'delivery') return 'normal'
  if (state === 'Interrupted' || state === 'TimedOut') return 'interrupted'
  if (failurePhase === 'execution') return 'failed'
  if (state === 'Unknown') return 'unknown'
  return null
}

export function connectionStateForExecution(state: string): TaskReceipt['connection_state'] {
  return connectionStates[state as TaskReceipt['execution_state']] ?? 'not_started'
}

// Domain view over the latest turn row. All task state and result projections read through this object.
export class Task {
  readonly record: TaskRecord

  constructor(record: TaskRecord) {
    this.record = record
  }

  get id() { return this.record.task.id }
  get sessionId() { return this.record.session.id }
  get workspaceId() { return this.record.task.workspaceId }
  get agentVersionId() { return this.record.task.agentVersionId }
  get goal() { return this.record.task.goal }
  get instructions() { return this.record.task.instructions }
  get result() { return this.record.task.result as TaskReceipt['task_result'] }
  get revision() { return this.record.task.revision }
  get diagnosticId() { return this.record.task.diagnosticId }
  get updatedAt() { return this.record.task.updatedAt }
  get turn() { return this.record.turn }
  get turnId() { return this.record.turn.id }
  get turnNo() { return this.record.turn.turnNo }
  get execution() { return this.record.execution }
  get executionId() { return this.record.execution.id }
  get attemptNo() { return this.record.execution.attemptNo }
  get executionState() { return this.record.execution.state as TaskReceipt['execution_state'] }
  get settled() { return isTerminalExecutionState(this.record.execution.state) }
  get needsConfirmation() { return isPendingConfirmationState(this.record.execution.state) }
  get blocker(): ContinuationBlocker | undefined { return continuationBlocker(this.record) }
  get continuable() { return canContinue(this.record) }
  get retryBlocker(): RetryBlocker | undefined { return retryBlocker(this.record) }
  get canRetry() { return canRetry(this.record) }
  get canCancelBeforeSend() { return canCancelBeforeSend(this.record) }
  get allowedActions() { return allowedTaskActions(this.record) }
  get actionBlockers(): ActionBlockers { return actionBlockersForState(this.record.execution.state) }
  get connectionState() { return connectionStateForExecution(this.record.execution.state) }
  get eventCursor(): TaskReceipt['event_cursor'] {
    return { sequence: this.record.session.lastSequence, event_id: this.record.eventId }
  }

  receipt(deliveryItems: TaskReceipt['delivery_items']): TaskReceipt {
    return {
      task_id: this.id, agent_version_id: this.agentVersionId, session_id: this.sessionId,
      turn_id: this.turnId, turn_no: this.turnNo, execution_id: this.executionId, attempt_no: this.attemptNo,
      revision: this.revision, execution_state: this.executionState,
      task_result: this.result, connection_state: this.connectionState,
      approval_summary: [], delivery_items: deliveryItems, allowed_actions: this.allowedActions,
      action_blockers: this.actionBlockers,
      diagnostic_id: this.diagnosticId, event_cursor: this.eventCursor,
    }
  }
}

export function taskOf(record: TaskRecord): Task {
  return new Task(record)
}

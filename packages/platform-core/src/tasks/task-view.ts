import { piTaskSpecSchema } from '@mofang/contracts/internal'
import { queueWaitSchema, type TaskReceipt, type TaskView, type TurnSummary } from '@mofang/contracts/public'
import type { TaskListItem, TaskRecord, TurnRecord } from './task-repo.js'

export const canCancelBeforeSend = (row: TaskRecord) => (row.execution.state === 'Queued' && row.start.phase === 'pending') ||
  (row.execution.state === 'Preparing' && row.start.phase === 'claimed')

export function taskReceipt(row: TaskRecord, delivery_items: TaskReceipt['delivery_items']): TaskReceipt {
  const { task, session, turn, execution } = row
  const execution_state = execution.state as TaskReceipt['execution_state']
  const actions = canCancelBeforeSend(row) || execution_state === 'Starting' || execution_state === 'Running' ? ['cancel']
    : execution_state === 'Unknown' || execution_state === 'NeedsAttention' ? ['inspect'] : []
  const connection: Partial<Record<TaskReceipt['execution_state'], TaskReceipt['connection_state']>> = {
    Starting: 'connecting', Running: 'connected', Interrupting: 'suspect', Recovering: 'suspect',
    Unknown: 'disconnected', NeedsAttention: 'disconnected', Finalizing: 'closed', Cancelled: 'closed',
    Failed: 'closed', Interrupted: 'closed', TimedOut: 'closed', Succeeded: 'closed',
  }
  return {
    task_id: task.id, agent_version_id: task.agentVersionId, session_id: session.id,
    turn_id: turn.id, turn_no: turn.turnNo, execution_id: execution.id,
    revision: task.revision, execution_state,
    task_result: task.result as TaskReceipt['task_result'],
    connection_state: connection[execution_state] ?? 'not_started',
    approval_summary: [], delivery_items, allowed_actions: actions,
    diagnostic_id: task.diagnosticId, event_cursor: { sequence: session.lastSequence, event_id: row.eventId },
  }
}

export function taskListItem(row: TaskRecord, now: number): TaskListItem {
  const { task, session, execution } = row
  const { binding, selection } = piTaskSpecSchema.parse(JSON.parse(row.specJson))
  const wait = execution.state === 'Queued' && queueWaitSchema.safeParse(JSON.parse(row.environmentJson).queue_wait)
  return {
    task_id: task.id, workspace_id: task.workspaceId, session_id: session.id, execution_id: execution.id,
    agent_version_id: task.agentVersionId, revision: task.revision, goal: task.goal,
    execution_state: execution.state as TaskListItem['execution_state'], task_result: task.result as TaskListItem['task_result'],
    updated_at: new Date(task.updatedAt).toISOString(),
    selected_model: { model_binding_id: binding.model_binding_id, requested_route: selection, actual_route: null },
    ...(wait && wait.success && Date.parse(wait.data.cooldown_until) > now ? { queue_wait: wait.data } : {}),
  }
}

export function turnSummaries(turns: TurnRecord[]): TurnSummary[] {
  return turns.map(turn => ({
    turn_id: turn.id,
    turn_no: turn.turnNo,
    status: turn.status as TurnSummary['status'],
    execution_id: turn.executionId,
    created_at: new Date(turn.createdAt).toISOString(),
  }))
}

export function taskView(
  row: TaskRecord, deliveries: TaskReceipt['delivery_items'], now: number, turns: TurnSummary[] = [],
): TaskView {
  const { execution } = row
  return {
    ...taskReceipt(row, deliveries), ...taskListItem(row, now),
    turn_summaries: turns,
    run_summary: 'Pi RPC',
    runtime_outcome: execution.runtimeOutcome as TaskView['runtime_outcome'],
    failure_phase: execution.failurePhase as TaskView['failure_phase'],
    last_trusted_at: execution.startedAt === null ? null : new Date(execution.runtimeEndedAt ?? execution.startedAt).toISOString(),
    review_summary: execution.state === 'Unknown' ? '执行状态待核查，当前名额仍被占用。'
      : execution.state === 'Finalizing' && execution.stopRequestedAt !== null ? '执行已自然结束，本次停止未生效。'
        : execution.errorCode,
  }
}

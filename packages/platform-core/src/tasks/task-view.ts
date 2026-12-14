import { piTaskSpecSchema } from '@mofang/contracts/internal'
import { queueWaitSchema, type TaskReceipt, type TaskView } from '@mofang/contracts/public'
import type { TaskListItem, TaskRecord } from './task-repo.js'

export const canCancelBeforeSend = (row: TaskRecord) => (row.execution.state === 'Queued' && row.start.phase === 'pending') ||
  (row.execution.state === 'Preparing' && row.start.phase === 'claimed')

export function taskReceipt(row: TaskRecord, delivery_items: TaskReceipt['delivery_items']): TaskReceipt {
  const { task, session, execution } = row
  const execution_state = execution.state as TaskReceipt['execution_state']
  return {
    task_id: task.id, agent_version_id: task.agentVersionId, session_id: session.id, execution_id: execution.id,
    revision: task.revision, execution_state,
    task_result: task.result as TaskReceipt['task_result'],
    connection_state: execution_state === 'Starting' ? 'connecting' : 'not_started',
    approval_summary: [], delivery_items, allowed_actions: canCancelBeforeSend(row) ? ['cancel'] : [],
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

export function taskView(row: TaskRecord, deliveries: TaskReceipt['delivery_items'], now: number): TaskView {
  const { execution } = row
  return {
    ...taskReceipt(row, deliveries), ...taskListItem(row, now),
    run_summary: 'Pi RPC',
    runtime_outcome: execution.runtimeOutcome as TaskView['runtime_outcome'],
    failure_phase: execution.failurePhase as TaskView['failure_phase'],
    last_trusted_at: null,
    review_summary: execution.failurePhase === 'preparation'
      ? '投递前复核未通过。' : null,
  }
}

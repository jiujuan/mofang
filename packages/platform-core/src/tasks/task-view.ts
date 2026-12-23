// Task read projection: receipts, list items and detail views derived from the latest turn.
import { piTaskSpecSchema } from '@mofang/contracts/internal'
import {
  deliverySummarySchema, queueWaitSchema,
  type QueueWait, type TaskReceipt, type TaskView, type TurnSummary,
} from '@mofang/contracts/public'
import type { LocalTransaction } from '../dependencies.js'
import { directoryAdmissionBlocked, taskDirectoryAdmission } from '../execution/directory-admission.js'
import type { TaskListItem, TaskRecord } from './task-repo.js'
import type { TurnRecord } from './turn-repo.js'
import { taskOf } from './task.js'

export { canCancelBeforeSend } from './task-policy.js'

export function taskReceipt(row: TaskRecord, delivery_items: TaskReceipt['delivery_items']): TaskReceipt {
  return taskOf(row).receipt(delivery_items)
}

// Assembles the public delivery summary from raw manifest rows returned by storage.
export function taskDeliveries(tx: LocalTransaction, taskId: string): TaskReceipt['delivery_items'] {
  return tx.deliveries.latestItems(taskId).map(row => deliverySummarySchema.parse({
    key: row.itemKey, required: row.required, status: row.status,
  }))
}

// Active cooldown wait for a queued task, derived from the latest environment snapshot. Directory
// admission waits are projected from live slot holds instead of being persisted here.
export function activeQueueWait(row: TaskRecord, now: number): QueueWait | undefined {
  if (row.execution.state !== 'Queued') return undefined
  try {
    const wait = queueWaitSchema.safeParse(JSON.parse(row.environmentJson).queue_wait)
    if (!wait.success || wait.data.reason === 'directory_busy') return undefined
    return Date.parse(wait.data.cooldown_until) > now ? wait.data : undefined
  } catch {
    return undefined
  }
}

export function taskQueueWait(
  tx: LocalTransaction, row: TaskRecord, now: number, deviceId: string,
): QueueWait | undefined {
  const cooldown = activeQueueWait(row, now)
  if (cooldown) return cooldown
  if (row.execution.state !== 'Queued') return undefined
  const admission = taskDirectoryAdmission(tx, row.task, deviceId)
  if (!admission || !directoryAdmissionBlocked(tx, admission)) return undefined
  return { reason: 'directory_busy', scope: 'directory' }
}

export function taskListItem(
  row: TaskRecord, now: number, turns: TurnSummary[] = [], queueWait?: QueueWait,
): TaskListItem {
  const task = taskOf(row)
  const { binding, selection } = piTaskSpecSchema.parse(JSON.parse(row.specJson))
  const wait = queueWait === undefined ? activeQueueWait(row, now) : queueWait
  return {
    task_id: task.id, workspace_id: task.workspaceId, session_id: task.sessionId, execution_id: task.executionId,
    agent_version_id: task.agentVersionId, agent_id: binding.agent_id, revision: task.revision, goal: task.goal,
    execution_state: task.executionState, task_result: task.result,
    updated_at: new Date(task.updatedAt).toISOString(),
    selected_model: { model_binding_id: binding.model_binding_id, requested_route: selection, actual_route: null },
    turn_summaries: turns,
    ...(wait ? { queue_wait: wait } : {}),
  }
}

export function turnSummaries(turns: TurnRecord[]): TurnSummary[] {
  return turns.map(turn => ({
    turn_id: turn.id,
    turn_no: turn.turnNo,
    status: turn.status as TurnSummary['status'],
    execution_id: turn.executionId,
    ...(turn.attemptNo === null ? {} : { attempt_no: turn.attemptNo }),
    created_at: new Date(turn.createdAt).toISOString(),
  }))
}

export function taskView(
  row: TaskRecord, deliveries: TaskReceipt['delivery_items'], now: number, turns: TurnSummary[] = [],
  queueWait?: QueueWait,
): TaskView {
  const { execution } = row
  const { binding } = piTaskSpecSchema.parse(JSON.parse(row.specJson))
  return {
    ...taskReceipt(row, deliveries), ...taskListItem(row, now, turns, queueWait),
    agent_id: binding.agent_id,
    turn_summaries: turns,
    run_summary: 'Pi RPC',
    runtime_outcome: execution.runtimeOutcome as TaskView['runtime_outcome'],
    failure_phase: execution.failurePhase as TaskView['failure_phase'],
    last_trusted_at: execution.startedAt === null ? null : new Date(execution.runtimeEndedAt ?? execution.startedAt).toISOString(),
    review_summary: execution.state === 'Unknown' ? '执行状态待核查，当前名额仍被占用。'
      : execution.runtimeOutcome === 'normal' && execution.stopRequestedAt !== null ? '执行已自然结束，本次停止未生效。'
        : execution.errorCode,
  }
}

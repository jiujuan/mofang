// Single presentation vocabulary for execution, task-result, turn and delivery states. Labels cover every contract
// value through satisfies records; tone/classification reads only contract predicates, never ad-hoc state arrays.
import {
  isCancelledTaskResult, isDeliveredTaskResult, isFailedTaskResult, isProblemExecutionState,
  isStopConfirmedExecutionState, type DeliveryList, type ExecutionState, type FailurePhase, type TaskResult,
} from '@mofang/contracts/public'

export const executionLabels: Record<ExecutionState, string> = {
  Queued: '排队中', Preparing: '准备中', Starting: '启动中', Running: '执行中', WaitingApproval: '等待确认',
  Interrupting: '已请求停止，等待确认', Recovering: '正在恢复', Unknown: '执行状态待核查', NeedsAttention: '需要核查',
  Finalizing: '正在核验交付', Cancelled: '已取消排队', Interrupted: '已停止', TimedOut: '已超时',
  Failed: '执行失败', Succeeded: '执行完成',
}

export const taskResultLabels: Record<TaskResult, string> = {
  pending: '进行中', awaiting_input: '等待补充信息', cancelled: '已取消', interrupted: '已停止',
  timed_out: '已超时', execution_failed: '执行失败', delivery_failed: '交付失败', delivered: '已交付',
}

export const failurePhaseLabels: Record<FailurePhase, string> = {
  preparation: '准备', execution: '执行', delivery: '交付', workspace: '工作区',
}

export type TaskStatusTone = 'running' | 'success' | 'danger' | 'neutral'

export function taskStatus(task: { execution_state: ExecutionState; task_result: TaskResult }) {
  if (task.task_result === 'delivery_failed') return taskResultLabels.delivery_failed
  if (task.task_result === 'delivered') return taskResultLabels.delivered
  return executionLabels[task.execution_state]
}

export function taskStatusTone(task: { execution_state: ExecutionState; task_result: TaskResult }): TaskStatusTone {
  if (isDeliveredTaskResult(task.task_result)) return 'success'
  if (isFailedTaskResult(task.task_result)) return 'danger'
  if (isCancelledTaskResult(task.task_result)) return 'neutral'
  if (isProblemExecutionState(task.execution_state)) return 'danger'
  if (isStopConfirmedExecutionState(task.execution_state)) return 'neutral'
  return 'running'
}

// Turn rows reuse task state vocabulary but may have a null execution when a turn never started.
export function turnStatusLabel(turn: { status: TaskResult; execution_state: ExecutionState | null }) {
  if (turn.status === 'awaiting_input') return taskResultLabels.awaiting_input
  if (turn.execution_state) return taskStatus({ execution_state: turn.execution_state, task_result: turn.status })
  return taskResultLabels[turn.status]
}

export function turnStatusTone(turn: { status: TaskResult; execution_state: ExecutionState | null }): TaskStatusTone {
  if (turn.status === 'awaiting_input') return 'running'
  if (turn.execution_state) return taskStatusTone({ execution_state: turn.execution_state, task_result: turn.status })
  if (isDeliveredTaskResult(turn.status)) return 'success'
  if (isFailedTaskResult(turn.status)) return 'danger'
  if (isCancelledTaskResult(turn.status)) return 'neutral'
  return 'running'
}

type DeliveryItemStatus = DeliveryList['items'][number]['status']

export const deliveryStatusLabels: Record<DeliveryItemStatus, string> = {
  pending: '等待执行', checking: '正在核验', missing: '缺少成果', invalid: '成果未通过核验',
  transferring: '正在交付', transfer_failed: '交付失败', verified: '已核验',
}

export const deliveryStatusTone: Record<DeliveryItemStatus, TaskStatusTone> = {
  pending: 'running', checking: 'running', missing: 'danger', invalid: 'danger',
  transferring: 'running', transfer_failed: 'danger', verified: 'success',
}

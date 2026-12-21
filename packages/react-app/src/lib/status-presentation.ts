// Single presentation vocabulary for execution, task-result, turn and delivery states. Labels cover every contract
// value through satisfies records; tone/classification reads only contract predicates, never ad-hoc state arrays.
import {
  isCancelledTaskResult, isDeliveredTaskResult, isFailedTaskResult, isProblemExecutionState,
  isStopConfirmedExecutionState, type DeliveryList, type ExecutionState, type FailurePhase, type QueueWait, type TaskResult,
  type WorkspaceChangesetStatus,
  type WorkspaceDirectory, type WorkspaceDirectoryKind, type WorkspaceDirectoryTrust, type WorkspaceIsolationPolicy,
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
  preparation: '准备', execution: '执行', delivery: '交付',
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

export const directoryTrustLabels: Record<WorkspaceDirectoryTrust, string> = {
  trusted: '已信任', untrusted: '待确认信任', missing: '目录缺失', unavailable: '目录不可用',
}

export const directoryKindLabels: Record<WorkspaceDirectoryKind, string> = {
  default: '默认目录', selected: '本机目录',
}

export const isolationPolicyLabels: Record<WorkspaceIsolationPolicy, string> = {
  parallel: '并行（独立副本）', serial: '串行',
}

export const isolationPolicyNotices: Record<WorkspaceIsolationPolicy, string> = {
  parallel: '并行：同一工作空间最多同时执行两个任务，每个任务使用独立副本。',
  serial: '串行：同一物理目录一次只执行一轮任务；其他空间绑定该目录时也一起排队（directory_busy）。任务变更仍需确认后才回写。',
}

// Queue wait wording shared by list rows and detail panels; directory waits have no cooldown deadline.
export function queueWaitLabel(wait: QueueWait): string {
  if (wait.reason === 'directory_busy') return '同目录任务执行中，等待空闲'
  return wait.reason === 'rate_limited' ? '请求受限，等待模型冷却' : '额度用尽，等待恢复'
}

export function queueWaitNotice(wait: QueueWait): string {
  if (wait.reason === 'directory_busy') return '该目录正在执行另一轮任务，本轮排队等待；可取消排队。'
  const reason = wait.reason === 'rate_limited' ? '模型请求受限' : '模型额度用尽'
  return `${reason}，预计恢复于 ${new Date(wait.cooldown_until).toLocaleString()}。`
}

export function directoryTrustTone(trust: WorkspaceDirectoryTrust): TaskStatusTone {
  if (trust === 'trusted') return 'success'
  if (trust === 'untrusted') return 'running'
  return 'danger'
}

export function directoryTrustNotice(trust: WorkspaceDirectoryTrust): string {
  switch (trust) {
    case 'trusted': return '已确认信任，可用于提交任务和回写。'
    case 'untrusted': return '尚未确认信任，提交任务和回写会被阻止。'
    case 'missing': return '目录暂时缺失，恢复后可重新检测；若目录已被替换，请重新选择。'
    case 'unavailable': return '目录不可用或已被替换，请重新选择目录。'
    default: return '目录状态待确认。'
  }
}

// Single source for directory status wording shown in the workspace settings and task composer.
export const workspaceChangesStatusLabels: Record<WorkspaceChangesetStatus, string> = {
  pending: '待确认回写', conflicted: '存在冲突', applying: '正在回写', recovery_required: '回写中断待恢复',
  applied: '已回写', discarded: '已丢弃', superseded: '已被前序变更取代', expired: '已过期', failed: '回写失败',
}

export const workspaceChangeActionLabels: Record<string, string> = {
  create: '新增', overwrite: '覆盖', delete: '删除', keep_both: '保留两者', skip: '跳过',
}

export function workspaceDirectoryHint(directory: WorkspaceDirectory | undefined): string | undefined {
  if (!directory) return undefined
  const name = directory.display_name
  if (directory.trust === 'trusted') return `目录：${name}（已信任）。`
  if (directory.trust === 'untrusted') return `目录：${name}（待确认信任）。请先在工作空间设置中确认信任。`
  if (directory.trust === 'missing') return `目录：${name}（缺失）。请恢复目录或重新选择。`
  return `目录：${name}（不可用）。请重新选择目录。`
}

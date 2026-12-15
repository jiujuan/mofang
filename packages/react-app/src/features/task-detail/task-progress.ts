import type { SessionFrame, TaskReceipt, TaskView } from '@mofang/contracts/public'

type EventFrame = Extract<SessionFrame, { kind: 'event' }>

export const executionLabels: Record<TaskReceipt['execution_state'], string> = {
  Queued: '排队中', Preparing: '准备中', Starting: '启动中', Running: '执行中', WaitingApproval: '等待确认',
  Interrupting: '已请求停止，等待确认', Recovering: '正在恢复', Unknown: '执行状态待核查', NeedsAttention: '需要核查',
  Finalizing: '正在核验交付', Cancelled: '已取消排队', Interrupted: '已停止', TimedOut: '已超时',
  Failed: '执行失败', Succeeded: '执行完成',
}

export function taskStatus(task: Pick<TaskReceipt, 'execution_state' | 'task_result'>) {
  if (task.task_result === 'delivery_failed') return '交付失败'
  if (task.task_result === 'delivered') return '已交付'
  return executionLabels[task.execution_state]
}

export type TaskStatusTone = 'running' | 'success' | 'danger' | 'neutral'

export function taskStatusTone(task: Pick<TaskReceipt, 'execution_state' | 'task_result'>): TaskStatusTone {
  if (task.task_result === 'delivered') return 'success'
  if (['delivery_failed', 'execution_failed', 'timed_out'].includes(task.task_result)) return 'danger'
  if (['cancelled', 'interrupted'].includes(task.task_result)) return 'neutral'
  if (['Failed', 'TimedOut', 'NeedsAttention', 'Unknown'].includes(task.execution_state)) return 'danger'
  if (['Cancelled', 'Interrupted'].includes(task.execution_state)) return 'neutral'
  return 'running'
}

export function newestSnapshot(previous: TaskView | undefined, next: TaskView) {
  if (previous && (previous.revision > next.revision || previous.event_cursor.sequence > next.event_cursor.sequence)) return previous
  return next
}

export function mergeEvents(left: EventFrame[], right: EventFrame[]) {
  const bySequence = new Map(left.map(frame => [frame.event.sequence, frame]))
  for (const frame of right) if (!bySequence.has(frame.event.sequence)) bySequence.set(frame.event.sequence, frame)
  return [...bySequence.values()].sort((a, b) => a.event.sequence - b.event.sequence)
}

export function eventTitle(frame: EventFrame) {
  const event = frame.event
  switch (event.event_type) {
    case 'task.accepted': return '任务已受理'
    case 'execution.state_changed': return taskStatus(event.payload)
    case 'runtime.finished': return { normal: '执行引擎已完成', failed: '执行引擎报告失败', interrupted: '执行引擎已停止', unknown: '执行结束状态待核查' }[event.payload.outcome]
    case 'runtime.failed': return '执行失败 · ' + event.payload.code
    case 'delivery.updated': return event.payload.item.status === 'verified' ? '成果已通过核验' : '成果交付状态已更新'
    case 'assistant.thinking': return 'AI 思考过程'
    case 'assistant.answer': return 'AI 回答'
  }
}

// Reassembles streamed assistant output in session order. Content events never change the task revision.
export function assistantContent(events: EventFrame[]) {
  let thinking = ''
  let answer = ''
  for (const { event } of events) {
    if (event.event_type === 'assistant.thinking') thinking += event.payload.delta
    else if (event.event_type === 'assistant.answer') answer += event.payload.delta
  }
  return { thinking, answer }
}

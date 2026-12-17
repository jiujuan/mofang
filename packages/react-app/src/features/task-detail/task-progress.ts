// Task state presentation helpers: execution labels, event titles, assistant stream assembly and continuation gating.
import type {
  DeliveryTurn, DeliveryTurnAttempt, SessionEvent, SessionFrame, TaskContextTurn, TaskReceipt, TaskView, TurnSummary, TurnTimeline,
} from '@mofang/contracts/public'

type EventFrame = Extract<SessionFrame, { kind: 'event' }>
type EventOfType<Type extends SessionEvent['event_type']> = Extract<SessionEvent, { event_type: Type }>

export const executionLabels: Record<TaskReceipt['execution_state'], string> = {
  Queued: '排队中', Preparing: '准备中', Starting: '启动中', Running: '执行中', WaitingApproval: '等待确认',
  Interrupting: '已请求停止，等待确认', Recovering: '正在恢复', Unknown: '执行状态待核查', NeedsAttention: '需要核查',
  Finalizing: '正在核验交付', Cancelled: '已取消排队', Interrupted: '已停止', TimedOut: '已超时',
  Failed: '执行失败', Succeeded: '执行完成',
}

const resultLabels: Record<TaskReceipt['task_result'], string> = {
  pending: '进行中', awaiting_input: '等待补充信息', cancelled: '已取消', interrupted: '已停止',
  timed_out: '已超时', execution_failed: '执行失败', delivery_failed: '交付失败', delivered: '已交付',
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

// Turn rows reuse task state vocabulary but may have a null execution when a turn never started.
export function turnStatusLabel(turn: Pick<TurnTimeline, 'status' | 'execution_state'>) {
  if (turn.status === 'awaiting_input') return '等待补充信息'
  if (turn.execution_state) return taskStatus({ execution_state: turn.execution_state, task_result: turn.status })
  return resultLabels[turn.status]
}

export function turnStatusTone(turn: Pick<TurnTimeline, 'status' | 'execution_state'>): TaskStatusTone {
  if (turn.status === 'awaiting_input') return 'running'
  if (turn.execution_state) return taskStatusTone({ execution_state: turn.execution_state, task_result: turn.status })
  if (turn.status === 'delivered') return 'success'
  if (['execution_failed', 'delivery_failed', 'timed_out'].includes(turn.status)) return 'danger'
  if (['cancelled', 'interrupted'].includes(turn.status)) return 'neutral'
  return 'running'
}

export function summarizeTurns(turns: TurnSummary[] | undefined) {
  if (!turns?.length) return undefined
  const latest = turns[turns.length - 1]!
  return { count: turns.length, latest, label: `第 ${latest.turn_no} 轮 · ${resultLabels[latest.status]}` }
}

// Mirrors the host continuation policy: unclear or still-running turns block a new turn.
const pendingConfirmationStates = ['Unknown', 'NeedsAttention'] as const
const unsettledExecutionStates = [
  'Queued', 'Preparing', 'Starting', 'Running', 'WaitingApproval', 'Interrupting', 'Recovering', 'Finalizing',
] as const

export type ContinuationBlocker = 'pending_confirmation' | 'unsettled' | 'missing_turn'

export function continuationGate(task: Pick<TaskView, 'execution_state' | 'task_result' | 'turn_id'>):
  { canSend: true } | { canSend: false; blocker: ContinuationBlocker; reason: string } {
  if ((pendingConfirmationStates as readonly string[]).includes(task.execution_state)) {
    return { canSend: false, blocker: 'pending_confirmation', reason: '上一轮执行状态待确认，请先核对后再继续对话。' }
  }
  if (task.task_result === 'pending' && (unsettledExecutionStates as readonly string[]).includes(task.execution_state)) {
    return { canSend: false, blocker: 'unsettled', reason: '上一轮尚未结束，请等待完成后再继续对话。' }
  }
  if (!task.turn_id) return { canSend: false, blocker: 'missing_turn', reason: '正在读取当前轮次，请稍候。' }
  return { canSend: true }
}

// Display gating mirrors the host retry policy. The host remains the only authority: retry is enabled only when the
// task projection exposes it in allowed_actions and the turn still matches the current attempt.
export type RetryBlocker =
  | 'session_unavailable' | 'not_current' | 'pending_confirmation' | 'unsettled' | 'delivered' | 'not_retryable'

export function retryGate({ task, turn, revoked }: {
  task: Pick<TaskView, 'turn_id' | 'execution_id' | 'execution_state' | 'task_result' | 'allowed_actions'>
  turn: Pick<TurnTimeline, 'turn_id' | 'execution_id' | 'execution_state' | 'status'>
  revoked?: string | undefined
}): { allowed: true } | { allowed: false; blocker: RetryBlocker; reason: string } {
  if (revoked) return { allowed: false, blocker: 'session_unavailable', reason: '会话已失效，请重新连接后再试。' }
  if (!task.turn_id || turn.turn_id !== task.turn_id || (turn.execution_id !== null && turn.execution_id !== task.execution_id)) {
    return { allowed: false, blocker: 'not_current', reason: '仅当前轮次的最新尝试可重试。' }
  }
  if (task.allowed_actions.includes('retry')) return { allowed: true }
  if ((pendingConfirmationStates as readonly string[]).includes(task.execution_state)) {
    return { allowed: false, blocker: 'pending_confirmation', reason: '执行状态待确认，请先核查后再重试。' }
  }
  if (task.task_result === 'pending' && (unsettledExecutionStates as readonly string[]).includes(task.execution_state)) {
    return { allowed: false, blocker: 'unsettled', reason: '本轮尚未结束，请等待完成后再重试。' }
  }
  if (task.task_result === 'delivered' || task.execution_state === 'Succeeded') {
    return { allowed: false, blocker: 'delivered', reason: '本轮已交付，无需重试。' }
  }
  return { allowed: false, blocker: 'not_retryable', reason: '当前状态不可重试。' }
}

// The host marks cancellable executions through allowed_actions; the composer mirrors that decision.
export function stopActionGate(task: Pick<TaskView, 'allowed_actions'>):
  { allowed: true } | { allowed: false; reason: string } {
  if (task.allowed_actions.includes('cancel')) return { allowed: true }
  return { allowed: false, reason: '当前没有可以停止的执行。' }
}

export function retryAttemptLabel(attemptNo: number | undefined, executionId: string) {
  return `重试 · 第 ${attemptNo ?? 1} 次尝试 · 执行 ${executionId}`
}

// Older responses may not carry the attempts list yet, so the latest attempt fields stay the fallback view.
export function deliveryAttempts(turn: DeliveryTurn): DeliveryTurnAttempt[] {
  if (turn.attempts?.length) return turn.attempts
  return [{
    attempt_no: turn.attempt_no ?? 1, execution_id: turn.execution_id, task_result: turn.task_result,
    runtime_outcome: turn.runtime_outcome, execution_state: turn.execution_state,
    failure_phase: turn.failure_phase, items: turn.items,
  }]
}

export function deliveryAttemptLabel(attempt: Pick<DeliveryTurnAttempt, 'attempt_no' | 'execution_id'>, current: boolean) {
  return `第 ${attempt.attempt_no} 次尝试 · 执行 ${attempt.execution_id} · ${current ? '当前尝试' : '历史尝试'}`
}

// Context source card summaries keep reference counts and authorization readable without exposing bodies.
export function shortDigest(digest: string, length = 12) {
  return digest.length > length ? digest.slice(0, length) + '…' : digest
}

export function contextSourceSummary(
  turn: Pick<TaskContextTurn, 'schema_version' | 'history_messages' | 'input_refs' | 'artifact_refs' | 'authorization'>,
) {
  return {
    version: `快照 v${turn.schema_version}`,
    counts: `历史消息 ${turn.history_messages.length} · 附件 ${turn.input_refs.length} · 产物 ${turn.artifact_refs.length}`,
    authorization: turn.authorization ? `授权 ${turn.authorization.basis}` : '无授权依据',
  }
}

// Command feedback belongs to the execution that produced it; an old turn's stop notice never carries into a new turn.
export function commandForExecution<Command extends { executionId?: string | undefined }>(
  command: Command | undefined, executionId: string | undefined,
): Command | undefined {
  return command && command.executionId === executionId ? command : undefined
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

export function progressTitle(event: SessionEvent) {
  switch (event.event_type) {
    case 'task.accepted': return '任务已受理'
    case 'task.retried': return `重试已受理 · 第 ${event.payload.attempt_no} 次尝试`
    case 'execution.state_changed': return taskStatus(event.payload)
    case 'runtime.finished': return { normal: '执行引擎已完成', failed: '执行引擎报告失败', interrupted: '执行引擎已停止', unknown: '执行结束状态待核查' }[event.payload.outcome]
    case 'runtime.failed': return '执行失败 · ' + event.payload.code
    case 'delivery.updated': return event.payload.item.status === 'verified' ? '成果已通过核验' : '成果交付状态已更新'
    case 'assistant.thinking': return 'AI 思考过程'
    case 'assistant.answer': return 'AI 回答'
  }
}

export function eventTitle(frame: EventFrame) {
  return progressTitle(frame.event)
}

const activeExecutionStates = [
  'Queued', 'Preparing', 'Starting', 'Running', 'WaitingApproval', 'Interrupting', 'Recovering', 'Finalizing',
] as const

export function isActiveExecutionState(state: string | null | undefined) {
  return !!state && (activeExecutionStates as readonly string[]).includes(state)
}

// Merges persisted turn progress with live non-assistant frames for the same turn, deduplicated by event id.
export function mergeTurnProgress(persisted: SessionEvent[], events: EventFrame[], turnId: string) {
  const byId = new Map(persisted.map(event => [event.event_id, event]))
  for (const { event } of events) {
    if (event.turn_id !== turnId || event.event_type.startsWith('assistant.')) continue
    if (!byId.has(event.event_id)) byId.set(event.event_id, event)
  }
  return [...byId.values()].sort((left, right) => left.sequence - right.sequence)
}

// Reassembles streamed assistant output in session order, optionally scoped to one turn. Content never changes the task revision.
export function assistantContent(events: EventFrame[], turnId?: string) {
  let thinking = ''
  let answer = ''
  for (const { event } of events) {
    if (turnId !== undefined && event.turn_id !== turnId) continue
    if (event.event_type === 'assistant.thinking') thinking += (event as EventOfType<'assistant.thinking'>).payload.delta
    else if (event.event_type === 'assistant.answer') answer += (event as EventOfType<'assistant.answer'>).payload.delta
  }
  return { thinking, answer }
}

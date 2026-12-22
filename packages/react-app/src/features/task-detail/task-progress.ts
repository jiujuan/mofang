// Task state presentation helpers: execution labels, event titles, assistant stream assembly and continuation gating.
import type {
  SessionEvent, SessionFrame, TaskContextTurn, TaskView, TurnSummary, TurnTimeline,
} from '@mofang/contracts/public'
import { failurePhaseLabels, taskResultLabels, taskStatus } from '../../lib/status-presentation.js'

export { executionLabels, taskResultLabels, taskStatus, taskStatusTone, turnStatusLabel, turnStatusTone } from '../../lib/status-presentation.js'
export type { TaskStatusTone } from '../../lib/status-presentation.js'

type EventFrame = Extract<SessionFrame, { kind: 'event' }>
type EventOfType<Type extends SessionEvent['event_type']> = Extract<SessionEvent, { event_type: Type }>

export function summarizeTurns(turns: TurnSummary[] | undefined) {
  if (!turns?.length) return undefined
  const latest = turns[turns.length - 1]!
  return { count: turns.length, latest, label: `第 ${latest.turn_no} 轮 · ${taskResultLabels[latest.status]}` }
}

// Action policy is authoritative in the host and reaches the page as action_blockers. Local checks below only cover
// facts the host cannot know about: a revoked session, a stale turn selection or a task view still being loaded.
type Blocker<T extends string> = { blocker: T; reason: string }

const continuationReasons = {
  pending_confirmation: '上一轮执行状态待确认，请先核对后再继续对话。',
  unsettled: '上一轮尚未结束，请等待完成后再继续对话。',
  unknown: '平台尚未提供执行状态，请刷新任务后重试。',
} as const

export type ContinuationBlocker = keyof typeof continuationReasons | 'missing_turn'

export function continuationGate(task: Pick<TaskView, 'action_blockers' | 'turn_id'>):
  { canSend: true } | ({ canSend: false } & Blocker<ContinuationBlocker>) {
  if (!task.turn_id) return { canSend: false, blocker: 'missing_turn', reason: '正在读取当前轮次，请稍候。' }
  if (!task.action_blockers) return { canSend: false, blocker: 'unknown', reason: continuationReasons.unknown }
  const code = task.action_blockers.continue
  if (!code) return { canSend: true }
  return { canSend: false, blocker: code, reason: continuationReasons[code] }
}

const retryReasons = {
  pending_confirmation: '执行状态待确认，请先核查后再重试。',
  unsettled: '本轮尚未结束，请等待完成后再重试。',
  delivered: '本轮已交付，无需重试。',
  not_retryable: '当前状态不可重试。',
  unknown: '平台尚未提供执行状态，请刷新任务后重试。',
} as const

export type RetryBlocker =
  | 'session_unavailable' | 'not_current' | keyof typeof retryReasons

export function retryGate({ task, turn, revoked }: {
  task: Pick<TaskView, 'turn_id' | 'execution_id' | 'action_blockers'>
  turn: Pick<TurnTimeline, 'turn_id' | 'execution_id' | 'execution_state' | 'status'>
  revoked?: string | undefined
}): { allowed: true } | ({ allowed: false } & Blocker<RetryBlocker>) {
  if (revoked) return { allowed: false, blocker: 'session_unavailable', reason: '会话已失效，请重新连接后再试。' }
  if (!task.turn_id || turn.turn_id !== task.turn_id || (turn.execution_id !== null && turn.execution_id !== task.execution_id)) {
    return { allowed: false, blocker: 'not_current', reason: '仅当前轮次的最新尝试可重试。' }
  }
  if (!task.action_blockers) return { allowed: false, blocker: 'unknown', reason: retryReasons.unknown }
  const code = task.action_blockers.retry
  if (!code) return { allowed: true }
  return { allowed: false, blocker: code, reason: retryReasons[code] }
}

// The host marks cancellable executions through allowed_actions; the composer mirrors that decision.
export function stopActionGate(task: Pick<TaskView, 'allowed_actions'>):
  { allowed: true } | { allowed: false; reason: string } {
  if (task.allowed_actions.includes('cancel')) return { allowed: true }
  return { allowed: false, reason: '当前没有可以停止的执行。' }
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
    case 'runtime.failed': return '执行失败 · ' + (failureHint(event.payload.code) ?? event.payload.code)
    case 'delivery.updated': return event.payload.item.status === 'verified' ? '成果已通过核验' : '成果交付状态已更新'
    case 'assistant.thinking': return 'AI 思考过程'
    case 'assistant.answer': return 'AI 回答'
    case 'assistant.message.start': return event.payload.channel === 'thinking' ? 'AI 思考开始' : 'AI 回答开始'
    case 'assistant.message.end': return event.payload.channel === 'thinking' ? 'AI 思考完成' : 'AI 回答完成'
    case 'tool.requested': return `工具请求 · ${event.payload.tool_name}`
    case 'tool.decided': return {
      allow: '已允许工具', deny: '已拒绝工具', require_approval: '工具等待确认',
    }[event.payload.decision] + ` · ${event.payload.tool_name}`
    case 'tool.started': return `工具执行中 · ${event.payload.tool_name}`
    case 'tool.finished': return `工具已完成 · ${event.payload.tool_name}`
    case 'tool.failed': return `工具执行失败 · ${event.payload.tool_name}`
    case 'workspace.directory_bound': return '工作空间目录已绑定'
    case 'workspace.directory_trust_changed': return '工作空间目录信任状态已更新'
    case 'workspace.directory_unavailable': return '工作空间目录不可用'
    case 'task.workspace_ready': return '任务工作副本已就绪'
    case 'execution.changes_ready': return '文件变更集已生成'
    case 'execution.conflict_detected': return '文件回写存在冲突'
    case 'execution.changes_applied': return '文件变更已回写'
    case 'execution.changes_recovery_required': return '文件回写中断，待核对恢复'
  }
}

export function eventTitle(frame: EventFrame) {
  return progressTitle(frame.event)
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

export interface AssistantMessageBoundary {
  messageId: string
  channel: 'thinking' | 'answer'
  text: string
  started: boolean
  ended: boolean
}

// Reassembles streamed assistant output in session order, optionally scoped to one turn. Content never changes the task revision.
// Deltas carry an optional message_id: grouped when present, appended to the legacy aggregate when absent.
export function assistantContent(events: EventFrame[], turnId?: string) {
  let thinking = ''
  let answer = ''
  const tools = new Map<string, AssistantToolCall>()
  const messages = new Map<string, AssistantMessageBoundary>()
  const group = (channel: 'thinking' | 'answer', messageId: string) => {
    const key = `${channel}:${messageId}`
    let current = messages.get(key)
    if (!current) {
      current = { messageId, channel, text: '', started: false, ended: false }
      messages.set(key, current)
    }
    return current
  }
  for (const { event } of events) {
    if (turnId !== undefined && event.turn_id !== turnId) continue
    if (event.event_type === 'assistant.thinking' || event.event_type === 'assistant.answer') {
      const channel = event.event_type === 'assistant.thinking' ? 'thinking' : 'answer'
      const { delta, message_id: messageId } = (event as EventOfType<'assistant.thinking' | 'assistant.answer'>).payload
      if (channel === 'thinking') thinking += delta
      else answer += delta
      if (messageId) group(channel, messageId).text += delta
      continue
    }
    if (event.event_type === 'assistant.message.start' || event.event_type === 'assistant.message.end') {
      const { message_id: messageId, channel } = (event as EventOfType<'assistant.message.start' | 'assistant.message.end'>).payload
      const current = group(channel, messageId)
      if (event.event_type === 'assistant.message.start') current.started = true
      else current.ended = true
      continue
    }
    const tool = readToolCall(event)
    if (tool) tools.set(tool.tool_call_id, { ...tools.get(tool.tool_call_id), ...tool })
  }
  return { thinking, answer, tools: [...tools.values()], messages: [...messages.values()] }
}

export type AssistantToolCallStatus = 'running' | 'succeeded' | 'failed'

export interface AssistantToolCall {
  tool_call_id: string
  tool_name: string
  status: AssistantToolCallStatus
  input?: string
  output?: string
}

const toolCallStatuses = new Set<string>(['running', 'succeeded', 'failed'])

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

// The contract does not define tool-call events yet; read the reserved assistant.tool_call shape leniently so the UI
// is ready once the event ships, while malformed or unknown events are ignored instead of breaking the stream.
function readToolCall(event: SessionEvent): AssistantToolCall | undefined {
  const record = asRecord(event)
  if (!record || record.event_type !== 'assistant.tool_call') return undefined
  const payload = asRecord(record.payload)
  const id = payload?.tool_call_id
  const name = payload?.tool_name
  const status = payload?.status
  if (typeof id !== 'string' || typeof name !== 'string' || typeof status !== 'string' || !toolCallStatuses.has(status)) {
    return undefined
  }
  return {
    tool_call_id: id, tool_name: name, status: status as AssistantToolCallStatus,
    ...(typeof payload?.input_summary === 'string' ? { input: payload.input_summary } : {}),
    ...(typeof payload?.output_summary === 'string' ? { output: payload.output_summary } : {}),
  }
}

export type AssistantPhase = 'preparing' | 'thinking' | 'answering' | 'done'

// Derives the assistant header state from execution progress so the icon, label and tooltip stay in sync.
export function assistantPhase({ running, thinking, answer }: { running: boolean; thinking: string; answer: string }): AssistantPhase {
  if (!running) return 'done'
  if (answer.trim()) return 'answering'
  if (thinking.trim()) return 'thinking'
  return 'preparing'
}

export const assistantPhaseLabels: Record<AssistantPhase, string> = {
  preparing: '思考中…', thinking: '思考中…', answering: '正在回答…', done: '已思考',
}

export const assistantPhaseHints: Record<AssistantPhase, string> = {
  preparing: '模型正在准备回答', thinking: '模型正在思考', answering: '模型正在生成回答', done: '思考已完成',
}

const failureHints: Record<string, string> = {
  stream_incomplete: '回答达到长度上限被截断',
  invalid_answer: '模型返回的回答无法交付',
  request_failed: '模型请求失败',
  authentication_failed: '模型认证失败',
  permission_denied: '模型访问被拒绝',
  rate_limited: '模型请求受限',
  quota_exhausted: '模型额度已用尽',
  model_unavailable: '模型当前不可用',
}

// Maps runtime failure codes to a short user-facing reason; unknown codes stay visible as-is.
export function failureHint(code: string | null | undefined) {
  return code ? failureHints[code] : undefined
}

export function failureMessage(error: Pick<TurnTimeline['errors'][number], 'code' | 'failure_phase'>) {
  const hint = failureHint(error.code)
  const phase = failurePhaseLabels[error.failure_phase]
  return hint ? `${hint}（${error.code} · ${phase}）` : `${error.code}（${phase}）`
}

// The error bound to the task's current diagnostic id identifies why the turn failed.
export function failureCodeFromTurns(turns: TurnTimeline[] | undefined, diagnosticId: string | null | undefined) {
  if (!diagnosticId) return undefined
  for (const turn of turns ?? []) {
    for (const error of turn.errors) if (error.diagnostic_id === diagnosticId) return error.code
  }
  return undefined
}

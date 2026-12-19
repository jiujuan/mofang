import type { TaskView, SessionFrame, SessionMessagesResult, TaskTimelineResult, TurnTimeline } from '@mofang/contracts/public'
import { sessionEventSchema } from '@mofang/contracts/public'
import type { TaskRecord } from '../tasks/task-repo.js'
import type { SessionMessageRow, TimelineTurnRow, TurnsRepo } from '../tasks/turn-repo.js'
import { PlatformError } from '../kernel/errors.js'
import { normalizeReplayFloor, planReplay } from './event-cursor.js'
import type { EventRepo, StoredEventRecord } from './event-repo.js'

type EventFrame = Extract<SessionFrame, { kind: 'event' }>
type GapFrame = Extract<SessionFrame, { kind: 'gap' }>
type ReplayFrame = EventFrame | GapFrame

// View records assembled in platform-core from raw storage rows.
export interface SessionMessageRecord {
  messageId: string
  sessionId: string
  taskId: string
  turnId: string
  turnNo: number
  role: 'user' | 'assistant'
  kind: 'answer' | 'outcome_notice'
  sequence: number
  content: string
  createdAt: number
}

export interface TimelineTurnRecord {
  id: string
  turnNo: number
  status: string
  createdAt: number
  executionId: string | null
  attemptNo: number | null
  executionState: string | null
}

function sessionMessageRecord(row: SessionMessageRow): SessionMessageRecord {
  return {
    messageId: row.id, sessionId: row.sessionId, taskId: row.taskId, turnId: row.turnId,
    turnNo: row.turnNo, role: row.role as 'user' | 'assistant',
    kind: row.kind as 'answer' | 'outcome_notice', sequence: row.sequence,
    content: row.content, createdAt: row.createdAt,
  }
}

function timelineTurnRecord(row: TimelineTurnRow): TimelineTurnRecord {
  return {
    id: row.id, turnNo: row.turnNo, status: row.status, createdAt: row.createdAt,
    executionId: row.executionId, attemptNo: row.attemptNo, executionState: row.executionState,
  }
}

export function mapStoredEvent(record: StoredEventRecord, taskId: string): EventFrame | undefined {
  let payload: unknown
  try {
    payload = JSON.parse(record.payloadJson)
  } catch {
    return undefined
  }
  const parsed = sessionEventSchema.safeParse({
    event_id: record.id,
    event_version: record.eventVersion,
    session_id: record.sessionId,
    task_id: taskId,
    turn_id: record.turnId,
    execution_id: record.executionId,
    attempt_no: record.attemptNo,
    sequence: record.sequence,
    source: record.source,
    occurred_at: new Date(record.occurredAt).toISOString(),
    received_at: new Date(record.receivedAt).toISOString(),
    event_type: record.eventType,
    payload,
  })
  if (!parsed.success) return undefined
  return { kind: 'event', task_revision: record.taskRevision, event: parsed.data }
}

// Read-side projection of stored events into session frames; the repository returns raw rows only.
export function sessionEventFrames(row: TaskRecord, records: readonly StoredEventRecord[]): EventFrame[] {
  return records.flatMap(record => {
    const frame = mapStoredEvent(record, row.task.id)
    return frame ? [frame] : []
  })
}

// Concatenated streamed answer deltas for one execution, used when a failed turn must leave a resumable summary.
export function executionAnswerContent(repo: Pick<EventRepo, 'answerPayloads'>, executionId: string): string {
  let content = ''
  for (const payloadJson of repo.answerPayloads(executionId)) {
    try {
      const payload = JSON.parse(payloadJson)
      if (typeof payload?.delta === 'string') content += payload.delta
    } catch {
      // Malformed progress payloads never contribute to the resumable summary.
    }
  }
  return content
}

function gapFrame(from: number, to: number, reason: string, snapshot: TaskView): GapFrame {
  return { kind: 'gap', from_sequence: from, to_sequence: to, reason, snapshot }
}

function messageDto(record: SessionMessageRecord) {
  return {
    message_id: record.messageId,
    session_id: record.sessionId,
    task_id: record.taskId,
    turn_id: record.turnId,
    turn_no: record.turnNo,
    role: record.role,
    kind: record.kind,
    sequence: record.sequence,
    content: record.content,
    created_at: new Date(record.createdAt).toISOString(),
  }
}

export function replaySessionEvents(repo: EventRepo, input: {
  row: TaskRecord
  after_event_id?: string
  limit?: number
  snapshot(): TaskView
}): {
  frames: ReplayFrame[]
  next_cursor: { event_id: string; sequence: number } | null
  high_watermark: { event_id: string; sequence: number }
  replay_floor: number
} {
  const { row } = input
  const highWatermark = { event_id: row.eventId, sequence: row.session.lastSequence }
  const replayFloor = normalizeReplayFloor(row.session.replayFloor ?? 1, highWatermark.sequence)
  const hasCursor = input.after_event_id !== undefined
  const cursorSequence = hasCursor ? repo.eventSequence(row.session.id, input.after_event_id!) : undefined
  const plan = planReplay({
    replayFloor, highWatermark: highWatermark.sequence,
    hasCursor, ...(cursorSequence !== undefined ? { cursorSequence } : {}),
    cursorFound: cursorSequence !== undefined,
  })
  if (plan.unrecoverable) {
    return {
      frames: [gapFrame(plan.unrecoverable.from, plan.unrecoverable.to, plan.unrecoverable.reason, input.snapshot())],
      next_cursor: null, high_watermark: highWatermark, replay_floor: replayFloor,
    }
  }
  const limit = input.limit ?? 50
  const frames: ReplayFrame[] = plan.leading.map(gap =>
    gapFrame(gap.from, gap.to, gap.reason, input.snapshot()))
  const records = repo.eventRecords(row.session.id, plan.startAfter, limit)
  let expected = plan.startAfter + 1
  for (const record of records) {
    if (record.sequence > expected) {
      frames.push(gapFrame(expected, record.sequence - 1, '部分事件缺失，已返回任务快照。', input.snapshot()))
    }
    const mapped = mapStoredEvent(record, row.task.id)
    if (mapped) {
      frames.push(mapped)
    } else {
      // Unknown versions/types never change state or infer success; surface a bounded gap for refresh.
      frames.push(gapFrame(record.sequence, record.sequence,
        '存在无法解析的事件版本或类型，已返回任务快照。', input.snapshot()))
    }
    expected = record.sequence + 1
  }
  if (records.length < limit && expected <= highWatermark.sequence) {
    frames.push(gapFrame(expected, highWatermark.sequence, '部分历史事件不可用，已返回任务快照。', input.snapshot()))
  }
  const lastRecord = records.at(-1)
  const more = records.length === limit && lastRecord !== undefined && lastRecord.sequence < highWatermark.sequence
  return {
    frames,
    next_cursor: more ? { event_id: lastRecord.id, sequence: lastRecord.sequence } : null,
    high_watermark: highWatermark,
    replay_floor: replayFloor,
  }
}

export function listSessionMessages(repo: TurnsRepo, input: {
  row: TaskRecord
  turn_id?: string
  cursor?: string
  limit?: number
}): SessionMessagesResult {
  const { row } = input
  const turns = repo.timelineTurns(row.task.id)
  if (input.turn_id !== undefined && !turns.some(turn => turn.id === input.turn_id)) {
    throw new PlatformError('RESOURCE_NOT_FOUND')
  }
  let afterSequence: number | undefined
  if (input.cursor !== undefined) {
    afterSequence = repo.messageSequence(row.session.id, input.cursor)
    if (afterSequence === undefined) throw new PlatformError('INVALID_CURSOR')
  }
  const limit = input.limit ?? 30
  const records = repo.sessionMessages(row.session.id, {
    ...(afterSequence !== undefined ? { afterSequence } : {}),
    ...(input.turn_id !== undefined ? { turnId: input.turn_id } : {}),
    limit: limit + 1,
  })
  const page = records.slice(0, limit).map(sessionMessageRecord)
  return {
    items: page.map(messageDto),
    next_cursor: records.length > limit ? page.at(-1)!.messageId : null,
  }
}

export function taskTimeline(repo: { events: EventRepo; turns: TurnsRepo }, input: {
  row: TaskRecord
  turn_id?: string
}): TaskTimelineResult {
  const { row } = input
  const turns = repo.turns.timelineTurns(row.task.id).map(timelineTurnRecord)
  const selected = input.turn_id === undefined ? turns : turns.filter(turn => turn.id === input.turn_id)
  if (input.turn_id !== undefined && selected.length === 0) throw new PlatformError('RESOURCE_NOT_FOUND')
  const messages = repo.turns.sessionMessages(row.session.id, {}).map(sessionMessageRecord)
  const events = repo.events.allEventRecords(row.session.id)
  const framesByTurn = new Map<string, EventFrame[]>()
  for (const record of events) {
    const frame = mapStoredEvent(record, row.task.id)
    if (!frame) continue
    const list = framesByTurn.get(record.turnId) ?? []
    list.push(frame)
    framesByTurn.set(record.turnId, list)
  }
  const projected: TurnTimeline[] = selected.map(turn => {
    const turnMessages = messages
      .filter(message => message.turnId === turn.id)
      .map(message => ({
        message_id: message.messageId,
        role: message.role,
        kind: message.kind,
        text: message.content,
        sequence: message.sequence,
        created_at: new Date(message.createdAt).toISOString(),
      }))
    const turnEvents = (framesByTurn.get(turn.id) ?? [])
      .filter(frame => !frame.event.event_type.startsWith('assistant.'))
    const progress = turnEvents.map(frame => frame.event)
    const files = turnEvents.flatMap(({ event }) => event.event_type === 'delivery.updated' ? [{
      event_id: event.event_id,
      item: event.payload.item,
      artifact_ids: event.payload.artifact_ids,
      occurred_at: event.occurred_at,
    }] : [])
    const errors = turnEvents.flatMap(({ event }) => event.event_type === 'runtime.failed' ? [{
      event_id: event.event_id,
      code: event.payload.code,
      diagnostic_id: event.payload.diagnostic_id,
      failure_phase: event.payload.failure_phase,
      occurred_at: event.occurred_at,
    }] : [])
    const assistant = turnMessages.find(message => message.role === 'assistant' && message.kind !== 'outcome_notice')
    const clarification = turn.status === 'awaiting_input' ? {
      awaiting_input: true as const,
      message_id: assistant?.message_id ?? null,
      text: assistant?.text ?? null,
    } : null
    return {
      turn_id: turn.id,
      turn_no: turn.turnNo,
      status: turn.status as TurnTimeline['status'],
      execution_id: turn.executionId,
      ...(turn.attemptNo === null ? {} : { attempt_no: turn.attemptNo }),
      execution_state: turn.executionState as TurnTimeline['execution_state'],
      created_at: new Date(turn.createdAt).toISOString(),
      messages: turnMessages,
      clarification,
      progress,
      files,
      errors,
    } as TurnTimeline
  })
  return { task_id: row.task.id, turns: projected }
}

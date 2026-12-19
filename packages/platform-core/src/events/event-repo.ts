// Event repository contract: append-only session events, source deduplication and event reads.
import type { TaskRecord } from '../tasks/task-repo.js'

export interface StoredEventRecord {
  id: string
  sessionId: string
  executionId: string
  turnId: string
  attemptNo: number
  sequence: number
  taskRevision: number
  eventVersion: number
  eventType: string
  source: string
  sourceKey: string
  payloadJson: string
  occurredAt: number
  receivedAt: number
}

export interface NewEventRecord {
  id: string
  sessionId: string
  executionId: string
  turnId: string
  attemptNo: number
  sequence: number
  taskRevision: number
  eventVersion: number
  eventType: string
  source: string
  sourceKey: string
  payloadJson: string
  occurredAt: number
  receivedAt: number
}

export type ContentEventType = 'assistant.thinking' | 'assistant.answer' |
  'tool.requested' | 'tool.decided' | 'tool.started' | 'tool.finished' | 'tool.failed'

export interface ContentEvent {
  id: string
  type: ContentEventType
  payloadJson: string
  sourceKey: string
  occurredAt: number
  now: number
  // Host-decided tool events are platform-sourced; adapter/worker progress defaults to 'adapter'.
  source?: 'adapter' | 'platform'
}

export interface DiagnosticEventMatch {
  event: StoredEventRecord
  taskId: string
  executionId: string
  turnId: string
  attemptNo: number
}

export interface EventRepo {
  eventSequence(sessionId: string, eventId: string): number | undefined
  eventRecords(sessionId: string, afterSequence: number, limit: number): StoredEventRecord[]
  allEventRecords(sessionId: string): StoredEventRecord[]
  appendContent(row: TaskRecord, event: ContentEvent): boolean
  diagnosticEvents(ownerId: string, diagnosticId: string): DiagnosticEventMatch[]
  // Raw payload JSON for assistant.answer deltas of one execution, ordered by session sequence.
  answerPayloads(executionId: string): string[]
}

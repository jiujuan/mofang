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
  'assistant.message.start' | 'assistant.message.end' |
  'tool.requested' | 'tool.decided' | 'tool.started' | 'tool.finished' | 'tool.failed'

export type LifecycleEventType = 'execution.changes_ready' | 'execution.conflict_detected' |
  'execution.changes_applied' | 'execution.changes_recovery_required'

export interface LifecycleEvent {
  id: string
  type: LifecycleEventType
  payloadJson: string
  sourceKey: string
  occurredAt: number
  now: number
}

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
  appendLifecycle(row: TaskRecord, event: LifecycleEvent): boolean
  diagnosticEvents(ownerId: string, diagnosticId: string): DiagnosticEventMatch[]
  // Raw payload JSON for assistant.answer deltas of one execution, ordered by session sequence.
  answerPayloads(executionId: string): string[]
}

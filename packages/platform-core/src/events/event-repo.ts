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

export interface SessionMessageQuery {
  afterSequence?: number
  turnId?: string
  limit?: number
}

export interface EventRepo {
  eventSequence(sessionId: string, eventId: string): number | undefined
  eventRecords(sessionId: string, afterSequence: number, limit: number): StoredEventRecord[]
  allEventRecords(sessionId: string): StoredEventRecord[]
  messageSequence(sessionId: string, messageId: string): number | undefined
  sessionMessages(sessionId: string, query: SessionMessageQuery): SessionMessageRecord[]
  timelineTurns(taskId: string): TimelineTurnRecord[]
}

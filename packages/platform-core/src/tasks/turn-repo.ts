// Turn repository contract: turns, messages and session cursors.
import type { NewEventRecord } from '../events/event-repo.js'
import type { AcceptedTask } from './task-repo.js'

export interface TurnRecord {
  id: string
  taskId: string
  sessionId: string
  turnNo: number
  requestId: string
  status: string
  createdAt: number
  executionId: string | null
  attemptNo: number | null
}

export type MessageKind = 'answer' | 'outcome_notice'

export interface MessageRecord {
  id: string
  sessionId: string
  turnId: string
  role: 'user' | 'assistant'
  kind: MessageKind
  content: string
  sequence: number
  createdAt: number
}

export interface TurnInputRecord {
  turnId: string
  taskId: string
  workspaceId: string
  inputId: string
  position: number
  nameKey: string
  sha256: string
}

export interface AcceptedTurn {
  id: string
  taskId: string
  sessionId: string
  turnNo: number
  requestId: string
  status?: string
  createdAt: number
  messages: { id: string; role: 'user' | 'assistant'; content: string; sequence: number; createdAt: number }[]
  inputs?: {
    taskId: string
    workspaceId: string
    inputId: string
    position: number
    nameKey: string
    sha256: string
  }[]
}

export interface AcceptedTurnInput {
  taskId: string
  workspaceId: string
  inputId: string
  position: number
  nameKey: string
  sha256: string
}

export interface AcceptedTurnGraph {
  requestId: string
  taskId: string
  ownerId: string
  sessionId: string
  expected: { revision: number; lastSequence: number }
  turn: { id: string; turnNo: number; createdAt: number }
  message: { id: string; role: 'user'; content: string; sequence: number; createdAt: number }
  execution: { id: string; createdAt: number }
  commandId: string
  eventId: string
  revision: number
  sequence: number
  snapshots: AcceptedTask['snapshots']
  inputs?: AcceptedTurnInput[]
  deliveries?: { id: string; itemKey: string; required: boolean; ruleJson: string }[]
}

// A retry copies the turn's fixed snapshots and delivery manifest onto a new attempt execution.
export interface AcceptedRetryGraph {
  requestId: string
  taskId: string
  ownerId: string
  sessionId: string
  turnId: string
  previousExecutionId: string
  expected: { revision: number; lastSequence: number }
  execution: { id: string; attemptNo: number; createdAt: number }
  snapshots: { id: string; kind: 'spec' | 'context' | 'policy' | 'environment'; sequence: number; schemaVersion: number;
    contentJson: string; digest: string }[]
  deliveries: { id: string; itemKey: string; required: boolean; ruleJson: string }[]
  commandId: string
  eventId: string
  revision: number
  sequence: number
}

export interface AssistantMessageInput {
  id: string
  sessionId: string
  turnId: string
  turnNo: number
  content: string
  // Defaults to 'answer'; unfinished turns record a platform-written 'outcome_notice' in the same assistant slot.
  kind?: MessageKind
  createdAt: number
}

export interface AssistantMessageRecord {
  id: string
  sessionId: string
  turnId: string
  kind: MessageKind
  content: string
  sequence: number
  createdAt: number
}

export interface TurnAcceptancePlan {
  expected: { taskId: string; ownerId: string; revision: number; lastSequence: number }
  task: { revision: number; result: 'pending'; updatedAt: number }
  session: { id: string; lastSequence: number }
  turn: {
    id: string; taskId: string; sessionId: string; turnNo: number; requestId: string; status: 'pending'; createdAt: number
  }
  message: {
    id: string; sessionId: string; turnId: string; role: 'user'; content: string; sequence: number; createdAt: number
  }
  execution: { id: string; taskId: string; sessionId: string; turnId: string; createdAt: number }
  snapshots: {
    id: string; kind: 'spec' | 'context' | 'policy' | 'environment'; schemaVersion: number
    contentJson: string; digest: string; executionId: string; sequence: number; capturedAt: number
  }[]
  event: NewEventRecord
  command: {
    id: string; executionId: string; kind: 'start'; dedupeKey: 'initial'; payloadJson: string; createdAt: number
  }
  inputs: TurnInputRecord[]
  deliveries: {
    id: string; taskId: string; executionId: string; itemKey: string; required: boolean
    minCount: number; maxCount: number; ruleJson: string
  }[]
}

export interface RetryAcceptancePlan {
  expected: { taskId: string; ownerId: string; revision: number; lastSequence: number }
  task: { revision: number; result: 'pending'; updatedAt: number }
  session: { id: string; lastSequence: number }
  turn: { id: string; taskId: string; status: 'pending' }
  execution: { id: string; taskId: string; sessionId: string; turnId: string; attemptNo: number; createdAt: number }
  snapshots: {
    id: string; kind: 'spec' | 'context' | 'policy' | 'environment'; sequence: number; schemaVersion: number
    contentJson: string; digest: string; executionId: string; capturedAt: number
  }[]
  deliveries: {
    id: string; taskId: string; executionId: string; itemKey: string; required: boolean
    minCount: number; maxCount: number; ruleJson: string
  }[]
  event: NewEventRecord
  command: {
    id: string; executionId: string; kind: 'start'; dedupeKey: 'initial'; payloadJson: string; createdAt: number
  }
}

export interface SessionMessageQuery {
  afterSequence?: number
  turnId?: string
  limit?: number
}

// Raw rows returned by storage; view records and public DTOs are assembled in platform-core.
export interface SessionMessageRow {
  id: string
  sessionId: string
  taskId: string
  turnId: string
  turnNo: number
  role: string
  kind: string
  content: string
  sequence: number
  createdAt: number
}

export interface TimelineTurnRow {
  id: string
  turnNo: number
  status: string
  createdAt: number
  executionId: string | null
  attemptNo: number | null
  executionState: string | null
}

export interface TurnsRepo {
  addTurn(turn: AcceptedTurn): void
  acceptTurn(plan: TurnAcceptancePlan): void
  acceptRetry(plan: RetryAcceptancePlan): void
  list(taskId: string): TurnRecord[]
  messages(sessionId: string, after?: number, limit?: number): MessageRecord[]
  recordAssistantMessage(message: AssistantMessageRecord): boolean
  messageSequence(sessionId: string, messageId: string): number | undefined
  sessionMessages(sessionId: string, query: SessionMessageQuery): SessionMessageRow[]
  timelineTurns(taskId: string): TimelineTurnRow[]
  turnInputs(turnId: string): TurnInputRecord[]
}

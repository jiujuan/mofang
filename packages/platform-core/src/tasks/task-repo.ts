// Task domain repository interfaces and accepted-graph records used by application services.
import type { RuntimeEvidence } from '@mofang/contracts/internal'
import type { SessionFrame, TaskReceipt, TaskView } from '@mofang/contracts/public'
import type { EventRepo, StoredEventRecord } from '../events/event-repo.js'

export interface TaskRecord {
  task: {
    id: string
    ownerId: string
    workspaceId: string
    agentVersionId: string
    goal: string
    instructions: string | null
    result: string
    diagnosticId: string
    revision: number
    updatedAt: number
  }
  session: { id: string; lastSequence: number; replayFloor?: number }
  turn: {
    id: string
    turnNo: number
    status: string
  }
  execution: {
    id: string
    turnId: string
    attemptNo: number
    state: string
    revision: number
    createdAt: number
    startedAt: number | null
    runtimeEndedAt: number | null
    runtimeOutcome: string | null
    failurePhase: string | null
    errorCode: string | null
    deadlineAt: number | null
    stopRequestedAt: number | null
    stopReason: string | null
  }
  start: ExecutionCommandRecord
  eventId: string
  specJson: string
  contextJson: string
  environmentJson: string
}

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
  nameKey: string | null
  sha256: string | null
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

export interface ExecutionCommandRecord {
  id: string
  phase: string
  generation: string | null
  revision: number
  sentAt: number | null
}

export interface ExecutionReceipt {
  id: string
  commandId: string
  executionId: string
  generation: string
  sourceKey: string
  evidenceJson: string
  receivedAt: number
  accepted?: boolean
  confirmedStopped?: boolean
}

// Bounded, non-sensitive facts used by runtime.diagnostics; raw evidence JSON never leaves the repository.
export interface DiagnosticEvidenceRecord {
  command?: { phase: string; createdAt: number; sentAt: number | null; acceptedAt: number | null }
  receipts: { receivedAt: number; accepted: boolean | null }[]
}

export interface DiagnosticEventMatch {
  event: StoredEventRecord
  taskId: string
  executionId: string
  turnId: string
  attemptNo: number
}

export interface RetrySnapshotSource {
  kind: 'spec' | 'context' | 'policy' | 'environment'
  sequence: number
  schemaVersion: number
  contentJson: string
  digest: string
}

export interface RetryDeliverySource {
  itemKey: string
  required: boolean
  ruleJson: string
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
  snapshots: { id: string; kind: RetrySnapshotSource['kind']; sequence: number; schemaVersion: number;
    contentJson: string; digest: string }[]
  deliveries: { id: string; itemKey: string; required: boolean; ruleJson: string }[]
  commandId: string
  eventId: string
  revision: number
  sequence: number
}

export interface AcceptedTask {
  id: string
  requestId: string
  ownerId: string
  workspaceId: string
  agentVersionId: string
  goal: string
  instructions: string | null
  diagnosticId: string
  acceptedAt: number
  sessionId: string
  turnId: string
  messageId: string
  executionId: string
  commandId: string
  eventId: string
  snapshots: {
    id: string; kind: 'spec' | 'context' | 'policy' | 'environment'; schemaVersion?: number; contentJson: string; digest: string
  }[]
  deliveries: { id: string; itemKey: string; required: boolean; ruleJson: string }[]
  inputs?: AcceptedTurnInput[]
}

export type TaskTransition = { eventId: string; now: number } & (
  { state: 'Preparing' } |
  { state: 'Starting'; generation: string; timeoutMs: number } |
  { state: 'Queued'; snapshot?: { id: string; digest: string; contentJson: string } } |
  { state: 'Cancelled' } |
  { state: 'Running' } |
  { state: 'Interrupting'; commandId: string; reason: 'user_request' | 'timeout' | 'shutdown' } |
  { state: 'Unknown'; errorCode: string } |
  { state: 'Interrupted' | 'TimedOut' } |
  { state: 'Finalizing'; evidence: Omit<Extract<RuntimeEvidence, { outcome: 'normal' }>, 'candidate_text'> } |
  { state: 'Succeeded'; item: TaskReceipt['delivery_items'][number]; artifactId: string } |
  { state: 'Failed'; errorCode: string; phase?: 'preparation' | 'execution' | 'delivery' | 'workspace' }
)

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

export type ExecutionEvidenceKind = 'command' | 'receipt' | 'event' | 'lease' | 'review'

export interface ExecutionEvidenceMatch {
  id: string
  kind: ExecutionEvidenceKind
}

export interface ReviewRecord {
  id: string
  executionId: string
  reviewerId: string
  expectedRevision: number
  evidenceJson: string
  conclusion: string
  reason: string
  createdAt: number
}

export interface AssistantMessageRecord {
  id: string
  sessionId: string
  turnId: string
  turnNo: number
  content: string
  // Defaults to 'answer'; unfinished turns record a platform-written 'outcome_notice' in the same assistant slot.
  kind?: MessageKind
  createdAt: number
}

export interface TasksRepo extends EventRepo {
  add(task: AcceptedTask): void
  addTurn(turn: AcceptedTurn): void
  acceptTurn(turn: AcceptedTurnGraph): void
  acceptRetry(retry: AcceptedRetryGraph): void
  retrySources(executionId: string): { snapshots: RetrySnapshotSource[]; deliveries: RetryDeliverySource[] }
  recordAssistantMessage(message: AssistantMessageRecord): boolean
  // Concatenated streamed answer deltas for one execution, used when a failed turn must leave a resumable summary.
  executionAnswerContent(executionId: string): string
  addReview(review: ReviewRecord): void
  executionEvidence(executionId: string, ids: readonly string[]): ExecutionEvidenceMatch[]
  markDeliveryDelivered(input: {
    taskId: string
    executionId: string
    turnId: string
    sessionId: string
    item: TaskReceipt['delivery_items'][number]
    artifactId: string
    now: number
    eventId: string
  }): void
  turns(taskId: string): TurnRecord[]
  messages(sessionId: string, after?: number, limit?: number): MessageRecord[]
  findOwned(ownerId: string, taskId: string, turnId?: string): TaskRecord | undefined
  findOwnedByDiagnostic(ownerId: string, diagnosticId: string): TaskRecord[]
  diagnosticEvents(ownerId: string, diagnosticId: string): DiagnosticEventMatch[]
  diagnosticEvidence(executionId: string): DiagnosticEvidenceRecord
  findSession(ownerId: string, sessionId: string): TaskRecord | undefined
  occupied(): TaskRecord[]
  execution(executionId: string): TaskRecord | undefined
  eventSequence(sessionId: string, eventId: string): number | undefined
  events(task: TaskRecord, after: number, limit: number): Extract<SessionFrame, { kind: 'event' }>[]
  appendContent(row: TaskRecord, event: ContentEvent): boolean
  // Raw fixed policy snapshot content for an execution; old snapshots may omit tool_policy.
  policyContent(executionId: string): string | undefined
  interrupt(executionId: string): ExecutionCommandRecord | undefined
  markCommand(id: string, phase: string, previous: string, sent?: { generation: string; now: number }): void
  recordReceipt(receipt: ExecutionReceipt): boolean
  // query applies a prefix match on id, goal and published agent name after ownership is scoped.
  listOwned(ownerId: string, workspaceId: string, after: TaskRecord | undefined, limit: number, query?: string): TaskRecord[]
  listRecentOwned(ownerId: string, after: TaskRecord | undefined, limit: number, query?: string): TaskRecord[]
  countOwned(ownerId: string, workspaceId: string, query?: string): number
  countRecentOwned(ownerId: string, query?: string): number
  deliveries(taskId: string): TaskReceipt['delivery_items']
  nextQueued(after: TaskRecord | undefined, now: number): TaskRecord | undefined
  change(task: TaskRecord, change: TaskTransition): void
}

export type TaskListItem = Pick<TaskView, 'task_id' | 'workspace_id' | 'session_id' | 'execution_id' |
  'agent_version_id' | 'execution_state' | 'task_result' | 'goal' | 'updated_at' | 'selected_model' | 'revision' |
  'queue_wait' | 'turn_summaries'>

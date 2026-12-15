import type { RuntimeEvidence } from '@mofang/contracts/internal'
import type { SessionFrame, TaskReceipt, TaskView } from '@mofang/contracts/public'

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
  session: { id: string; lastSequence: number }
  execution: {
    id: string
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
  executionId: string
  commandId: string
  eventId: string
  snapshots: { id: string; kind: 'spec' | 'context' | 'policy' | 'environment'; contentJson: string; digest: string }[]
  deliveries: { id: string; itemKey: string; required: true; ruleJson: string }[]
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
  { state: 'Failed'; errorCode: string; phase?: 'preparation' | 'execution' | 'delivery' }
)

export interface ContentEvent {
  id: string
  type: 'assistant.thinking' | 'assistant.answer'
  payloadJson: string
  sourceKey: string
  occurredAt: number
  now: number
}

export interface TasksRepo {
  add(task: AcceptedTask): void
  findOwned(ownerId: string, taskId: string): TaskRecord | undefined
  findSession(ownerId: string, sessionId: string): TaskRecord | undefined
  occupied(): TaskRecord | undefined
  eventSequence(sessionId: string, eventId: string): number | undefined
  events(task: TaskRecord, after: number, limit: number): Extract<SessionFrame, { kind: 'event' }>[]
  appendContent(row: TaskRecord, event: ContentEvent): boolean
  interrupt(executionId: string): ExecutionCommandRecord | undefined
  markCommand(id: string, phase: string, previous: string, sent?: { generation: string; now: number }): void
  recordReceipt(receipt: ExecutionReceipt): boolean
  listOwned(ownerId: string, workspaceId: string, after: TaskRecord | undefined, limit: number): TaskRecord[]
  listRecentOwned(ownerId: string, after: TaskRecord | undefined, limit: number): TaskRecord[]
  deliveries(taskId: string): TaskReceipt['delivery_items']
  nextQueued(after: TaskRecord | undefined, now: number): TaskRecord | undefined
  change(task: TaskRecord, change: TaskTransition): void
}

export type TaskListItem = Pick<TaskView, 'task_id' | 'workspace_id' | 'session_id' | 'execution_id' |
  'agent_version_id' | 'execution_state' | 'task_result' | 'goal' | 'updated_at' | 'selected_model' | 'revision' | 'queue_wait'>

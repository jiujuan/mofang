import type { TaskReceipt, TaskView } from '@mofang/contracts/public'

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
    runtimeOutcome: string | null
    failurePhase: string | null
    errorCode: string | null
  }
  start: { id: string; phase: string; generation: string | null }
  eventId: string
  specJson: string
  contextJson: string
  environmentJson: string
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
  { state: 'Starting'; generation: string } |
  { state: 'Queued'; snapshot?: { id: string; digest: string; contentJson: string } } |
  { state: 'Cancelled' } |
  { state: 'Failed'; errorCode: string }
)

export interface TasksRepo {
  add(task: AcceptedTask): void
  findOwned(ownerId: string, taskId: string): TaskRecord | undefined
  listOwned(ownerId: string, workspaceId: string, after: TaskRecord | undefined, limit: number): TaskRecord[]
  deliveries(taskId: string): TaskReceipt['delivery_items']
  nextQueued(after: TaskRecord | undefined, now: number): TaskRecord | undefined
  change(task: TaskRecord, change: TaskTransition): void
}

export type TaskListItem = Pick<TaskView, 'task_id' | 'workspace_id' | 'session_id' | 'execution_id' |
  'agent_version_id' | 'execution_state' | 'task_result' | 'goal' | 'updated_at' | 'selected_model' | 'revision' | 'queue_wait'>

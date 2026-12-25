// Task repository contract: task projections, ownership-scoped reads and the task acceptance write.
import type { TaskFilterStatus, TaskView } from '@mofang/contracts/public'

// 'abnormal' backs the KPI exception tile and is not exposed as a recent-tasks tab.
export const taskOverviewFilterTabs = ['all', 'in_progress', 'pending', 'delivered', 'delivery_failed', 'abnormal'] as const
export type TaskOverviewFilterTab = typeof taskOverviewFilterTabs[number]

// Optional filters compose with the search text on the already ownership-scoped task set.
// updatedAfter / updatedBefore are inclusive epoch-millisecond bounds on tasks.updatedAt.
export interface TaskQueryFilter {
  status?: TaskFilterStatus
  agent_id?: string
  updatedAfter?: number
  updatedBefore?: number
  tab?: TaskOverviewFilterTab
}

export interface ExecutionCommandRecord {
  id: string
  phase: string
  generation: string | null
  revision: number
  sentAt: number | null
}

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

export interface AcceptedTurnInput {
  taskId: string
  workspaceId: string
  inputId: string
  position: number
  nameKey: string
  sha256: string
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

// Initial task aggregate rows assembled by the domain so storage only persists them.
export interface InitialTaskPlan {
  task: Pick<AcceptedTask, 'id' | 'requestId' | 'ownerId' | 'workspaceId' | 'agentVersionId' |
    'goal' | 'instructions' | 'diagnosticId' | 'acceptedAt'> & { updatedAt: number }
  session: { id: string; taskId: string; lastSequence: number; createdAt: number }
  turn: {
    id: string; taskId: string; sessionId: string; turnNo: number; requestId: string; status: 'pending'; createdAt: number
  }
  message: {
    id: string; sessionId: string; turnId: string; role: 'user'; sequence: number; createdAt: number; content: string
  }
  inputs: {
    taskId: string; workspaceId: string; inputId: string; position: number; nameKey: string; sha256: string; turnId: string
  }[]
  execution: { id: string; taskId: string; sessionId: string; turnId: string; createdAt: number }
  snapshots: {
    id: string; kind: 'spec' | 'context' | 'policy' | 'environment'; schemaVersion: number
    contentJson: string; digest: string; executionId: string; sequence: number; capturedAt: number
  }[]
  deliveries: {
    id: string; itemKey: string; required: boolean; ruleJson: string
    taskId: string; executionId: string; minCount: number; maxCount: number
  }[]
  // Inlined to keep task-repo free of relative imports: event-repo depends on TaskRecord here.
  event: {
    id: string; sessionId: string; executionId: string; turnId: string; attemptNo: number; sequence: number
    taskRevision: number; eventVersion: number; eventType: string; source: string; sourceKey: string
    payloadJson: string; occurredAt: number; receivedAt: number
  }
  command: {
    id: string; executionId: string; kind: 'start'; dedupeKey: 'initial'; payloadJson: string; createdAt: number
  }
}

export interface TasksRepo {
  add(plan: InitialTaskPlan): void
  findOwned(ownerId: string, taskId: string, turnId?: string): TaskRecord | undefined
  findOwnedByDiagnostic(ownerId: string, diagnosticId: string): TaskRecord[]
  findSession(ownerId: string, sessionId: string): TaskRecord | undefined
  occupied(states: readonly string[]): TaskRecord[]
  execution(executionId: string): TaskRecord | undefined
  // query applies a prefix match on id, goal and published agent name after ownership is scoped.
  // filter stacks status, agent and updated-at bounds; list and count share identical predicates.
  listOwned(ownerId: string, workspaceId: string, after: TaskRecord | undefined, limit: number,
    query?: string, filter?: TaskQueryFilter): TaskRecord[]
  listRecentOwned(ownerId: string, after: TaskRecord | undefined, limit: number,
    query?: string, filter?: TaskQueryFilter): TaskRecord[]
  countOwned(ownerId: string, workspaceId: string, query?: string, filter?: TaskQueryFilter): number
  countRecentOwned(ownerId: string, query?: string, filter?: TaskQueryFilter): number
  // Returns the workspace's still-queued current executions so archiving can cancel them in the same transaction.
  listQueuedOwned(ownerId: string, workspaceId: string): TaskRecord[]
  nextQueued(after: TaskRecord | undefined): TaskRecord | undefined
}

export type TaskListItem = Pick<TaskView, 'task_id' | 'workspace_id' | 'session_id' | 'execution_id' |
  'agent_version_id' | 'agent_id' | 'execution_state' | 'task_result' | 'goal' | 'updated_at' | 'selected_model' | 'revision' |
  'queue_wait' | 'turn_summaries'>

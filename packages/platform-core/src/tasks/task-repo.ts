// Task repository contract: task projections, ownership-scoped reads and the task acceptance write.
import type { TaskView } from '@mofang/contracts/public'
import type { ExecutionCommandRecord } from '../execution/execution-repo.js'
import type { AcceptedTurnInput } from './turn-repo.js'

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

export interface TasksRepo {
  add(task: AcceptedTask): void
  findOwned(ownerId: string, taskId: string, turnId?: string): TaskRecord | undefined
  findOwnedByDiagnostic(ownerId: string, diagnosticId: string): TaskRecord[]
  findSession(ownerId: string, sessionId: string): TaskRecord | undefined
  occupied(states: readonly string[]): TaskRecord[]
  execution(executionId: string): TaskRecord | undefined
  // query applies a prefix match on id, goal and published agent name after ownership is scoped.
  listOwned(ownerId: string, workspaceId: string, after: TaskRecord | undefined, limit: number, query?: string): TaskRecord[]
  listRecentOwned(ownerId: string, after: TaskRecord | undefined, limit: number, query?: string): TaskRecord[]
  countOwned(ownerId: string, workspaceId: string, query?: string): number
  countRecentOwned(ownerId: string, query?: string): number
  nextQueued(after: TaskRecord | undefined): TaskRecord | undefined
}

export type TaskListItem = Pick<TaskView, 'task_id' | 'workspace_id' | 'session_id' | 'execution_id' |
  'agent_version_id' | 'execution_state' | 'task_result' | 'goal' | 'updated_at' | 'selected_model' | 'revision' |
  'queue_wait' | 'turn_summaries'>

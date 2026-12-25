// Execution repository contract: executions, commands and receipts.
import type { TaskReceipt, ToolPolicyReasonCode } from '@mofang/contracts/public'
import type { NewEventRecord } from '../events/event-repo.js'
import type { ExecutionCommandRecord } from '../tasks/task-repo.js'
import type { CommandPhase } from './command-phase.js'

export type { ExecutionCommandRecord } from '../tasks/task-repo.js'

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

export interface ExecutionTransitionPlan {
  executionId: string
  taskId: string
  turnId: string
  sessionId: string
  attemptNo: number
  now: number
  expected: {
    executionRevision: number
    executionState: string
    taskRevision: number
    sessionLastSequence: number
  }
  execution: {
    state: string
    revision: number
    finishedAt: number | null
    runtimeOutcome: string | null
    failurePhase: string | null
    errorCode: string | null
    deadlineAt?: number
    startedAt?: number
    stopRequestedAt?: number
    stopReason?: string
    runtimeEndedAt?: number
  }
  startCommand?: {
    id: string
    expectedPhase: string
    phase: string
    revision: number
    generation: string | null
    sentAt: number | null
  }
  interruptCommand?: {
    id: string
    executionId: string
    kind: 'interrupt'
    dedupeKey: 'stop'
    revision: number
    payloadJson: string
    createdAt: number
  }
  task: { revision: number; result: TaskReceipt['task_result']; updatedAt: number }
  // Apply the max-attempt guard only when the plan declares an update to the latest attempt projection.
  turnOnlyLatestAttempt: boolean
  turnStatus: TaskReceipt['task_result']
  session: { lastSequence: number }
  releaseLease: boolean
  environmentSnapshot?: {
    id: string
    executionId: string
    kind: 'environment'
    sequence: number
    contentJson: string
    digest: string
    capturedAt: number
  }
  event: NewEventRecord
}

export interface ExecutionsRepo {
  change(plan: ExecutionTransitionPlan): void
  interrupt(executionId: string): ExecutionCommandRecord | undefined
  markCommand(id: string, phase: CommandPhase, previous: CommandPhase, sent?: { generation: string; now: number }): boolean
  recordReceipt(receipt: ExecutionReceipt): boolean
  retrySources(executionId: string): { snapshots: RetrySnapshotSource[]; deliveries: RetryDeliverySource[] }
  diagnosticEvidence(executionId: string): DiagnosticEvidenceRecord
}

export interface ToolDecisionRecord {
  executionId: string
  requestId: string
  generation: string
  commandId: string
  revision: number
  decision: 'allow' | 'deny' | 'pending_approval'
  reasonCode: ToolPolicyReasonCode
  toolName: string
  argumentsHash: string
  argumentSummary: string
  approvalId: string | null
  createdAt: number
  updatedAt: number
}

export interface ToolDecisionsRepo {
  get(executionId: string, requestId: string): ToolDecisionRecord | undefined
  /** Inserts a new decision or updates the settlement fields of an existing request. */
  save(record: ToolDecisionRecord): void
}

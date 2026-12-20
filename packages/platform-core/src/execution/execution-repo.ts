// Execution repository contract: executions, commands and receipts.
import type { ToolPolicyReasonCode } from '@mofang/contracts/public'
import type { ExecutionTransitionPlan } from './transition.js'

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

export interface ExecutionsRepo {
  change(plan: ExecutionTransitionPlan): void
  interrupt(executionId: string): ExecutionCommandRecord | undefined
  markCommand(id: string, phase: string, previous: string, sent?: { generation: string; now: number }): void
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

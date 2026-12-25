// Ports for durable one-shot approval requests, their consumption records and the audit trail.
import type { ApprovalRisk, ApprovalStatus } from '@mofang/contracts/public'
import type { LocalRole } from '../identity/identity-repo.js'

export type AuditRole = LocalRole | 'System'

export interface ApprovalRecord {
  id: string
  executionId: string
  commandId: string
  generation: string
  requestId: string
  revision: number
  toolName: string
  riskLevel: ApprovalRisk
  status: ApprovalStatus
  argumentsHash: string
  argumentSummary: string
  requesterId: string
  requestedAt: number
  expiresAt: number
  decidedAt: number | null
  decidedBy: string | null
  decisionReason: string | null
}

export interface NewApproval {
  id: string
  executionId: string
  commandId: string
  generation: string
  requestId: string
  toolName: string
  riskLevel: ApprovalRisk
  argumentsHash: string
  argumentSummary: string
  requesterId: string
  requestedAt: number
  expiresAt: number
}

export interface ApprovalDecisionWrite {
  readonly approvalId: string
  readonly expectedRevision: number
  readonly notExpiredAfter: number // SQL asserts expiresAt > notExpiredAfter
  readonly patch: {
    readonly status: Extract<ApprovalStatus, 'Approved' | 'Rejected'>
    readonly decidedAt: number
    readonly decidedBy: string
    readonly decisionReason: string | null
  }
}

export type PendingApprovalFilter =
  | { readonly scope: 'expired_before'; readonly now: number }
  | { readonly scope: 'approval'; readonly approvalId: string }
  | { readonly scope: 'execution'; readonly executionId: string }

export interface PendingApprovalTransition {
  readonly filter: PendingApprovalFilter
  readonly patch: {
    readonly status: Extract<ApprovalStatus, 'Expired' | 'Cancelled' | 'Invalidated'>
    readonly decidedAt: number | null
    readonly decisionReason: string | null
  }
}

export interface ApprovalRepo {
  create(input: NewApproval): ApprovalRecord
  get(approvalId: string): ApprovalRecord | undefined
  findByTool(executionId: string, requestId: string): ApprovalRecord | undefined
  list(): ApprovalRecord[]
  /** Compare-and-swap the decision; undefined means the revision, pending state or expiry guard failed. */
  decide(input: ApprovalDecisionWrite): ApprovalRecord | undefined
  /** Pending requests ordered oldest first, used after restarts and for shutdown/disconnect cleanup. */
  listPending(): ApprovalRecord[]
  /** Applies a planned terminal write to matching Pending rows without bumping revision. */
  transitionPending(input: PendingApprovalTransition): ApprovalRecord[]
  claim(input: {
    id: string; approvalId: string; revision: number; now: number
  }): 'claimed' | 'unavailable'
}

export interface AuditRecord {
  id: string
  actorId: string
  role: AuditRole
  operation: string
  objectType: string
  objectId: string
  outcome: string
  reasonCode: string
  createdAt: number
}

export interface AuditRepo {
  add(record: AuditRecord): void
  list(filter: { operation?: string | undefined; since?: number | undefined; until?: number | undefined }): AuditRecord[]
}

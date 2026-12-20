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

export interface ApprovalRepo {
  create(input: NewApproval): ApprovalRecord
  get(approvalId: string): ApprovalRecord | undefined
  findByTool(executionId: string, requestId: string): ApprovalRecord | undefined
  list(): ApprovalRecord[]
  /** Compare-and-swap the decision; undefined means the revision or pending state changed. */
  decide(input: {
    approvalId: string
    expectedRevision: number
    status: Extract<ApprovalStatus, 'Approved' | 'Rejected'>
    decidedAt: number
    decidedBy: string
    reason: string | null
  }): ApprovalRecord | undefined
  /** Pending requests ordered oldest first, used after restarts and for shutdown/disconnect cleanup. */
  listPending(): ApprovalRecord[]
  expire(now: number): ApprovalRecord[]
  /** Expire one named pending request even when its deadline is still in the future. */
  expireOne(approvalId: string, now: number): ApprovalRecord | undefined
  cancelForExecution(executionId: string, now: number): ApprovalRecord[]
  invalidate(approvalId: string, now: number, reason: string): ApprovalRecord | undefined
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

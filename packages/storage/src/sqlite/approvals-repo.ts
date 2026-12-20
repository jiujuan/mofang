// SQLite implementation of durable approval requests, one-shot claims and the audit trail.
import { and, asc, desc, eq, lte, sql } from 'drizzle-orm'
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3'
import type {
  ApprovalRecord, ApprovalRepo, AuditRecord, AuditRepo, NewApproval,
} from '@mofang/platform-core/dependencies'
import { approvalConsumptions, approvals, auditEntries } from './schema/governance.js'

type ApprovalRow = typeof approvals.$inferSelect
type AuditRow = typeof auditEntries.$inferSelect

function toApproval(row: ApprovalRow): ApprovalRecord {
  return {
    id: row.id, executionId: row.executionId, commandId: row.commandId, generation: row.generation,
    requestId: row.requestId, revision: row.revision, toolName: row.toolName,
    riskLevel: row.riskLevel, status: row.status, argumentsHash: row.argumentsHash,
    argumentSummary: row.argumentSummary, requesterId: row.requesterId,
    requestedAt: row.requestedAt, expiresAt: row.expiresAt, decidedAt: row.decidedAt,
    decidedBy: row.decidedBy, decisionReason: row.decisionReason,
  }
}

function toAudit(row: AuditRow): AuditRecord {
  return {
    id: row.id, actorId: row.actorId, role: row.role, operation: row.operation,
    objectType: row.objectType, objectId: row.objectId, outcome: row.outcome,
    reasonCode: row.reasonCode, createdAt: row.createdAt,
  }
}

export function createApprovalsRepo(database: () => BetterSQLite3Database): ApprovalRepo {
  return {
    create(input: NewApproval) {
      const row = database().insert(approvals).values({
        ...input, status: 'Pending', revision: 1, decidedAt: null, decidedBy: null, decisionReason: null,
      }).returning().get()
      return toApproval(row)
    },
    get(approvalId) {
      const row = database().select().from(approvals).where(eq(approvals.id, approvalId)).get()
      return row ? toApproval(row) : undefined
    },
    findByTool(executionId, requestId) {
      const row = database().select().from(approvals)
        .where(and(eq(approvals.executionId, executionId), eq(approvals.requestId, requestId))).get()
      return row ? toApproval(row) : undefined
    },
    list() {
      return database().select().from(approvals).orderBy(desc(approvals.requestedAt), desc(approvals.id))
        .all().map(toApproval)
    },
    listPending() {
      return database().select().from(approvals).where(eq(approvals.status, 'Pending'))
        .orderBy(asc(approvals.requestedAt), asc(approvals.id)).all().map(toApproval)
    },
    decide(input) {
      const row = database().update(approvals).set({
        status: input.status, revision: sql`${approvals.revision} + 1`,
        decidedAt: input.decidedAt, decidedBy: input.decidedBy, decisionReason: input.reason,
      }).where(and(
        eq(approvals.id, input.approvalId), eq(approvals.revision, input.expectedRevision),
        eq(approvals.status, 'Pending'),
      )).returning().get()
      return row ? toApproval(row) : undefined
    },
    expire(now) {
      return database().update(approvals).set({ status: 'Expired' })
        .where(and(eq(approvals.status, 'Pending'), lte(approvals.expiresAt, now)))
        .returning().all().map(toApproval)
    },
    expireOne(approvalId, now) {
      const row = database().update(approvals).set({ status: 'Expired', decidedAt: now, decisionReason: 'approval_timed_out' })
        .where(and(eq(approvals.id, approvalId), eq(approvals.status, 'Pending')))
        .returning().get()
      return row ? toApproval(row) : undefined
    },
    cancelForExecution(executionId, now) {
      return database().update(approvals).set({ status: 'Cancelled', decidedAt: now, decisionReason: 'execution_stopped' })
        .where(and(eq(approvals.executionId, executionId), eq(approvals.status, 'Pending')))
        .returning().all().map(toApproval)
    },
    invalidate(approvalId, now, reason) {
      const row = database().update(approvals).set({ status: 'Invalidated', decidedAt: now, decisionReason: reason })
        .where(and(eq(approvals.id, approvalId), eq(approvals.status, 'Pending')))
        .returning().get()
      return row ? toApproval(row) : undefined
    },
    claim(input) {
      // The unique approval_id index makes a second claim impossible even without row locking.
      const result = database().insert(approvalConsumptions).values({
        id: input.id, approvalId: input.approvalId, approvalRevision: input.revision,
        consumedAt: input.now, outcome: 'Claimed',
      }).onConflictDoNothing().returning().get()
      return result ? 'claimed' : 'unavailable'
    },
  }
}

export function createAuditRepo(database: () => BetterSQLite3Database): AuditRepo {
  return {
    add(record) {
      database().insert(auditEntries).values(record).run()
    },
    list(filter) {
      const conditions = [
        filter.operation === undefined ? undefined : eq(auditEntries.operation, filter.operation),
        filter.since === undefined ? undefined : sql`${auditEntries.createdAt} >= ${filter.since}`,
        filter.until === undefined ? undefined : sql`${auditEntries.createdAt} <= ${filter.until}`,
      ].filter((condition): condition is NonNullable<typeof condition> => condition !== undefined)
      return database().select().from(auditEntries)
        .where(conditions.length ? and(...conditions) : undefined)
        .orderBy(desc(auditEntries.createdAt), desc(auditEntries.id)).limit(200).all().map(toAudit)
    },
  }
}

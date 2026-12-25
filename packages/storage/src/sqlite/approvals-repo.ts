// SQLite implementation of durable approval requests, one-shot claims and the audit trail.
import { and, asc, desc, eq, gt, lte, sql } from 'drizzle-orm'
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
        status: input.patch.status, revision: sql`${approvals.revision} + 1`,
        decidedAt: input.patch.decidedAt, decidedBy: input.patch.decidedBy, decisionReason: input.patch.decisionReason,
      }).where(and(
        eq(approvals.id, input.approvalId), eq(approvals.revision, input.expectedRevision),
        eq(approvals.status, 'Pending'), gt(approvals.expiresAt, input.notExpiredAfter),
      )).returning().get()
      return row ? toApproval(row) : undefined
    },
    transitionPending(input) {
      const { filter } = input
      const scopeCondition = filter.scope === 'expired_before'
        ? lte(approvals.expiresAt, filter.now)
        : filter.scope === 'approval'
          ? eq(approvals.id, filter.approvalId)
          : eq(approvals.executionId, filter.executionId)
      return database().update(approvals).set(input.patch)
        .where(and(eq(approvals.status, 'Pending'), scopeCondition))
        .returning().all().map(toApproval)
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

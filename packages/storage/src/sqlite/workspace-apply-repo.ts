// SQLite persistence for durable write-back operations and their per-file evidence.
import { and, asc, eq, sql } from 'drizzle-orm'
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3'
import type {
  WorkspaceApplyOperationRecord, WorkspaceApplyRepo, WorkspaceApplyStepRecord,
} from '@mofang/platform-core/dependencies'
import { workspaceApplyOperations, workspaceApplySteps } from './schema/execution.js'

function operationRecord(row: typeof workspaceApplyOperations.$inferSelect): WorkspaceApplyOperationRecord {
  return {
    id: row.id, changesetId: row.changesetId, leaseId: row.leaseId,
    confirmedRevision: row.confirmedRevision, previewDigest: row.previewDigest, planRef: row.planRef,
    status: row.status as WorkspaceApplyOperationRecord['status'], writerId: row.writerId,
    writerReleasedAt: row.writerReleasedAt, errorCode: row.errorCode,
    createdAt: row.createdAt, updatedAt: row.updatedAt,
  }
}

function stepRecord(row: typeof workspaceApplySteps.$inferSelect): WorkspaceApplyStepRecord {
  return {
    operationId: row.operationId, stepNo: row.stepNo, path: row.path,
    action: row.action as WorkspaceApplyStepRecord['action'], expectedBefore: row.expectedBefore,
    expectedAfter: row.expectedAfter, targetPath: row.targetPath, actualDigest: row.actualDigest,
    status: row.status as WorkspaceApplyStepRecord['status'], errorCode: row.errorCode,
  }
}

export function createWorkspaceApplyRepo(database: () => BetterSQLite3Database): WorkspaceApplyRepo {
  return {
    find(id) {
      const row = database().select().from(workspaceApplyOperations)
        .where(eq(workspaceApplyOperations.id, id)).get()
      return row ? operationRecord(row) : undefined
    },
    findActive(changesetId) {
      const row = database().select().from(workspaceApplyOperations)
        .where(and(
          eq(workspaceApplyOperations.changesetId, changesetId),
          sql`${workspaceApplyOperations.status} in ('queued','applying','recovery_required')`,
        )).get()
      return row ? operationRecord(row) : undefined
    },
    listRecovery() {
      return database().select().from(workspaceApplyOperations)
        .where(eq(workspaceApplyOperations.status, 'recovery_required'))
        .orderBy(asc(workspaceApplyOperations.createdAt)).all().map(operationRecord)
    },
    add(operation, steps) {
      const db = database()
      db.insert(workspaceApplyOperations).values(operation).run()
      if (steps.length > 0) db.insert(workspaceApplySteps).values([...steps]).run()
    },
    updateOperation(id, patch) {
      const updates: Partial<typeof workspaceApplyOperations.$inferInsert> = { updatedAt: patch.updatedAt }
      if (patch.status !== undefined) updates.status = patch.status
      if (patch.writerReleasedAt !== undefined) updates.writerReleasedAt = patch.writerReleasedAt
      if (patch.errorCode !== undefined) updates.errorCode = patch.errorCode
      const row = database().update(workspaceApplyOperations).set(updates)
        .where(eq(workspaceApplyOperations.id, id)).returning().get()
      return row ? operationRecord(row) : undefined
    },
    updateStep(operationId, stepNo, patch) {
      const updates: Partial<typeof workspaceApplySteps.$inferInsert> = {}
      if (patch.status !== undefined) updates.status = patch.status
      if (patch.actualDigest !== undefined) updates.actualDigest = patch.actualDigest
      if (patch.errorCode !== undefined) updates.errorCode = patch.errorCode
      const row = database().update(workspaceApplySteps).set(updates)
        .where(and(eq(workspaceApplySteps.operationId, operationId), eq(workspaceApplySteps.stepNo, stepNo)))
        .returning().get()
      return row ? stepRecord(row) : undefined
    },
    listSteps(operationId) {
      return database().select().from(workspaceApplySteps)
        .where(eq(workspaceApplySteps.operationId, operationId))
        .orderBy(asc(workspaceApplySteps.stepNo)).all().map(stepRecord)
    },
  }
}

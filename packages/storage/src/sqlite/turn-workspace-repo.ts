// Storage repository for per-execution workspace directories and baseline references.
import { asc, eq } from 'drizzle-orm'
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3'
import type { TurnWorkspaceRecord, TurnWorkspaceRepo } from '@mofang/platform-core/dependencies'
import { turnWorkspaces } from './schema/execution.js'

function record(row: typeof turnWorkspaces.$inferSelect): TurnWorkspaceRecord {
  return {
    executionId: row.executionId, taskId: row.taskId, turnId: row.turnId, baselineRef: row.baselineRef,
    workRoot: row.workRoot, executionRoot: row.executionRoot, inputsRoot: row.inputsRoot, outputRoot: row.outputRoot,
    accessMode: row.accessMode as TurnWorkspaceRecord['accessMode'],
    status: row.status as TurnWorkspaceRecord['status'], sealedRef: row.sealedRef, sealedDigest: row.sealedDigest,
    errorCode: row.errorCode, createdAt: row.createdAt, updatedAt: row.updatedAt, settledAt: row.settledAt,
  }
}

export function createTurnWorkspaceRepo(database: () => BetterSQLite3Database): TurnWorkspaceRepo {
  return {
    find(executionId) {
      const row = database().select().from(turnWorkspaces)
        .where(eq(turnWorkspaces.executionId, executionId)).get()
      return row ? record(row) : undefined
    },
    add(entry) {
      database().insert(turnWorkspaces).values(entry).run()
    },
    update(executionId, patch) {
      const updates: Partial<typeof turnWorkspaces.$inferInsert> = {}
      if (patch.baselineRef !== undefined) updates.baselineRef = patch.baselineRef
      if (patch.workRoot !== undefined) updates.workRoot = patch.workRoot
      if (patch.executionRoot !== undefined) updates.executionRoot = patch.executionRoot
      if (patch.inputsRoot !== undefined) updates.inputsRoot = patch.inputsRoot
      if (patch.outputRoot !== undefined) updates.outputRoot = patch.outputRoot
      if (patch.accessMode !== undefined) updates.accessMode = patch.accessMode
      if (patch.status !== undefined) updates.status = patch.status
      if (patch.sealedRef !== undefined) updates.sealedRef = patch.sealedRef
      if (patch.sealedDigest !== undefined) updates.sealedDigest = patch.sealedDigest
      if (patch.errorCode !== undefined) updates.errorCode = patch.errorCode
      if (patch.updatedAt !== undefined) updates.updatedAt = patch.updatedAt
      if (patch.settledAt !== undefined) updates.settledAt = patch.settledAt
      const row = database().update(turnWorkspaces).set(updates)
        .where(eq(turnWorkspaces.executionId, executionId)).returning().get()
      return row ? record(row) : undefined
    },
    listByTask(taskId) {
      return database().select().from(turnWorkspaces).where(eq(turnWorkspaces.taskId, taskId))
        .orderBy(asc(turnWorkspaces.createdAt), asc(turnWorkspaces.executionId)).all().map(record)
    },
  }
}

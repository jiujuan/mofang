// Storage repository for per-task directory bindings frozen at acceptance.
import { eq } from 'drizzle-orm'
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3'
import type { TaskWorkspaceRecord, TaskWorkspaceRepo } from '@mofang/platform-core/dependencies'
import { taskWorkspaces } from './schema/execution.js'

function record(row: typeof taskWorkspaces.$inferSelect): TaskWorkspaceRecord {
  return {
    taskId: row.taskId, directoryVersionId: row.directoryVersionId, trustRevision: row.trustRevision,
    mode: row.mode as TaskWorkspaceRecord['mode'], workRoot: row.workRoot, baseRef: row.baseRef,
    status: row.status as TaskWorkspaceRecord['status'], errorCode: row.errorCode,
    createdAt: row.createdAt, updatedAt: row.updatedAt, cleanedAt: row.cleanedAt,
  }
}

export function createTaskWorkspaceRepo(database: () => BetterSQLite3Database): TaskWorkspaceRepo {
  return {
    find(taskId) {
      const row = database().select().from(taskWorkspaces).where(eq(taskWorkspaces.taskId, taskId)).get()
      return row ? record(row) : undefined
    },
    add(entry) {
      database().insert(taskWorkspaces).values(entry).run()
    },
    update(taskId, patch) {
      const updates: Partial<typeof taskWorkspaces.$inferInsert> = {}
      if (patch.directoryVersionId !== undefined) updates.directoryVersionId = patch.directoryVersionId
      if (patch.trustRevision !== undefined) updates.trustRevision = patch.trustRevision
      if (patch.mode !== undefined) updates.mode = patch.mode
      if (patch.workRoot !== undefined) updates.workRoot = patch.workRoot
      if (patch.baseRef !== undefined) updates.baseRef = patch.baseRef
      if (patch.status !== undefined) updates.status = patch.status
      if (patch.errorCode !== undefined) updates.errorCode = patch.errorCode
      if (patch.updatedAt !== undefined) updates.updatedAt = patch.updatedAt
      if (patch.cleanedAt !== undefined) updates.cleanedAt = patch.cleanedAt
      const row = database().update(taskWorkspaces).set(updates).where(eq(taskWorkspaces.taskId, taskId)).returning().get()
      return row ? record(row) : undefined
    },
    list() {
      return database().select().from(taskWorkspaces).all().map(record)
    },
  }
}

// Storage repository for per-execution workspace changesets.
import { and, eq, sql } from 'drizzle-orm'
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3'
import type { WorkspaceChangesRepo, WorkspaceChangesetRecord } from '@mofang/platform-core/dependencies'
import { workspaceChangesets } from './schema/execution.js'

function record(row: typeof workspaceChangesets.$inferSelect): WorkspaceChangesetRecord {
  return {
    id: row.id, executionId: row.executionId, taskId: row.taskId, turnId: row.turnId,
    status: row.status as WorkspaceChangesetRecord['status'], summaryJson: row.summaryJson,
    conflictsJson: row.conflictsJson, revision: row.revision, appliedAt: row.appliedAt,
    createdAt: row.createdAt, updatedAt: row.updatedAt,
  }
}

export function createWorkspaceChangesRepo(database: () => BetterSQLite3Database): WorkspaceChangesRepo {
  return {
    findByExecution(executionId) {
      const row = database().select().from(workspaceChangesets)
        .where(eq(workspaceChangesets.executionId, executionId)).get()
      return row ? record(row) : undefined
    },
    find(id) {
      const row = database().select().from(workspaceChangesets).where(eq(workspaceChangesets.id, id)).get()
      return row ? record(row) : undefined
    },
    add(entry) {
      database().insert(workspaceChangesets).values(entry).run()
    },
    update(id, expectedRevision, patch) {
      const updates: Partial<typeof workspaceChangesets.$inferInsert> = { updatedAt: patch.updatedAt }
      if (patch.status !== undefined) updates.status = patch.status
      if (patch.summaryJson !== undefined) updates.summaryJson = patch.summaryJson
      if (patch.conflictsJson !== undefined) updates.conflictsJson = patch.conflictsJson
      if (patch.appliedAt !== undefined) updates.appliedAt = patch.appliedAt
      const row = database().update(workspaceChangesets)
        .set({ ...updates, revision: sql`${workspaceChangesets.revision} + 1` })
        .where(and(eq(workspaceChangesets.id, id), eq(workspaceChangesets.revision, expectedRevision)))
        .returning().get()
      return row ? record(row) : undefined
    },
  }
}

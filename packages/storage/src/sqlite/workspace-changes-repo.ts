// Storage repository for per-execution workspace changesets.
import { and, asc, eq, sql } from 'drizzle-orm'
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3'
import type { WorkspaceChangesRepo, WorkspaceChangesetRecord } from '@mofang/platform-core/dependencies'
import { workspaceChangesets } from './schema/execution.js'

function record(row: typeof workspaceChangesets.$inferSelect): WorkspaceChangesetRecord {
  return {
    id: row.id, executionId: row.executionId, taskId: row.taskId, turnId: row.turnId,
    predecessorId: row.predecessorId, manifestRef: row.manifestRef, manifestDigest: row.manifestDigest,
    baselineRef: row.baselineRef, directoryVersionId: row.directoryVersionId, trustRevision: row.trustRevision,
    status: row.status as WorkspaceChangesetRecord['status'], summaryJson: row.summaryJson,
    conflictsJson: row.conflictsJson, reasonCode: row.reasonCode, revision: row.revision,
    appliedAt: row.appliedAt, createdAt: row.createdAt, updatedAt: row.updatedAt,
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
    listByTask(taskId) {
      return database().select().from(workspaceChangesets)
        .where(eq(workspaceChangesets.taskId, taskId))
        // Clocks can be frozen in tests; insertion order is the authoritative turn order.
        .orderBy(asc(workspaceChangesets.createdAt), asc(sql`rowid`)).all().map(record)
    },
    add(entry) {
      database().insert(workspaceChangesets).values(entry).run()
    },
    update(id, expectedRevision, patch) {
      const updates: Partial<typeof workspaceChangesets.$inferInsert> = { updatedAt: patch.updatedAt }
      if (patch.status !== undefined) updates.status = patch.status
      if (patch.conflictsJson !== undefined) updates.conflictsJson = patch.conflictsJson
      if (patch.reasonCode !== undefined) updates.reasonCode = patch.reasonCode
      if (patch.appliedAt !== undefined) updates.appliedAt = patch.appliedAt
      const row = database().update(workspaceChangesets)
        .set({ ...updates, revision: sql`${workspaceChangesets.revision} + 1` })
        .where(and(eq(workspaceChangesets.id, id), eq(workspaceChangesets.revision, expectedRevision)))
        .returning().get()
      return row ? record(row) : undefined
    },
  }
}

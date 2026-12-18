// Storage repository for workspaces, input references, directory bindings, grants and workspace changesets.
import { and, asc, desc, eq, gt, isNull, lt, lte, notExists, or, sql } from 'drizzle-orm'
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3'
import type {
  DirectoryGrantRecord, LocalTransaction, TaskWorkspaceRecord, WorkspaceChangesetRecord, WorkspaceDirectoryRecord,
} from '@mofang/platform-core/dependencies'
import { directoryGrants, inputRefs, workspaceDirectories, workspaces } from './schema/workspaces.js'
import { tasks } from './schema/tasks.js'
import { taskWorkspaces, turnInputs, workspaceChangesets } from './schema/execution.js'

const workspaceTasks = sql`from ${tasks} where ${tasks.workspaceId} = ${workspaces.id} and ${tasks.ownerId} = ${workspaces.ownerId}`

function directoryRecord(row: typeof workspaceDirectories.$inferSelect): WorkspaceDirectoryRecord {
  return {
    id: row.id, workspaceId: row.workspaceId, ownerId: row.ownerId, deviceId: row.deviceId,
    kind: row.kind as WorkspaceDirectoryRecord['kind'], canonicalPath: row.canonicalPath, displayName: row.displayName,
    fingerprint: row.fingerprint, trustState: row.trustState as WorkspaceDirectoryRecord['trustState'],
    isolationPolicy: row.isolationPolicy as WorkspaceDirectoryRecord['isolationPolicy'],
    revision: row.revision, createdAt: row.createdAt, updatedAt: row.updatedAt,
  }
}

function grantRecord(row: typeof directoryGrants.$inferSelect): DirectoryGrantRecord {
  return {
    tokenHash: row.tokenHash, ownerId: row.ownerId, deviceId: row.deviceId, canonicalPath: row.canonicalPath,
    displayName: row.displayName, expiresAt: row.expiresAt, consumedAt: row.consumedAt, createdAt: row.createdAt,
  }
}

function taskWorkspaceRecord(row: typeof taskWorkspaces.$inferSelect): TaskWorkspaceRecord {
  return {
    taskId: row.taskId, workspaceDirId: row.workspaceDirId, mode: row.mode as TaskWorkspaceRecord['mode'],
    workRoot: row.workRoot, baseRef: row.baseRef, status: row.status as TaskWorkspaceRecord['status'],
    errorCode: row.errorCode, createdAt: row.createdAt, updatedAt: row.updatedAt, cleanedAt: row.cleanedAt,
  }
}

function changesetRecord(row: typeof workspaceChangesets.$inferSelect): WorkspaceChangesetRecord {
  return {
    id: row.id, executionId: row.executionId, taskId: row.taskId, turnId: row.turnId,
    status: row.status as WorkspaceChangesetRecord['status'], summaryJson: row.summaryJson,
    conflictsJson: row.conflictsJson, revision: row.revision, appliedAt: row.appliedAt,
    createdAt: row.createdAt, updatedAt: row.updatedAt,
  }
}

export function createWorkspacesRepo(database: () => BetterSQLite3Database): LocalTransaction['workspaces'] {
  return {
    findDefault: ownerId => database().select({
      id: workspaces.id, ownerId: workspaces.ownerId, name: workspaces.name, createdAt: workspaces.createdAt,
    }).from(workspaces).where(and(eq(workspaces.ownerId, ownerId), eq(workspaces.isDefault, true))).get(),
    addDefault(workspace) {
      database().insert(workspaces).values({ ...workspace, isDefault: true, updatedAt: workspace.createdAt }).run()
    },
    findOwned: (ownerId, id) => database().select().from(workspaces)
      .where(and(eq(workspaces.ownerId, ownerId), eq(workspaces.id, id))).get(),
    listOwned(ownerId, after, limit) {
      const boundary = after && or(
        lt(workspaces.isDefault, after.isDefault),
        and(eq(workspaces.isDefault, after.isDefault), or(
          gt(workspaces.createdAt, after.createdAt),
          and(eq(workspaces.createdAt, after.createdAt), gt(workspaces.id, after.id)),
        )),
      )
      return database().select({
        workspace: workspaces,
        taskCount: sql<number>`(select count(*) ${workspaceTasks})`,
        deliveredCount: sql<number>`(select count(*) ${workspaceTasks} and ${tasks.result} = 'delivered')`,
      }).from(workspaces).where(and(eq(workspaces.ownerId, ownerId), boundary))
        .orderBy(desc(workspaces.isDefault), asc(workspaces.createdAt), asc(workspaces.id)).limit(limit)
        .all().map(({ workspace, ...counts }) => ({ ...workspace, ...counts }))
    },
    add(workspace) {
      return database().insert(workspaces).values({ ...workspace, updatedAt: workspace.createdAt }).returning().get()
    },
    rename(ownerId, id, expectedRevision, name, updatedAt) {
      return database().update(workspaces).set({ name, updatedAt, revision: sql`${workspaces.revision} + 1` })
        .where(and(eq(workspaces.ownerId, ownerId), eq(workspaces.id, id), eq(workspaces.revision, expectedRevision)))
        .returning().get()
    },
    findInputRef(id) {
      return database().select().from(inputRefs).where(eq(inputRefs.id, id)).get()
    },
    insertInputRef(record) {
      database().insert(inputRefs).values(record).run()
    },
    listActiveInputRefs(ownerId, workspaceId, now) {
      return database().select({ id: inputRefs.id, name: inputRefs.name }).from(inputRefs)
        .where(and(
          eq(inputRefs.ownerId, ownerId), eq(inputRefs.workspaceId, workspaceId),
          isNull(inputRefs.purgedAt), gt(inputRefs.expiresAt, now),
        ))
        .all()
    },
    listExpiredUnreferencedInputs(now, limit) {
      return database().select().from(inputRefs)
        .where(and(
          isNull(inputRefs.purgedAt), lte(inputRefs.expiresAt, now),
          notExists(database().select({ one: sql`1` }).from(turnInputs).where(eq(turnInputs.inputId, inputRefs.id))),
        ))
        .orderBy(asc(inputRefs.expiresAt), asc(inputRefs.id)).limit(limit).all()
    },
    markInputPurged(id, now) {
      database().update(inputRefs).set({ purgedAt: now })
        .where(and(eq(inputRefs.id, id), isNull(inputRefs.purgedAt))).run()
    },
    findDirectory(ownerId, workspaceId, deviceId) {
      const row = database().select().from(workspaceDirectories)
        .where(and(eq(workspaceDirectories.ownerId, ownerId), eq(workspaceDirectories.workspaceId, workspaceId),
          eq(workspaceDirectories.deviceId, deviceId))).get()
      return row ? directoryRecord(row) : undefined
    },
    findDirectoryById(ownerId, id) {
      const row = database().select().from(workspaceDirectories)
        .where(and(eq(workspaceDirectories.ownerId, ownerId), eq(workspaceDirectories.id, id))).get()
      return row ? directoryRecord(row) : undefined
    },
    listDirectoriesByPath(deviceId, canonicalPath) {
      return database().select().from(workspaceDirectories)
        .where(and(eq(workspaceDirectories.deviceId, deviceId), eq(workspaceDirectories.canonicalPath, canonicalPath)))
        .orderBy(asc(workspaceDirectories.workspaceId)).all().map(directoryRecord)
    },
    addDirectory(record) {
      const row = database().insert(workspaceDirectories).values(record).returning().get()
      return directoryRecord(row)
    },
    updateDirectory(ownerId, workspaceId, deviceId, expectedRevision, patch) {
      const updates: Partial<typeof workspaceDirectories.$inferInsert> = { updatedAt: patch.updatedAt }
      if (patch.kind !== undefined) updates.kind = patch.kind
      if (patch.canonicalPath !== undefined) updates.canonicalPath = patch.canonicalPath
      if (patch.displayName !== undefined) updates.displayName = patch.displayName
      if (patch.fingerprint !== undefined) updates.fingerprint = patch.fingerprint
      if (patch.trustState !== undefined) updates.trustState = patch.trustState
      if (patch.isolationPolicy !== undefined) updates.isolationPolicy = patch.isolationPolicy
      const row = database().update(workspaceDirectories)
        .set({ ...updates, revision: sql`${workspaceDirectories.revision} + 1` })
        .where(and(eq(workspaceDirectories.ownerId, ownerId), eq(workspaceDirectories.workspaceId, workspaceId),
          eq(workspaceDirectories.deviceId, deviceId), eq(workspaceDirectories.revision, expectedRevision)))
        .returning().get()
      return row ? directoryRecord(row) : undefined
    },
    findGrant(tokenHash) {
      const row = database().select().from(directoryGrants).where(eq(directoryGrants.tokenHash, tokenHash)).get()
      return row ? grantRecord(row) : undefined
    },
    addGrant(record) {
      database().insert(directoryGrants).values(record).run()
    },
    consumeGrant(tokenHash, now) {
      return database().update(directoryGrants).set({ consumedAt: now })
        .where(and(eq(directoryGrants.tokenHash, tokenHash), isNull(directoryGrants.consumedAt),
          gt(directoryGrants.expiresAt, now))).run().changes === 1
    },
    findTaskWorkspace(taskId) {
      const row = database().select().from(taskWorkspaces).where(eq(taskWorkspaces.taskId, taskId)).get()
      return row ? taskWorkspaceRecord(row) : undefined
    },
    addTaskWorkspace(record) {
      database().insert(taskWorkspaces).values(record).run()
    },
    updateTaskWorkspace(taskId, patch) {
      const updates: Partial<typeof taskWorkspaces.$inferInsert> = {}
      if (patch.workspaceDirId !== undefined) updates.workspaceDirId = patch.workspaceDirId
      if (patch.mode !== undefined) updates.mode = patch.mode
      if (patch.workRoot !== undefined) updates.workRoot = patch.workRoot
      if (patch.baseRef !== undefined) updates.baseRef = patch.baseRef
      if (patch.status !== undefined) updates.status = patch.status
      if (patch.errorCode !== undefined) updates.errorCode = patch.errorCode
      if (patch.updatedAt !== undefined) updates.updatedAt = patch.updatedAt
      if (patch.cleanedAt !== undefined) updates.cleanedAt = patch.cleanedAt
      const row = database().update(taskWorkspaces).set(updates).where(eq(taskWorkspaces.taskId, taskId))
        .returning().get()
      return row ? taskWorkspaceRecord(row) : undefined
    },
    findChangesetByExecution(executionId) {
      const row = database().select().from(workspaceChangesets)
        .where(eq(workspaceChangesets.executionId, executionId)).get()
      return row ? changesetRecord(row) : undefined
    },
    findChangeset(id) {
      const row = database().select().from(workspaceChangesets).where(eq(workspaceChangesets.id, id)).get()
      return row ? changesetRecord(row) : undefined
    },
    addChangeset(record) {
      database().insert(workspaceChangesets).values(record).run()
    },
    updateChangeset(id, expectedRevision, patch) {
      const updates: Partial<typeof workspaceChangesets.$inferInsert> = { updatedAt: patch.updatedAt }
      if (patch.status !== undefined) updates.status = patch.status
      if (patch.summaryJson !== undefined) updates.summaryJson = patch.summaryJson
      if (patch.conflictsJson !== undefined) updates.conflictsJson = patch.conflictsJson
      if (patch.appliedAt !== undefined) updates.appliedAt = patch.appliedAt
      const row = database().update(workspaceChangesets)
        .set({ ...updates, revision: sql`${workspaceChangesets.revision} + 1` })
        .where(and(eq(workspaceChangesets.id, id), eq(workspaceChangesets.revision, expectedRevision)))
        .returning().get()
      return row ? changesetRecord(row) : undefined
    },
  }
}

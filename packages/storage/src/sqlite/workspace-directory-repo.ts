// Storage repository for versioned workspace directory bindings, pointer rows, authorizations and grants.
import { and, asc, eq, gt, isNull, sql } from 'drizzle-orm'
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3'
import type {
  DirectoryAuthorizationRecord, DirectoryGrantRecord, DirectoryRepo, WorkspaceDirectoryPointerRecord,
  WorkspaceDirectoryVersionRecord,
} from '@mofang/platform-core/dependencies'
import { directoryGrants, workspaceDirectories, workspaceDirectoryAuthorizations, workspaceDirectoryVersions }
  from './schema/workspaces.js'

function pointerRecord(row: typeof workspaceDirectories.$inferSelect): WorkspaceDirectoryPointerRecord {
  return {
    workspaceId: row.workspaceId, ownerId: row.ownerId, deviceId: row.deviceId,
    currentDirectoryVersionId: row.currentDirectoryVersionId,
    isolationPolicy: row.isolationPolicy as WorkspaceDirectoryPointerRecord['isolationPolicy'],
    revision: row.revision, createdAt: row.createdAt, updatedAt: row.updatedAt,
  }
}

function versionRecord(row: typeof workspaceDirectoryVersions.$inferSelect): WorkspaceDirectoryVersionRecord {
  return {
    id: row.id, workspaceId: row.workspaceId, ownerId: row.ownerId, deviceId: row.deviceId,
    kind: row.kind as WorkspaceDirectoryVersionRecord['kind'], canonicalPath: row.canonicalPath,
    displayName: row.displayName, directoryIdentity: row.directoryIdentity, createdAt: row.createdAt,
  }
}

function authorizationRecord(row: typeof workspaceDirectoryAuthorizations.$inferSelect): DirectoryAuthorizationRecord {
  return {
    directoryVersionId: row.directoryVersionId,
    trustState: row.trustState as DirectoryAuthorizationRecord['trustState'],
    trustRevision: row.trustRevision,
    availability: row.availability as DirectoryAuthorizationRecord['availability'],
    updatedAt: row.updatedAt,
  }
}

function grantRecord(row: typeof directoryGrants.$inferSelect): DirectoryGrantRecord {
  return {
    tokenHash: row.tokenHash, ownerId: row.ownerId, deviceId: row.deviceId, sessionRef: row.sessionRef,
    purpose: row.purpose as DirectoryGrantRecord['purpose'], targetWorkspaceId: row.targetWorkspaceId,
    canonicalPath: row.canonicalPath, directoryIdentity: row.directoryIdentity, displayName: row.displayName,
    expiresAt: row.expiresAt, consumedAt: row.consumedAt, createdAt: row.createdAt,
  }
}

export function createWorkspaceDirectoryRepo(database: () => BetterSQLite3Database): DirectoryRepo {
  return {
    findPointer(ownerId, workspaceId, deviceId) {
      const row = database().select().from(workspaceDirectories)
        .where(and(eq(workspaceDirectories.ownerId, ownerId), eq(workspaceDirectories.workspaceId, workspaceId),
          eq(workspaceDirectories.deviceId, deviceId))).get()
      return row ? pointerRecord(row) : undefined
    },
    findPointerByWorkspace(ownerId, workspaceId) {
      return database().select().from(workspaceDirectories)
        .where(and(eq(workspaceDirectories.ownerId, ownerId), eq(workspaceDirectories.workspaceId, workspaceId)))
        .orderBy(asc(workspaceDirectories.deviceId)).all().map(pointerRecord)
    },
    listPointersByDevice(deviceId) {
      return database().select().from(workspaceDirectories)
        .where(eq(workspaceDirectories.deviceId, deviceId))
        .orderBy(asc(workspaceDirectories.workspaceId)).all().map(pointerRecord)
    },
    addPointer(record) {
      const row = database().insert(workspaceDirectories).values(record).returning().get()
      return pointerRecord(row)
    },
    updatePointer(ownerId, workspaceId, deviceId, expectedRevision, patch) {
      const updates: Partial<typeof workspaceDirectories.$inferInsert> = { updatedAt: patch.updatedAt }
      if (patch.currentDirectoryVersionId !== undefined) updates.currentDirectoryVersionId = patch.currentDirectoryVersionId
      if (patch.isolationPolicy !== undefined) updates.isolationPolicy = patch.isolationPolicy
      const row = database().update(workspaceDirectories)
        .set({ ...updates, revision: sql`${workspaceDirectories.revision} + 1` })
        .where(and(eq(workspaceDirectories.ownerId, ownerId), eq(workspaceDirectories.workspaceId, workspaceId),
          eq(workspaceDirectories.deviceId, deviceId), eq(workspaceDirectories.revision, expectedRevision)))
        .returning().get()
      return row ? pointerRecord(row) : undefined
    },
    findVersion(ownerId, versionId) {
      const row = database().select().from(workspaceDirectoryVersions)
        .where(and(eq(workspaceDirectoryVersions.ownerId, ownerId), eq(workspaceDirectoryVersions.id, versionId))).get()
      return row ? versionRecord(row) : undefined
    },
    addVersion(record) {
      const row = database().insert(workspaceDirectoryVersions).values(record).returning().get()
      return versionRecord(row)
    },
    findAuthorization(versionId) {
      const row = database().select().from(workspaceDirectoryAuthorizations)
        .where(eq(workspaceDirectoryAuthorizations.directoryVersionId, versionId)).get()
      return row ? authorizationRecord(row) : undefined
    },
    addAuthorization(record) {
      const row = database().insert(workspaceDirectoryAuthorizations).values(record).returning().get()
      return authorizationRecord(row)
    },
    updateAuthorization(versionId, expectedTrustRevision, patch) {
      const updates: Partial<typeof workspaceDirectoryAuthorizations.$inferInsert> = { updatedAt: patch.updatedAt }
      if (patch.trustState !== undefined) updates.trustState = patch.trustState
      if (patch.availability !== undefined) updates.availability = patch.availability
      if (patch.trustRevision !== undefined) updates.trustRevision = patch.trustRevision
      const row = database().update(workspaceDirectoryAuthorizations).set(updates)
        .where(and(eq(workspaceDirectoryAuthorizations.directoryVersionId, versionId),
          eq(workspaceDirectoryAuthorizations.trustRevision, expectedTrustRevision)))
        .returning().get()
      return row ? authorizationRecord(row) : undefined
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
  }
}

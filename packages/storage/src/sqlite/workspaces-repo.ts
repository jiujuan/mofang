// Storage repository for logical workspaces and their input references.
import { and, asc, desc, eq, gt, isNotNull, isNull, lt, lte, notExists, or, sql } from 'drizzle-orm'
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3'
import type { LocalTransaction } from '@mofang/platform-core/dependencies'
import { inputRefs, workspaces } from './schema/workspaces.js'
import { tasks } from './schema/tasks.js'
import { turnInputs } from './schema/execution.js'

const workspaceTasks = sql`from ${tasks} where ${tasks.workspaceId} = ${workspaces.id} and ${tasks.ownerId} = ${workspaces.ownerId}`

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
    archive(ownerId, id, expectedRevision, archivedAt) {
      return database().update(workspaces).set({
        archivedAt, updatedAt: archivedAt, revision: sql`${workspaces.revision} + 1`,
      }).where(and(
        eq(workspaces.ownerId, ownerId), eq(workspaces.id, id),
        eq(workspaces.revision, expectedRevision), isNull(workspaces.archivedAt),
      )).returning().get()
    },
    restore(ownerId, id, expectedRevision, updatedAt) {
      return database().update(workspaces).set({
        archivedAt: null, updatedAt, revision: sql`${workspaces.revision} + 1`,
      }).where(and(
        eq(workspaces.ownerId, ownerId), eq(workspaces.id, id),
        eq(workspaces.revision, expectedRevision), isNotNull(workspaces.archivedAt),
      )).returning().get()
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
  }
}

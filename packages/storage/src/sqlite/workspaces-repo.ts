import { and, asc, desc, eq, gt, lt, or, sql } from 'drizzle-orm'
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3'
import type { LocalTransaction } from '@mofang/platform-core/dependencies'
import { workspaces } from './schema/workspaces.js'
import { tasks } from './schema/tasks.js'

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
  }
}

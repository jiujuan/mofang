import { and, eq } from 'drizzle-orm'
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3'
import type { LocalTransaction } from '@mofang/platform-core/dependencies'
import { workspaces } from './schema/workspaces.js'

export function createWorkspacesRepo(database: () => BetterSQLite3Database): LocalTransaction['workspaces'] {
  return {
    findDefault: ownerId => database().select({
      id: workspaces.id, ownerId: workspaces.ownerId, name: workspaces.name, createdAt: workspaces.createdAt,
    }).from(workspaces).where(and(eq(workspaces.ownerId, ownerId), eq(workspaces.isDefault, true))).get(),
    addDefault(workspace) {
      database().insert(workspaces).values({ ...workspace, isDefault: true, updatedAt: workspace.createdAt }).run()
    },
  }
}

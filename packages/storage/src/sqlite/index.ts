import Database from 'better-sqlite3'
import { drizzle } from 'drizzle-orm/better-sqlite3'
import { migrate } from 'drizzle-orm/better-sqlite3/migrator'
import type { PlatformDependencies } from '@mofang/platform-core/dependencies'
import { platformState } from './schema/identity.js'

export function openStorage(filename: string, migrationsFolder: string) {
  const connection = new Database(filename)
  try {
    connection.pragma('foreign_keys = ON')
    if (connection.pragma('foreign_keys', { simple: true }) !== 1) {
      throw new Error('SQLite foreign key enforcement unavailable')
    }
    const db = drizzle(connection)
    migrate(db, { migrationsFolder })
    const isInitialized: PlatformDependencies['isInitialized'] = () =>
      db.select({ id: platformState.singleton }).from(platformState).get() !== undefined
    return { isInitialized, close: () => { connection.close() } }
  } catch (error) {
    connection.close()
    throw error
  }
}

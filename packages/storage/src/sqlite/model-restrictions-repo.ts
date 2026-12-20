import { lte } from 'drizzle-orm'
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3'
import type { LocalTransaction } from '@mofang/platform-core/dependencies'
import { modelRestrictions as restrictions } from './schema/catalog.js'

// Read-only legacy path: expired rows are cleared, but no runtime hook persists new restrictions.
export function createModelRestrictionsRepo(database: () => BetterSQLite3Database): LocalTransaction['modelRestrictions'] {
  return {
    active(now) {
      const db = database()
      db.delete(restrictions).where(lte(restrictions.until, now)).run()
      return db.select().from(restrictions).all()
    },
  }
}

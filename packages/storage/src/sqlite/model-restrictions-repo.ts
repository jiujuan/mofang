import { and, eq, lte, sql } from 'drizzle-orm'
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3'
import type { LocalTransaction } from '@mofang/platform-core/dependencies'
import { modelRestrictions as restrictions } from './schema/catalog.js'

export function createModelRestrictionsRepo(database: () => BetterSQLite3Database): LocalTransaction['modelRestrictions'] {
  return {
    active(now) {
      const db = database()
      db.delete(restrictions).where(lte(restrictions.until, now)).run()
      return db.select().from(restrictions).all()
    },
    save(restriction) {
      database().insert(restrictions).values(restriction).onConflictDoUpdate({
        target: [restrictions.scope, restrictions.target, restrictions.reason],
        set: {
          until: sql`CASE WHEN ${restrictions.until} IS NULL OR ${restriction.until} IS NULL THEN NULL
            ELSE max(${restrictions.until}, ${restriction.until}) END`,
        },
      }).run()
    },
    removeRoute(route) {
      database().delete(restrictions).where(and(eq(restrictions.scope, 'route'), eq(restrictions.target, route))).run()
    },
  }
}

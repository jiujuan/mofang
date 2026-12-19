// SQLite review repository: append-only human reviews and execution evidence resolution.
import { and, eq, inArray } from 'drizzle-orm'
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3'
import type { LocalTransaction } from '@mofang/platform-core/dependencies'
import { events } from './schema/events.js'
import { commands, leases, receipts, reviews } from './schema/execution.js'

export function createReviewsRepo(database: () => BetterSQLite3Database): LocalTransaction['reviews'] {
  return {
    add(review) {
      database().insert(reviews).values(review).run()
    },
    evidence(executionId, ids) {
      if (!ids.length) return []
      const db = database()
      const unique = [...new Set(ids)]
      const found = new Map<string, 'command' | 'receipt' | 'event' | 'lease' | 'review'>()
      const record = (rows: { id: string }[], kind: 'command' | 'receipt' | 'event' | 'lease' | 'review') => {
        for (const row of rows) if (!found.has(row.id)) found.set(row.id, kind)
      }
      record(db.select({ id: commands.id }).from(commands)
        .where(and(eq(commands.executionId, executionId), inArray(commands.id, unique))).all(), 'command')
      record(db.select({ id: receipts.id }).from(receipts)
        .where(and(eq(receipts.executionId, executionId), inArray(receipts.id, unique))).all(), 'receipt')
      record(db.select({ id: events.id }).from(events)
        .where(and(eq(events.executionId, executionId), inArray(events.id, unique))).all(), 'event')
      record(db.select({ id: leases.id }).from(leases)
        .where(and(eq(leases.executionId, executionId), inArray(leases.id, unique))).all(), 'lease')
      record(db.select({ id: reviews.id }).from(reviews)
        .where(and(eq(reviews.executionId, executionId), inArray(reviews.id, unique))).all(), 'review')
      return unique.filter(id => found.has(id)).map(id => ({ id, kind: found.get(id)! }))
    },
  }
}

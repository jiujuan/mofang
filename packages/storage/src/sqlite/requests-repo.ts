import { and, eq } from 'drizzle-orm'
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3'
import type { LocalTransaction } from '@mofang/platform-core/dependencies'
import { requests } from './schema/tasks.js'

export function createRequestsRepo(database: () => BetterSQLite3Database): LocalTransaction['requests'] {
  return {
    find: (actorId, operation, idempotencyKey) => database().select().from(requests).where(and(
      eq(requests.actorId, actorId), eq(requests.operation, operation), eq(requests.idempotencyKey, idempotencyKey),
    )).get(),
    add: request => { database().insert(requests).values(request).run() },
  }
}

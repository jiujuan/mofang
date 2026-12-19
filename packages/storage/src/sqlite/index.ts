import Database from 'better-sqlite3'
import { drizzle } from 'drizzle-orm/better-sqlite3'
import { migrate } from 'drizzle-orm/better-sqlite3/migrator'
import type { LocalTransaction, PlatformDependencies, RunTransaction } from '@mofang/platform-core/dependencies'
import { createIdentityRepo } from './identity-repo.js'
import { createRequestsRepo } from './requests-repo.js'
import { createWorkspacesRepo } from './workspaces-repo.js'
import { createAgentsRepo } from './agents-repo.js'
import { createToolsRepo } from './tools-repo.js'
import { createApprovalsRepo, createAuditRepo } from './approvals-repo.js'
import { createModelRestrictionsRepo } from './model-restrictions-repo.js'
import { createTasksRepo } from './tasks-repo.js'
import { createExecutionsRepo } from './executions-repo.js'
import { createTurnsRepo } from './turns-repo.js'
import { createEventsRepo } from './events-repo.js'
import { createReviewsRepo } from './reviews-repo.js'
import { createContextRepo } from './context-repo.js'
import { createDeliveriesRepo } from './deliveries-repo.js'
import { createLeasesRepo } from './leases-repo.js'
import { platformState } from './schema/identity.js'

interface LocalStorage {
  isInitialized: PlatformDependencies['isInitialized']
  identity: Pick<LocalTransaction['identity'], 'account'>
  workspaces: Pick<LocalTransaction['workspaces'], 'findDefault'>
  transaction: RunTransaction
  close(): void
}

export function openStorage(filename: string, migrationsFolder: string, hooks?: {
  onSessionChanged?: (sessionId: string) => void
}): LocalStorage {
  const connection = new Database(filename)
  try {
    connection.pragma('foreign_keys = ON')
    if (connection.pragma('foreign_keys', { simple: true }) !== 1) {
      throw new Error('SQLite foreign key enforcement unavailable')
    }
    const db = drizzle(connection)
    // Fail before running migrations against an inconsistent database.
    checkForeignKeys(connection)
    // SQLite cannot drop and rebuild referenced tables with enforcement active inside the migration transaction.
    // Re-enable immediately after the transaction and verify every stored reference again before serving reads.
    connection.pragma('foreign_keys = OFF')
    try {
      migrate(db, { migrationsFolder })
    } finally {
      connection.pragma('foreign_keys = ON')
    }
    checkForeignKeys(connection)
    const isInitialized: PlatformDependencies['isInitialized'] = () =>
      db.select({ id: platformState.singleton }).from(platformState).get() !== undefined
    const readIdentity = createIdentityRepo(() => db)
    const readWorkspaces = createWorkspacesRepo(() => db)
    const transaction: RunTransaction = work => {
      const changedSessions = new Set<string>()
      const result = connection.transaction(() => {
        let active = true
        const activeDatabase = () => {
          if (!active) throw new Error('Transaction context expired')
          return db
        }
        const markSessionEvent = (sessionId: string) => changedSessions.add(sessionId)
        try {
          const value = work({
            identity: createIdentityRepo(activeDatabase), workspaces: createWorkspacesRepo(activeDatabase),
            requests: createRequestsRepo(activeDatabase),
            agents: createAgentsRepo(activeDatabase), tools: createToolsRepo(activeDatabase),
            approvals: createApprovalsRepo(activeDatabase), audit: createAuditRepo(activeDatabase),
            modelRestrictions: createModelRestrictionsRepo(activeDatabase),
            tasks: createTasksRepo(activeDatabase, markSessionEvent),
            executions: createExecutionsRepo(activeDatabase, markSessionEvent),
            turns: createTurnsRepo(activeDatabase, markSessionEvent),
            events: createEventsRepo(activeDatabase, markSessionEvent),
            deliveries: createDeliveriesRepo(activeDatabase, markSessionEvent),
            reviews: createReviewsRepo(activeDatabase),
            context: createContextRepo(activeDatabase),
            leases: createLeasesRepo(activeDatabase),
          })
          if (isThenable(value)) {
            // A mistakenly async callback may still finish later. Its repositories have expired.
            void Promise.resolve(value).catch(() => {})
            throw new Error('SQLite transaction callback must be synchronous')
          }
          return value
        } finally {
          active = false
        }
      }).immediate()
      // Notify only after the transaction committed; a callback failure must not fail the write.
      if (hooks?.onSessionChanged) {
        for (const sessionId of changedSessions) {
          try {
            hooks.onSessionChanged(sessionId)
          } catch {
            // Push hints are best effort; clients keep a fallback poll.
          }
        }
      }
      return result
    }
    return {
      isInitialized,
      identity: { account: readIdentity.account },
      workspaces: { findDefault: readWorkspaces.findDefault },
      transaction,
      close: () => { if (connection.open) connection.close() },
    }
  } catch (error) {
    connection.close()
    throw error
  }
}

function checkForeignKeys(connection: Database.Database) {
  const violations = connection.pragma('foreign_key_check', { simple: true })
  if (violations !== undefined) throw new Error('SQLite foreign key check failed')
}

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return ((typeof value === 'object' && value !== null) || typeof value === 'function') &&
    'then' in value && typeof value.then === 'function'
}

import { and, asc, eq, isNull, sql } from 'drizzle-orm'
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3'
import type {
  DirectoryHoldRequest, LeaseRecord, LeasesRepo, LeaseRequest, SlotHoldRecord, SlotScopeKind,
} from '@mofang/platform-core/dependencies'
import { leases, slotHolds } from './schema/execution.js'

const SYSTEM_SCOPE_ID = 'local'
const APPLY_WORKER_PREFIX = 'workspace-apply:'
const DIRECTORY_EXCLUSIVE_SLOT_NO = 1
const DIRECTORY_SHARED_SLOT_MIN = 2

function leaseRecord(row: typeof leases.$inferSelect): LeaseRecord {
  return {
    id: row.id, executionId: row.executionId, workerId: row.workerId, epoch: row.epoch,
    claimedAt: row.claimedAt, heartbeatAt: row.heartbeatAt, expiresAt: row.expiresAt, releasedAt: row.releasedAt,
  }
}

function holdRecord(row: typeof slotHolds.$inferSelect): SlotHoldRecord {
  return {
    leaseId: row.leaseId, scopeKind: row.scopeKind as SlotScopeKind, scopeId: row.scopeId,
    slotNo: row.slotNo, releasedAt: row.releasedAt,
  }
}

export function createLeasesRepo(
  database: () => BetterSQLite3Database,
  markDispatchWake?: () => void,
): LeasesRepo {
  function freeSlot(db: BetterSQLite3Database, scopeKind: SlotScopeKind, scopeId: string, limit: number): number | undefined {
    if (limit < 1) return undefined
    const used = db.select({ slotNo: slotHolds.slotNo }).from(slotHolds)
      .where(and(eq(slotHolds.scopeKind, scopeKind), eq(slotHolds.scopeId, scopeId), isNull(slotHolds.releasedAt))).all()
    const occupied = new Set(used.map(row => row.slotNo))
    for (let slotNo = 1; slotNo <= limit; slotNo++) {
      if (!occupied.has(slotNo)) return slotNo
    }
    return undefined
  }

  function activeDirectorySlots(db: BetterSQLite3Database, scopeId: string): number[] {
    return db.select({ slotNo: slotHolds.slotNo }).from(slotHolds)
      .innerJoin(leases, eq(leases.id, slotHolds.leaseId))
      .where(and(eq(slotHolds.scopeKind, 'directory'), eq(slotHolds.scopeId, scopeId),
        isNull(slotHolds.releasedAt), isNull(leases.releasedAt))).all().map(row => row.slotNo)
  }

  return {
    acquire(request: LeaseRequest) {
      const db = database()
      const live = db.select().from(leases)
        .where(and(eq(leases.executionId, request.executionId), isNull(leases.releasedAt))).get()
      if (live) throw new Error('Execution already holds a lease')
      const scopes: { scopeKind: SlotScopeKind; scopeId: string; limit: number }[] = [
        { scopeKind: 'system', scopeId: SYSTEM_SCOPE_ID, limit: request.limits.system },
        { scopeKind: 'workspace', scopeId: request.workspaceId, limit: request.limits.workspace },
        { scopeKind: 'engine', scopeId: request.engine, limit: request.limits.engine },
      ]
      const slots: { scopeKind: SlotScopeKind; scopeId: string; slotNo: number }[] = []
      for (const scope of scopes) {
        const slotNo = freeSlot(db, scope.scopeKind, scope.scopeId, scope.limit)
        if (slotNo === undefined) return undefined
        slots.push({ scopeKind: scope.scopeKind, scopeId: scope.scopeId, slotNo })
      }
      if (request.directory) {
        const occupied = new Set(activeDirectorySlots(db, request.directory.scopeId))
        let slotNo: number | undefined
        if (request.directory.exclusive) {
          slotNo = occupied.size === 0 ? DIRECTORY_EXCLUSIVE_SLOT_NO : undefined
        } else if (!occupied.has(DIRECTORY_EXCLUSIVE_SLOT_NO)) {
          slotNo = DIRECTORY_SHARED_SLOT_MIN
          while (occupied.has(slotNo)) slotNo += 1
        }
        if (slotNo === undefined) return undefined
        slots.push({ scopeKind: 'directory', scopeId: request.directory.scopeId, slotNo })
      }
      const prior = db.select({ epoch: sql<number>`coalesce(max(${leases.epoch}), 0)` }).from(leases)
        .where(eq(leases.executionId, request.executionId)).get()
      const epoch = (prior?.epoch ?? 0) + 1
      db.insert(leases).values({
        id: request.id, executionId: request.executionId, workerId: request.workerId, epoch,
        claimedAt: request.now, heartbeatAt: request.now, expiresAt: request.expiresAt, releasedAt: null,
      }).run()
      for (const slot of slots) {
        const inserted = db.insert(slotHolds).values({ leaseId: request.id, ...slot, releasedAt: null })
          .onConflictDoNothing().run()
        if (inserted.changes !== 1) {
          // The partial unique index rejected a concurrent holder; undo this allocation in place.
          db.delete(slotHolds).where(eq(slotHolds.leaseId, request.id)).run()
          db.delete(leases).where(eq(leases.id, request.id)).run()
          return undefined
        }
      }
      const saved = db.select().from(leases).where(eq(leases.id, request.id)).get()
      if (!saved) throw new Error('Lease allocation lost')
      markDispatchWake?.()
      return leaseRecord(saved)
    },
    directorySlots(scopeId) {
      return activeDirectorySlots(database(), scopeId)
    },
    acquireDirectoryHold(request: DirectoryHoldRequest) {
      const db = database()
      const held = db.select({ leaseId: slotHolds.leaseId }).from(slotHolds)
        .where(and(eq(slotHolds.scopeKind, 'directory'), eq(slotHolds.scopeId, request.scopeId),
          isNull(slotHolds.releasedAt))).get()
      if (held) return undefined
      const prior = db.select({ epoch: sql<number>`coalesce(max(${leases.epoch}), 0)` }).from(leases)
        .where(eq(leases.executionId, request.executionId)).get()
      const epoch = (prior?.epoch ?? 0) + 1
      db.insert(leases).values({
        id: request.id, executionId: request.executionId, workerId: request.workerId, epoch,
        claimedAt: request.now, heartbeatAt: request.now, expiresAt: request.expiresAt, releasedAt: null,
      }).run()
      const inserted = db.insert(slotHolds).values({
        leaseId: request.id, scopeKind: 'directory', scopeId: request.scopeId, slotNo: 1, releasedAt: null,
      }).onConflictDoNothing().run()
      if (inserted.changes !== 1) {
        db.delete(leases).where(eq(leases.id, request.id)).run()
        return undefined
      }
      const saved = db.select().from(leases).where(eq(leases.id, request.id)).get()
      if (!saved) return undefined
      markDispatchWake?.()
      return leaseRecord(saved)
    },
    releaseDirectoryHold(leaseId, now) {
      const db = database()
      const released = db.update(leases).set({ releasedAt: now })
        .where(and(eq(leases.id, leaseId), isNull(leases.releasedAt)))
        .returning({ id: leases.id }).get()
      if (!released) return false
      db.update(slotHolds).set({ releasedAt: now })
        .where(and(eq(slotHolds.leaseId, released.id), isNull(slotHolds.releasedAt))).run()
      markDispatchWake?.()
      return true
    },
    find(leaseId) {
      const row = database().select().from(leases).where(eq(leases.id, leaseId)).get()
      return row ? leaseRecord(row) : undefined
    },
    current(executionId) {
      const row = database().select().from(leases)
        .where(and(eq(leases.executionId, executionId), isNull(leases.releasedAt),
          sql`${leases.workerId} not like ${APPLY_WORKER_PREFIX + '%'}`)).get()
      return row ? leaseRecord(row) : undefined
    },
    holds(leaseId) {
      return database().select().from(slotHolds).where(eq(slotHolds.leaseId, leaseId))
        .orderBy(asc(slotHolds.scopeKind), asc(slotHolds.slotNo)).all().map(holdRecord)
    },
    live() {
      return database().select().from(leases)
        .where(and(isNull(leases.releasedAt), sql`${leases.workerId} not like ${APPLY_WORKER_PREFIX + '%'}`))
        .orderBy(asc(leases.claimedAt), asc(leases.id)).all().map(leaseRecord)
    },
    renew(executionId, now, expiresAt, expectedEpoch) {
      return database().update(leases).set({ heartbeatAt: now, expiresAt })
        .where(and(
          eq(leases.executionId, executionId), isNull(leases.releasedAt),
          expectedEpoch === undefined ? undefined : eq(leases.epoch, expectedEpoch),
          sql`${leases.workerId} not like ${APPLY_WORKER_PREFIX + '%'}`,
        )).run().changes === 1
    },
    release(executionId, now, expectedEpoch) {
      const db = database()
      const released = db.update(leases).set({ releasedAt: now })
        .where(and(
          eq(leases.executionId, executionId), isNull(leases.releasedAt),
          expectedEpoch === undefined ? undefined : eq(leases.epoch, expectedEpoch),
          sql`${leases.workerId} not like ${APPLY_WORKER_PREFIX + '%'}`,
        )).returning({ id: leases.id }).get()
      if (!released) return false
      db.update(slotHolds).set({ releasedAt: now })
        .where(and(eq(slotHolds.leaseId, released.id), isNull(slotHolds.releasedAt))).run()
      markDispatchWake?.()
      return true
    },
  }
}

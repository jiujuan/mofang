import { and, eq, isNull } from 'drizzle-orm'
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3'
import type { LocalAccount, LocalTransaction } from '@mofang/platform-core/dependencies'
import { localIdentity, platformState, userRoles, users } from './schema/identity.js'

export function createIdentityRepo(database: () => BetterSQLite3Database): LocalTransaction['identity'] {
  return {
    installation: () => database().select({
      instanceId: localIdentity.instanceId, credentialRef: localIdentity.credentialRef, publicKey: localIdentity.publicKey,
    }).from(localIdentity).where(eq(localIdentity.singleton, 1)).get(),
    hasIdentity: () => {
      const db = database()
      return Boolean(db.select({ id: users.id }).from(users).limit(1).get() ||
        db.select({ id: platformState.singleton }).from(platformState).limit(1).get())
    },
    account() {
      const rows = database().select({
        instanceId: platformState.instanceId,
        actorId: users.id, credentialRef: users.credentialRef, status: users.status,
        authVersion: users.authVersion, securityEpoch: platformState.securityEpoch, role: userRoles.role,
      }).from(localIdentity)
        .innerJoin(platformState, eq(localIdentity.instanceId, platformState.instanceId))
        .innerJoin(users, and(eq(platformState.firstAdminId, users.id), eq(localIdentity.credentialRef, users.credentialRef)))
        .leftJoin(userRoles, eq(userRoles.userId, users.id)).where(eq(localIdentity.singleton, 1)).all()
      const first = rows[0]
      if (!first) return undefined
      const roles = rows.flatMap(row => row.role ? [row.role] : [])
      const account: LocalAccount = {
        instanceId: first.instanceId, actorId: first.actorId, credentialRef: first.credentialRef,
        status: first.status, authVersion: first.authVersion, securityEpoch: first.securityEpoch, roles,
      }
      return account
    },
    reserve(instanceId) {
      database().insert(localIdentity).values({ singleton: 1, instanceId }).run()
    },
    bind({ instanceId, actorId, credentialRef, publicKey, now }) {
      const db = database()
      const update = db.update(localIdentity).set({ credentialRef, publicKey }).where(and(
        eq(localIdentity.singleton, 1), eq(localIdentity.instanceId, instanceId), isNull(localIdentity.credentialRef),
      )).run()
      if (update.changes !== 1) throw new Error('Local installation cannot be bound')
      db.insert(users).values({
        id: actorId, loginName: 'local', displayName: '本机用户', credentialRef, status: 'active', createdAt: now,
      }).run()
      db.insert(userRoles).values([
        { userId: actorId, role: 'Admin', assignedBy: actorId, assignedAt: now },
        { userId: actorId, role: 'Member', assignedBy: actorId, assignedAt: now },
      ]).run()
      db.insert(platformState).values({ singleton: 1, instanceId, firstAdminId: actorId, initializedAt: now }).run()
    },
  }
}

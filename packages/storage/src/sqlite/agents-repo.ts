import { and, asc, desc, eq, gt, lt, or, sql } from 'drizzle-orm'
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3'
import { alias } from 'drizzle-orm/sqlite-core'
import type { LocalTransaction } from '@mofang/platform-core/dependencies'
import { agentBindings, agents, agentVersions, catalogEntries, catalogVersions } from './schema/catalog.js'

const profileBinding = alias(agentBindings, 'profile_binding')
const modelBinding = alias(agentBindings, 'model_binding')
const profileVersion = alias(catalogVersions, 'profile_version')
const policyVersion = alias(catalogVersions, 'policy_version')

export function createAgentsRepo(database: () => BetterSQLite3Database): LocalTransaction['agents'] {
  return {
    ensurePreset(id, ownerId, createdAt) {
      const db = database()
      db.insert(agents).values({ id, ownerId, createdAt, status: 'draft' }).onConflictDoNothing().run()
      const agent = db.select().from(agents).where(eq(agents.id, id)).get()
      if (agent?.ownerId !== ownerId) throw new Error('Pi preset owner mismatch')
      const latest = db.select({ id: agentVersions.id, digest: agentVersions.digest, versionNo: agentVersions.versionNo })
        .from(agentVersions).where(eq(agentVersions.agentId, id))
        .orderBy(desc(agentVersions.versionNo)).get()
      return { published: latest }
    },
    findAgent(agentId) {
      const row = database().select().from(agents).where(eq(agents.id, agentId)).get()
      return row ? {
        id: row.id, ownerId: row.ownerId, status: row.status,
        currentVersionId: row.currentVersionId, revision: row.revision, createdAt: row.createdAt,
      } : undefined
    },
    insertAgent({ id, ownerId, createdAt }) {
      database().insert(agents).values({ id, ownerId, createdAt, status: 'draft', revision: 1 }).run()
    },
    findCatalogVersion(versionId) {
      const row = database().select({
        id: catalogVersions.id, entryId: catalogVersions.entryId, kind: catalogVersions.kind,
        versionNo: catalogVersions.versionNo, specJson: catalogVersions.specJson, digest: catalogVersions.digest,
        createdBy: catalogVersions.createdBy, createdAt: catalogVersions.createdAt,
        label: catalogEntries.name, entryStatus: catalogEntries.status,
      }).from(catalogVersions)
        .innerJoin(catalogEntries, and(
          eq(catalogEntries.id, catalogVersions.entryId), eq(catalogEntries.kind, catalogVersions.kind),
        ))
        .where(eq(catalogVersions.id, versionId)).get()
      return row ? {
        ...row,
        kind: row.kind as 'profile' | 'model' | 'tool' | 'skill',
        entryStatus: row.entryStatus as 'enabled' | 'disabled',
      } : undefined
    },
    latestCatalogVersion(entryId) {
      return database().select().from(catalogVersions).where(eq(catalogVersions.entryId, entryId))
        .orderBy(desc(catalogVersions.versionNo)).get()
    },
    addCatalogVersion({ label, ...version }) {
      const db = database()
      db.insert(catalogEntries).values({
        id: version.entryId, kind: version.kind, name: label, createdAt: version.createdAt,
      }).onConflictDoNothing().run()
      db.insert(catalogVersions).values(version).run()
    },
    latestAgentVersion(agentId) {
      return database().select({ id: agentVersions.id, digest: agentVersions.digest, versionNo: agentVersions.versionNo })
        .from(agentVersions).where(eq(agentVersions.agentId, agentId))
        .orderBy(desc(agentVersions.versionNo)).get()
    },
    publish({ profileId, policyId, toolBindings = [], ...version }) {
      const db = database()
      db.insert(agentVersions).values(version).run()
      db.insert(agentBindings).values([
        { agentVersionId: version.id, catalogVersionId: profileId, kind: 'profile' },
        { agentVersionId: version.id, catalogVersionId: policyId, kind: 'model' },
        ...toolBindings.map(binding => ({
          agentVersionId: version.id, catalogVersionId: binding.catalogVersionId, kind: 'tool' as const,
        })),
      ]).run()
      const updated = db.update(agents).set({
        currentVersionId: version.id,
        status: 'active',
        revision: sql`${agents.revision} + 1`,
      }).where(eq(agents.id, version.agentId)).run()
      if (updated.changes !== 1) throw new Error('Agent missing for publication')
    },
    findRelease(agentId, ownerId, pinnedVersionId) {
      const version = pinnedVersionId === undefined
        ? and(eq(agents.status, 'active'), eq(agentVersions.id, agents.currentVersionId))
        : eq(agentVersions.id, pinnedVersionId)
      return database().select({
        id: agentVersions.id, agentId: agentVersions.agentId, versionNo: agentVersions.versionNo,
        name: agentVersions.name, specJson: agentVersions.specJson, deliverySpecJson: agentVersions.deliverySpecJson,
        digest: agentVersions.digest, publishedBy: agentVersions.publishedBy, publishedAt: agentVersions.publishedAt,
        profileId: profileVersion.id, profileJson: profileVersion.specJson,
        policyId: policyVersion.id, policyJson: policyVersion.specJson,
      }).from(agents)
        .innerJoin(agentVersions, and(eq(agentVersions.agentId, agents.id), version))
        .innerJoin(profileBinding, and(eq(profileBinding.agentVersionId, agentVersions.id), eq(profileBinding.kind, 'profile')))
        .innerJoin(modelBinding, and(eq(modelBinding.agentVersionId, agentVersions.id), eq(modelBinding.kind, 'model')))
        .innerJoin(profileVersion, eq(profileVersion.id, profileBinding.catalogVersionId))
        .innerJoin(policyVersion, eq(policyVersion.id, modelBinding.catalogVersionId))
        .where(and(eq(agents.id, agentId), eq(agents.ownerId, ownerId))).get()
    },
    findAgentVersion(agentId, versionId) {
      return database().select({
        id: agentVersions.id, agentId: agentVersions.agentId, versionNo: agentVersions.versionNo,
        name: agentVersions.name, digest: agentVersions.digest,
        publishedBy: agentVersions.publishedBy, publishedAt: agentVersions.publishedAt,
      }).from(agentVersions)
        .where(and(eq(agentVersions.agentId, agentId), eq(agentVersions.id, versionId))).get()
    },
    listAgentVersions(agentId, beforeVersionNo, limit) {
      const db = database()
      const rows = db.select({
        id: agentVersions.id, agentId: agentVersions.agentId, versionNo: agentVersions.versionNo,
        name: agentVersions.name, digest: agentVersions.digest,
        publishedBy: agentVersions.publishedBy, publishedAt: agentVersions.publishedAt,
      }).from(agentVersions)
        .where(beforeVersionNo === undefined
          ? eq(agentVersions.agentId, agentId)
          : and(eq(agentVersions.agentId, agentId), lt(agentVersions.versionNo, beforeVersionNo)))
        .orderBy(desc(agentVersions.versionNo)).limit(limit).all()
      return rows
    },
    listActiveAgents(ownerId, after, limit) {
      const db = database()
      const cursor = after
        ? or(gt(agents.createdAt, after.createdAt), and(eq(agents.createdAt, after.createdAt), gt(agents.id, after.id)))
        : undefined
      return db.select({
        agentId: agents.id, versionId: agentVersions.id, name: agentVersions.name,
      }).from(agents)
        .innerJoin(agentVersions, eq(agentVersions.id, agents.currentVersionId))
        .where(and(
          eq(agents.ownerId, ownerId), eq(agents.status, 'active'),
          ...(cursor ? [cursor] : []),
        ))
        .orderBy(asc(agents.createdAt), asc(agents.id)).limit(limit).all()
    },
  }
}

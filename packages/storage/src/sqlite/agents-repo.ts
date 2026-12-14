import { and, desc, eq, sql } from 'drizzle-orm'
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
      return {
        published: db.select().from(agentVersions).where(eq(agentVersions.agentId, id))
          .orderBy(desc(agentVersions.versionNo)).get(),
      }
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
    publish({ profileId, policyId, ...version }) {
      const db = database()
      db.insert(agentVersions).values(version).run()
      db.insert(agentBindings).values([
        { agentVersionId: version.id, catalogVersionId: profileId, kind: 'profile' },
        { agentVersionId: version.id, catalogVersionId: policyId, kind: 'model' },
      ]).run()
      db.update(agents).set({
        currentVersionId: version.id,
        ...(version.versionNo === 1 ? { status: 'active' as const } : { revision: sql`${agents.revision} + 1` }),
      }).where(eq(agents.id, version.agentId)).run()
    },
    findRelease(agentId, ownerId, pinnedVersionId) {
      const version = pinnedVersionId === undefined
        ? and(eq(agents.status, 'active'), eq(agentVersions.id, agents.currentVersionId))
        : eq(agentVersions.id, pinnedVersionId)
      return database().select({
        id: agentVersions.id, name: agentVersions.name, deliverySpecJson: agentVersions.deliverySpecJson,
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
  }
}

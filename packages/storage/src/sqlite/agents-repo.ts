// SQLite agent repository: agent lifecycles, immutable releases, drafts and catalog lookups.
import { and, asc, desc, eq, gt, lt, ne, or, sql } from 'drizzle-orm'
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3'
import { alias } from 'drizzle-orm/sqlite-core'
import type { AgentDraftRecord, AgentRecord, CatalogVersionRecord, LocalTransaction } from '@mofang/platform-core/dependencies'
import { agentBindings, agentDrafts, agents, agentVersions, catalogEntries, catalogVersions } from './schema/catalog.js'

const profileBinding = alias(agentBindings, 'profile_binding')
const modelBinding = alias(agentBindings, 'model_binding')
const profileVersion = alias(catalogVersions, 'profile_version')
const policyVersion = alias(catalogVersions, 'policy_version')

type DraftRow = typeof agentDrafts.$inferSelect
type AgentRow = typeof agents.$inferSelect

function toAgentRecord(row: AgentRow): AgentRecord {
  return {
    id: row.id, ownerId: row.ownerId, status: row.status,
    currentVersionId: row.currentVersionId, revision: row.revision, createdAt: row.createdAt,
    disabledAt: row.disabledAt ?? null,
  }
}

function toDraftRecord(row: DraftRow): AgentDraftRecord {
  return {
    id: row.id, agentId: row.agentId, ownerId: row.ownerId, name: row.name,
    responsibility: row.responsibility, instructions: row.instructions,
    profileVersionId: row.profileVersionId, modelPolicyVersionId: row.modelPolicyVersionId,
    deliverySpecJson: row.deliverySpecJson, revision: row.revision,
    createdAt: row.createdAt, updatedAt: row.updatedAt,
  }
}

export function createAgentsRepo(database: () => BetterSQLite3Database): LocalTransaction['agents'] {
  return {
    ensurePreset(id, ownerId, createdAt) {
      const db = database()
      db.insert(agents).values({ id, ownerId, createdAt, status: 'draft' }).onConflictDoNothing().run()
      const agent = db.select().from(agents).where(eq(agents.id, id)).get()
      if (agent?.ownerId !== ownerId) throw new Error('Preset owner mismatch')
      const latest = db.select({ id: agentVersions.id, digest: agentVersions.digest, versionNo: agentVersions.versionNo })
        .from(agentVersions).where(eq(agentVersions.agentId, id))
        .orderBy(desc(agentVersions.versionNo)).get()
      return { published: latest }
    },
    findAgent(agentId) {
      const row = database().select().from(agents).where(eq(agents.id, agentId)).get()
      return row ? toAgentRecord(row) : undefined
    },
    insertAgent({ id, ownerId, createdAt }) {
      database().insert(agents).values({ id, ownerId, createdAt, status: 'draft', revision: 1 }).run()
    },
    findDraft(draftId) {
      const row = database().select().from(agentDrafts).where(eq(agentDrafts.id, draftId)).get()
      return row ? toDraftRecord(row) : undefined
    },
    findDraftByAgent(agentId) {
      const row = database().select().from(agentDrafts).where(eq(agentDrafts.agentId, agentId)).get()
      return row ? toDraftRecord(row) : undefined
    },
    insertDraft({ id, agentId, ownerId, name, responsibility, instructions, profileVersionId, modelPolicyVersionId,
      deliverySpecJson, createdAt, updatedAt }) {
      database().insert(agentDrafts).values({
        id, agentId, ownerId, name, responsibility, instructions, profileVersionId, modelPolicyVersionId,
        deliverySpecJson, revision: 1, createdAt, updatedAt,
      }).run()
    },
    updateDraft({ id, expectedRevision, name, responsibility, instructions, profileVersionId, modelPolicyVersionId,
      deliverySpecJson, updatedAt }) {
      const result = database().update(agentDrafts).set({
        name, responsibility, instructions, profileVersionId, modelPolicyVersionId, deliverySpecJson, updatedAt,
        revision: sql`${agentDrafts.revision} + 1`,
      }).where(and(eq(agentDrafts.id, id), eq(agentDrafts.revision, expectedRevision))).run()
      return result.changes === 1
    },
    deleteDraft(id, expectedRevision) {
      const result = database().delete(agentDrafts).where(and(
        eq(agentDrafts.id, id),
        ...(expectedRevision === undefined ? [] : [eq(agentDrafts.revision, expectedRevision)]),
      )).run()
      return result.changes === 1
    },
    disableAgent({ agentId, ownerId, expectedRevision, disabledAt }) {
      const result = database().update(agents).set({
        status: 'disabled', disabledAt, revision: sql`${agents.revision} + 1`,
      }).where(and(
        eq(agents.id, agentId), eq(agents.ownerId, ownerId), eq(agents.status, 'active'),
        eq(agents.revision, expectedRevision),
      )).run()
      return result.changes === 1
    },
    enableAgent({ agentId, ownerId, expectedRevision }) {
      const result = database().update(agents).set({
        status: 'active', disabledAt: null, revision: sql`${agents.revision} + 1`,
      }).where(and(
        eq(agents.id, agentId), eq(agents.ownerId, ownerId), eq(agents.status, 'disabled'),
        eq(agents.revision, expectedRevision),
      )).run()
      return result.changes === 1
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
    listCatalogVersions(kind) {
      return database().select({
        id: catalogVersions.id, entryId: catalogVersions.entryId, kind: catalogVersions.kind,
        versionNo: catalogVersions.versionNo, specJson: catalogVersions.specJson, digest: catalogVersions.digest,
        createdBy: catalogVersions.createdBy, createdAt: catalogVersions.createdAt,
        label: catalogEntries.name, entryStatus: catalogEntries.status,
      }).from(catalogVersions)
        .innerJoin(catalogEntries, and(
          eq(catalogEntries.id, catalogVersions.entryId), eq(catalogEntries.kind, catalogVersions.kind),
        ))
        .where(eq(catalogVersions.kind, kind))
        .orderBy(asc(catalogVersions.entryId), asc(catalogVersions.versionNo))
        .all()
        .map(row => ({
          ...row,
          kind: row.kind as CatalogVersionRecord['kind'],
          entryStatus: row.entryStatus as CatalogVersionRecord['entryStatus'],
        }))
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
    publish({ profileId, policyId, toolBindings = [], responsibility = '', instructions = '', ...version }) {
      const db = database()
      db.insert(agentVersions).values({ ...version, responsibility, instructions }).run()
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
        disabledAt: null,
        revision: sql`${agents.revision} + 1`,
      }).where(eq(agents.id, version.agentId)).run()
      if (updated.changes !== 1) throw new Error('Agent missing for publication')
    },
    findRelease(agentId, ownerId, pinnedVersionId) {
      const version = pinnedVersionId === undefined
        ? eq(agentVersions.id, agents.currentVersionId)
        : eq(agentVersions.id, pinnedVersionId)
      return database().select({
        id: agentVersions.id, agentId: agentVersions.agentId, versionNo: agentVersions.versionNo,
        name: agentVersions.name, responsibility: agentVersions.responsibility,
        instructions: agentVersions.instructions, specJson: agentVersions.specJson,
        deliverySpecJson: agentVersions.deliverySpecJson,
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
      return db.select({
        id: agentVersions.id, agentId: agentVersions.agentId, versionNo: agentVersions.versionNo,
        name: agentVersions.name, digest: agentVersions.digest,
        publishedBy: agentVersions.publishedBy, publishedAt: agentVersions.publishedAt,
      }).from(agentVersions)
        .where(beforeVersionNo === undefined
          ? eq(agentVersions.agentId, agentId)
          : and(eq(agentVersions.agentId, agentId), lt(agentVersions.versionNo, beforeVersionNo)))
        .orderBy(desc(agentVersions.versionNo)).limit(limit).all()
    },
    listOwnedAgents(ownerId, after, limit, status) {
      const cursor = after
        ? or(gt(agents.createdAt, after.createdAt), and(eq(agents.createdAt, after.createdAt), gt(agents.id, after.id)))
        : undefined
      const statusFilter = status === undefined
        ? ne(agents.status, 'archived')
        : eq(agents.status, status)
      return database().select().from(agents)
        .where(and(
          eq(agents.ownerId, ownerId), statusFilter,
          ...(cursor ? [cursor] : []),
        ))
        .orderBy(asc(agents.createdAt), asc(agents.id)).limit(limit).all().map(toAgentRecord)
    },
  }
}

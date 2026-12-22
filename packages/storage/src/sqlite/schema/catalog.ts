import { sql } from 'drizzle-orm'
import type { SQLiteTableExtraConfigValue } from 'drizzle-orm/sqlite-core'
import { check, foreignKey, index, integer, primaryKey, sqliteTable, text, unique, uniqueIndex } from 'drizzle-orm/sqlite-core'
import { users } from './identity.js'

const catalogKinds = ['profile', 'model', 'tool', 'skill'] as const

export const catalogEntries = sqliteTable('catalog_entries', {
  id: text('id').primaryKey(),
  kind: text('kind', { enum: catalogKinds }).notNull(),
  name: text('name').notNull(),
  status: text('status', { enum: ['enabled', 'disabled'] }).notNull().default('enabled'),
  revision: integer('revision').notNull().default(1),
  createdAt: integer('created_at').notNull(),
}, t => [
  unique().on(t.id, t.kind),
  check('catalog_entry_kind', sql`${t.kind} in ('profile', 'model', 'tool', 'skill')`),
  check('catalog_entry_status', sql`${t.status} in ('enabled', 'disabled')`),
])

export const catalogVersions = sqliteTable('catalog_versions', {
  id: text('id').primaryKey(),
  entryId: text('entry_id').notNull(),
  kind: text('kind', { enum: catalogKinds }).notNull(),
  versionNo: integer('version_no').notNull(),
  specJson: text('spec_json').notNull(),
  digest: text('digest').notNull(),
  createdBy: text('created_by').notNull().references(() => users.id),
  createdAt: integer('created_at').notNull(),
}, t => [
  foreignKey({ columns: [t.entryId, t.kind], foreignColumns: [catalogEntries.id, catalogEntries.kind] }),
  unique().on(t.entryId, t.versionNo),
  unique().on(t.id, t.kind),
  check('catalog_version_no', sql`${t.versionNo} > 0`),
  check('catalog_version_spec', sql`json_valid(${t.specJson})`),
])

export const agents = sqliteTable('agents', {
  id: text('id').primaryKey(),
  ownerId: text('owner_id').notNull().references(() => users.id),
  status: text('status', { enum: ['draft', 'active', 'disabled', 'archived'] }).notNull(),
  currentVersionId: text('current_version_id'),
  revision: integer('revision').notNull().default(1),
  createdAt: integer('created_at').notNull(),
  disabledAt: integer('disabled_at'),
}, (t): SQLiteTableExtraConfigValue[] => [
  foreignKey({ columns: [t.currentVersionId, t.id], foreignColumns: [agentVersions.id, agentVersions.agentId] }),
  check('agent_status', sql`${t.status} in ('draft', 'active', 'disabled', 'archived')`),
  check('active_agent_version', sql`${t.status} <> 'active' or ${t.currentVersionId} is not null`),
  check('agent_disabled_at', sql`(${t.status} = 'disabled') = (${t.disabledAt} is not null)`),
])

export const agentVersions = sqliteTable('agent_versions', {
  id: text('id').primaryKey(),
  agentId: text('agent_id').notNull().references(() => agents.id),
  versionNo: integer('version_no').notNull(),
  name: text('name').notNull(),
  responsibility: text('responsibility').notNull().default(''),
  instructions: text('instructions').notNull().default(''),
  specJson: text('spec_json').notNull(),
  deliverySpecJson: text('delivery_spec_json').notNull(),
  digest: text('digest').notNull(),
  publishedBy: text('published_by').notNull().references(() => users.id),
  publishedAt: integer('published_at').notNull(),
}, t => [
  unique().on(t.agentId, t.versionNo),
  unique().on(t.id, t.agentId),
  check('agent_version_no', sql`${t.versionNo} > 0`),
  check('agent_version_spec', sql`json_valid(${t.specJson}) and json_valid(${t.deliverySpecJson})`),
])

export const agentBindings = sqliteTable('agent_bindings', {
  agentVersionId: text('agent_version_id').notNull().references(() => agentVersions.id),
  kind: text('kind', { enum: catalogKinds }).notNull(),
  catalogVersionId: text('catalog_version_id').notNull(),
}, t => [
  primaryKey({ columns: [t.agentVersionId, t.catalogVersionId] }),
  foreignKey({ columns: [t.catalogVersionId, t.kind], foreignColumns: [catalogVersions.id, catalogVersions.kind] }),
  uniqueIndex('single_binding').on(t.agentVersionId, t.kind).where(sql`${t.kind} in ('profile', 'model')`),
])

export const agentDrafts = sqliteTable('agent_drafts', {
  id: text('id').primaryKey(),
  agentId: text('agent_id').notNull().references(() => agents.id),
  ownerId: text('owner_id').notNull().references(() => users.id),
  name: text('name').notNull(),
  responsibility: text('responsibility').notNull(),
  instructions: text('instructions').notNull(),
  profileVersionId: text('profile_version_id'),
  modelPolicyVersionId: text('model_policy_version_id'),
  deliverySpecJson: text('delivery_spec_json').notNull(),
  revision: integer('revision').notNull().default(1),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
}, t => [
  uniqueIndex('agent_single_draft').on(t.agentId),
  index('agent_drafts_by_owner').on(t.ownerId),
  check('agent_draft_revision', sql`${t.revision} > 0`),
  check('agent_draft_delivery', sql`json_valid(${t.deliverySpecJson})`),
  check('agent_draft_text', sql`length(${t.name}) <= 128 and length(${t.responsibility}) <= 4096
    and length(${t.instructions}) <= 32768`),
  check('agent_draft_times', sql`${t.updatedAt} >= ${t.createdAt}`),
])

export const modelRestrictions = sqliteTable('model_restrictions', {
  scope: text('scope', { enum: ['route', 'shared_quota', 'gateway'] }).notNull(),
  target: text('target').notNull(),
  reason: text('reason', { enum: [
    'authentication_failed', 'permission_denied', 'model_unavailable', 'quota_exhausted', 'rate_limited',
  ] }).notNull(),
  until: integer('until_ms'),
}, t => [
  primaryKey({ columns: [t.scope, t.target, t.reason] }),
  check('model_restriction_scope', sql`${t.scope} in ('route', 'shared_quota', 'gateway')`),
  check('model_restriction_group', sql`${t.scope} <> 'shared_quota' or json_valid(${t.target})`),
  check('model_restriction_reason', sql`${t.reason} in
    ('authentication_failed', 'permission_denied', 'model_unavailable', 'quota_exhausted', 'rate_limited')`),
  check('model_restriction_until', sql`(${t.until} is null or ${t.until} between 1 and 8640000000000000)
    and (${t.reason} <> 'rate_limited' or ${t.until} is not null)`),
])

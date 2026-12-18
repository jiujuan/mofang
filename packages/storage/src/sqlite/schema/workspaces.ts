// Drizzle schema for workspaces, input references, per-device directory bindings and one-time grants.
import { sql } from 'drizzle-orm'
import { check, foreignKey, index, integer, sqliteTable, text, unique, uniqueIndex } from 'drizzle-orm/sqlite-core'
import { users } from './identity.js'

export const workspaces = sqliteTable('workspaces', {
  id: text('id').primaryKey(),
  ownerId: text('owner_id').notNull().references(() => users.id),
  name: text('name').notNull(),
  isDefault: integer('is_default', { mode: 'boolean' }).notNull().default(false),
  revision: integer('revision').notNull().default(1),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
}, t => [
  unique().on(t.id, t.ownerId),
  uniqueIndex('one_default_workspace').on(t.ownerId).where(sql`${t.isDefault} = 1`),
  index('workspaces_by_owner').on(t.ownerId, t.isDefault, t.createdAt, t.id),
  check('workspace_name', sql`length(trim(${t.name})) between 1 and 64`),
  check('workspace_default', sql`${t.isDefault} in (0, 1)`),
  check('workspace_revision', sql`${t.revision} > 0`),
])

export const inputRefs = sqliteTable('input_refs', {
  id: text('id').primaryKey(),
  workspaceId: text('workspace_id').notNull(),
  ownerId: text('owner_id').notNull(),
  version: integer('version').notNull().default(1),
  name: text('name').notNull(),
  objectRef: text('object_ref').notNull().unique(),
  mediaType: text('media_type').notNull(),
  sizeBytes: integer('size_bytes').notNull(),
  sha256: text('sha256').notNull(),
  createdAt: integer('created_at').notNull(),
  expiresAt: integer('expires_at').notNull(),
  purgedAt: integer('purged_at'),
}, t => [
  foreignKey({ columns: [t.workspaceId, t.ownerId], foreignColumns: [workspaces.id, workspaces.ownerId] }),
  unique().on(t.id, t.workspaceId),
  index('input_expiry').on(t.expiresAt).where(sql`${t.purgedAt} is null`),
  check('input_ref_version', sql`${t.version} > 0`),
  check('input_ref_name', sql`length(trim(${t.name})) between 1 and 255`),
  check('input_ref_media_type', sql`length(trim(${t.mediaType})) between 1 and 127`),
  check('input_ref_size', sql`${t.sizeBytes} >= 0 and ${t.sizeBytes} <= 1000000000`),
  check('input_ref_digest', sql`length(${t.sha256}) = 64 and lower(${t.sha256}) not glob '*[^0-9a-f]*'`),
  check('input_ref_expiry', sql`${t.expiresAt} > ${t.createdAt}`),
  check('input_ref_purged', sql`${t.purgedAt} is null or ${t.purgedAt} >= ${t.createdAt}`),
])

// Per-device current directory binding. Host paths live only here and never enter public DTOs.
export const workspaceDirectories = sqliteTable('workspace_directories', {
  id: text('id').primaryKey(),
  workspaceId: text('workspace_id').notNull(),
  ownerId: text('owner_id').notNull(),
  deviceId: text('device_id').notNull(),
  kind: text('kind').notNull(),
  canonicalPath: text('canonical_path').notNull(),
  displayName: text('display_name').notNull(),
  fingerprint: text('fingerprint').notNull(),
  trustState: text('trust_state').notNull(),
  isolationPolicy: text('isolation_policy').notNull().default('parallel'),
  revision: integer('revision').notNull().default(1),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
}, t => [
  foreignKey({ columns: [t.workspaceId, t.ownerId], foreignColumns: [workspaces.id, workspaces.ownerId] }),
  unique().on(t.workspaceId, t.deviceId),
  unique().on(t.id, t.workspaceId, t.ownerId),
  index('workspace_directories_by_path').on(t.deviceId, t.canonicalPath),
  check('workspace_directory_kind', sql`${t.kind} in ('default','selected')`),
  check('workspace_directory_trust', sql`${t.trustState} in ('trusted','untrusted','missing','unavailable')`),
  check('workspace_directory_policy', sql`${t.isolationPolicy} in ('parallel','serial','direct')`),
  check('workspace_directory_identity', sql`length(trim(${t.deviceId})) between 1 and 512
    and length(trim(${t.canonicalPath})) between 1 and 4096
    and length(trim(${t.displayName})) between 1 and 255
    and length(trim(${t.fingerprint})) between 1 and 1024`),
  check('workspace_directory_revision', sql`${t.revision} > 0`),
])

// Short-lived one-time directory selection grants; only the token hash is persisted.
export const directoryGrants = sqliteTable('directory_grants', {
  tokenHash: text('token_hash').primaryKey(),
  ownerId: text('owner_id').notNull().references(() => users.id),
  deviceId: text('device_id').notNull(),
  canonicalPath: text('canonical_path').notNull(),
  displayName: text('display_name').notNull(),
  expiresAt: integer('expires_at').notNull(),
  consumedAt: integer('consumed_at'),
  createdAt: integer('created_at').notNull(),
}, t => [
  index('directory_grants_by_owner').on(t.ownerId, t.deviceId),
  check('directory_grant_digest', sql`length(${t.tokenHash}) = 64 and lower(${t.tokenHash}) not glob '*[^0-9a-f]*'`),
  check('directory_grant_expiry', sql`${t.expiresAt} > ${t.createdAt}`),
  check('directory_grant_consumed', sql`${t.consumedAt} is null or ${t.consumedAt} >= ${t.createdAt}`),
  check('directory_grant_fields', sql`length(trim(${t.deviceId})) between 1 and 512
    and length(trim(${t.canonicalPath})) between 1 and 4096
    and length(trim(${t.displayName})) between 1 and 255`),
])

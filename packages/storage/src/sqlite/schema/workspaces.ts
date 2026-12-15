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

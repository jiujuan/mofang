import { sql } from 'drizzle-orm'
import { check, index, integer, sqliteTable, text, unique, uniqueIndex } from 'drizzle-orm/sqlite-core'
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

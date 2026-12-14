import { sql } from 'drizzle-orm'
import { check, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'

export const users = sqliteTable('users', {
  id: text('id').primaryKey(),
  loginName: text('login_name').notNull().unique(),
  displayName: text('display_name').notNull(),
  credentialRef: text('credential_ref').notNull(),
  status: text('status', { enum: ['active', 'disabled'] }).notNull(),
  authVersion: integer('auth_version').notNull().default(1),
  revision: integer('revision').notNull().default(1),
  createdAt: integer('created_at').notNull(),
}, t => [check('user_status', sql`${t.status} in ('active', 'disabled')`)])

export const platformState = sqliteTable('platform_state', {
  singleton: integer('singleton').primaryKey(),
  instanceId: text('instance_id').notNull().unique(),
  firstAdminId: text('first_admin_id').notNull().references(() => users.id),
  initializedAt: integer('initialized_at').notNull(),
  securityEpoch: integer('security_epoch').notNull().default(1),
}, t => [check('singleton', sql`${t.singleton} = 1`)])

import { sql } from 'drizzle-orm'
import { check, integer, primaryKey, sqliteTable, text } from 'drizzle-orm/sqlite-core'

export const users = sqliteTable('users', {
  id: text('id').primaryKey(),
  loginName: text('login_name').notNull().unique(),
  displayName: text('display_name').notNull(),
  credentialRef: text('credential_ref').notNull(),
  status: text('status', { enum: ['active', 'disabled'] }).notNull(),
  authVersion: integer('auth_version').notNull().default(1),
  activeRole: text('active_role', { enum: ['Admin', 'Builder', 'Member', 'Approver'] }).notNull().default('Member'),
  revision: integer('revision').notNull().default(1),
  createdAt: integer('created_at').notNull(),
}, t => [
  check('user_status', sql`${t.status} in ('active', 'disabled')`),
  check('user_active_role', sql`${t.activeRole} in ('Admin', 'Builder', 'Member', 'Approver')`),
])

export const platformState = sqliteTable('platform_state', {
  singleton: integer('singleton').primaryKey(),
  instanceId: text('instance_id').notNull().unique(),
  firstAdminId: text('first_admin_id').notNull().references(() => users.id),
  initializedAt: integer('initialized_at').notNull(),
  securityEpoch: integer('security_epoch').notNull().default(1),
}, t => [check('singleton', sql`${t.singleton} = 1`)])

export const userRoles = sqliteTable('user_roles', {
  userId: text('user_id').notNull().references(() => users.id),
  role: text('role', { enum: ['Admin', 'Builder', 'Member', 'Approver'] }).notNull(),
  assignedBy: text('assigned_by').notNull().references(() => users.id),
  assignedAt: integer('assigned_at').notNull(),
}, t => [
  primaryKey({ columns: [t.userId, t.role] }),
  check('user_role', sql`${t.role} in ('Admin', 'Builder', 'Member', 'Approver')`),
])

// Reserve an instance before Main saves its pending key. A replacement database gets a different ID.
export const localIdentity = sqliteTable('local_identity', {
  singleton: integer('singleton').primaryKey(),
  instanceId: text('instance_id').notNull().unique(),
  credentialRef: text('credential_ref').unique(),
  publicKey: text('public_key'),
}, t => [
  check('local_identity_singleton', sql`${t.singleton} = 1`),
  check('local_identity_key', sql`(${t.credentialRef} is null and ${t.publicKey} is null)
    or (${t.credentialRef} is not null and ${t.publicKey} is not null and length(${t.publicKey}) = 60)`),
])

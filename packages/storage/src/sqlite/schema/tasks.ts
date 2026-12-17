import { sql } from 'drizzle-orm'
import { check, foreignKey, index, integer, sqliteTable, text, unique } from 'drizzle-orm/sqlite-core'
import { agentVersions } from './catalog.js'
import { users } from './identity.js'
import { workspaces } from './workspaces.js'

export const requests = sqliteTable('requests', {
  id: text('id').primaryKey(),
  actorId: text('actor_id').notNull().references(() => users.id),
  role: text('role', { enum: ['Admin', 'Builder', 'Member', 'Approver'] }).notNull().default('Member'),
  operation: text('operation').notNull(),
  idempotencyKey: text('idempotency_key').notNull(),
  requestHash: text('request_hash').notNull(),
  resourceId: text('resource_id').notNull(),
  receiptJson: text('receipt_json').notNull(),
  acceptedAt: integer('accepted_at').notNull(),
}, t => [
  unique().on(t.actorId, t.operation, t.idempotencyKey),
  unique().on(t.id, t.actorId),
  check('request_receipt', sql`json_valid(${t.receiptJson})`),
  check('request_role', sql`${t.role} in ('Admin', 'Builder', 'Member', 'Approver')`),
])

export const tasks = sqliteTable('tasks', {
  id: text('id').primaryKey(),
  requestId: text('request_id').notNull().unique(),
  ownerId: text('owner_id').notNull(),
  workspaceId: text('workspace_id').notNull(),
  agentVersionId: text('agent_version_id').notNull().references(() => agentVersions.id),
  goal: text('goal').notNull(),
  instructions: text('instructions'),
  result: text('result').notNull().default('pending'),
  diagnosticId: text('diagnostic_id').notNull().unique(),
  revision: integer('revision').notNull().default(1),
  acceptedAt: integer('accepted_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  deliveredAt: integer('delivered_at'),
}, t => [
  foreignKey({ columns: [t.requestId, t.ownerId], foreignColumns: [requests.id, requests.actorId] }),
  foreignKey({ columns: [t.workspaceId, t.ownerId], foreignColumns: [workspaces.id, workspaces.ownerId] }),
  unique().on(t.id, t.workspaceId),
  index('tasks_recent').on(t.ownerId, t.workspaceId, t.updatedAt, t.id),
  check('task_goal', sql`length(trim(${t.goal})) between 1 and 8000`),
  check('task_result', sql`${t.result} in ('pending','awaiting_input','cancelled','interrupted','timed_out',
    'execution_failed','delivery_failed','delivered')`),
  check('task_revision', sql`${t.revision} > 0`),
])

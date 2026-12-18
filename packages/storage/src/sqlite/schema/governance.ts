import { sql } from 'drizzle-orm'
import { check, index, integer, sqliteTable, text, unique } from 'drizzle-orm/sqlite-core'
import { executions } from './execution.js'
import { users } from './identity.js'

// Approval requests are bound to one worker tool request and carry only redacted summaries.
export const approvals = sqliteTable('approvals', {
  id: text('id').primaryKey(),
  executionId: text('execution_id').notNull().references(() => executions.id),
  commandId: text('command_id').notNull(),
  generation: text('generation').notNull(),
  requestId: text('request_id').notNull(),
  revision: integer('revision').notNull().default(1),
  toolName: text('tool_name').notNull(),
  riskLevel: text('risk_level', { enum: ['low', 'high'] }).notNull(),
  status: text('status', { enum: [
    'Pending', 'Approved', 'Rejected', 'Expired', 'Cancelled', 'Superseded', 'Invalidated',
  ] }).notNull().default('Pending'),
  argumentsHash: text('arguments_hash').notNull(),
  argumentSummary: text('argument_summary').notNull(),
  requesterId: text('requester_id').notNull().references(() => users.id),
  requestedAt: integer('requested_at').notNull(),
  expiresAt: integer('expires_at').notNull(),
  decidedAt: integer('decided_at'),
  decidedBy: text('decided_by').references(() => users.id),
  decisionReason: text('decision_reason'),
}, t => [
  unique().on(t.executionId, t.requestId),
  index('approvals_pending').on(t.status, t.expiresAt),
  check('approval_revision', sql`${t.revision} > 0`),
  check('approval_risk', sql`${t.riskLevel} in ('low','high')`),
  check('approval_status', sql`${t.status} in ('Pending','Approved','Rejected','Expired','Cancelled','Superseded','Invalidated')`),
  check('approval_window', sql`${t.expiresAt} > ${t.requestedAt}`),
  check('approval_summary', sql`length(${t.argumentSummary}) between 1 and 1024`),
])

// A single row per approval enforces one-shot consumption even across host restarts.
export const approvalConsumptions = sqliteTable('approval_consumptions', {
  id: text('id').primaryKey(),
  approvalId: text('approval_id').notNull().unique().references(() => approvals.id),
  approvalRevision: integer('approval_revision').notNull(),
  consumedAt: integer('consumed_at').notNull(),
  outcome: text('outcome', { enum: ['Claimed', 'Invalidated'] }).notNull(),
}, t => [
  check('consumption_revision', sql`${t.approvalRevision} > 0`),
  check('consumption_outcome', sql`${t.outcome} in ('Claimed','Invalidated')`),
])

// Audit rows never contain task bodies, raw tool arguments, credentials or host paths.
export const auditEntries = sqliteTable('audit_entries', {
  id: text('id').primaryKey(),
  actorId: text('actor_id').notNull().references(() => users.id),
  role: text('role', { enum: ['Admin', 'Builder', 'Member', 'Approver'] }).notNull(),
  operation: text('operation').notNull(),
  objectType: text('object_type').notNull(),
  objectId: text('object_id').notNull(),
  outcome: text('outcome').notNull(),
  reasonCode: text('reason_code').notNull(),
  createdAt: integer('created_at').notNull(),
}, t => [
  index('audit_recent').on(t.createdAt, t.id),
  index('audit_operation').on(t.operation, t.createdAt),
  check('audit_role', sql`${t.role} in ('Admin','Builder','Member','Approver')`),
])

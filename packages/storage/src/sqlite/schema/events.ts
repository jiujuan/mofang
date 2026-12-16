import { sql } from 'drizzle-orm'
import { check, foreignKey, integer, sqliteTable, text, unique } from 'drizzle-orm/sqlite-core'
import { executions, turns } from './execution.js'

export const events = sqliteTable('events', {
  id: text('id').primaryKey(),
  sessionId: text('session_id').notNull(),
  executionId: text('execution_id').notNull(),
  turnId: text('turn_id').notNull(),
  attemptNo: integer('attempt_no').notNull().default(1),
  sequence: integer('sequence').notNull(),
  taskRevision: integer('task_revision').notNull(),
  eventVersion: integer('event_version').notNull().default(1),
  eventType: text('event_type').notNull(),
  source: text('source').notNull(),
  sourceKey: text('source_key').notNull(),
  payloadJson: text('payload_json').notNull(),
  occurredAt: integer('occurred_at').notNull(),
  receivedAt: integer('received_at').notNull(),
}, t => [
  foreignKey({ columns: [t.executionId, t.sessionId], foreignColumns: [executions.id, executions.sessionId] }),
  foreignKey({ columns: [t.turnId, t.sessionId], foreignColumns: [turns.id, turns.sessionId] }),
  unique().on(t.sessionId, t.sequence),
  unique().on(t.sessionId, t.source, t.sourceKey),
  unique().on(t.id, t.executionId),
  check('event_source', sql`${t.source} in ('platform','adapter','collector')`),
  check('event_payload', sql`${t.sequence} > 0 and ${t.taskRevision} > 0 and ${t.eventVersion} > 0
    and json_valid(${t.payloadJson})`),
])

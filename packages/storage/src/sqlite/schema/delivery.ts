import { sql } from 'drizzle-orm'
import type { SQLiteTableExtraConfigValue } from 'drizzle-orm/sqlite-core'
import { check, foreignKey, index, integer, sqliteTable, text, unique, uniqueIndex } from 'drizzle-orm/sqlite-core'
import { events } from './events.js'
import { executions } from './execution.js'
import { tasks } from './tasks.js'

export const deliveryItems = sqliteTable('delivery_items', {
  id: text('id').primaryKey(),
  taskId: text('task_id').notNull().references(() => tasks.id),
  executionId: text('execution_id').notNull().references(() => executions.id),
  itemKey: text('item_key').notNull(),
  required: integer('required', { mode: 'boolean' }).notNull(),
  minCount: integer('min_count').notNull(),
  maxCount: integer('max_count').notNull(),
  ruleJson: text('rule_json').notNull(),
  status: text('status').notNull().default('pending'),
  reasonCode: text('reason_code'),
  revision: integer('revision').notNull().default(1),
}, t => [
  unique().on(t.executionId, t.itemKey),
  unique().on(t.id, t.taskId),
  unique().on(t.id, t.executionId),
  index('delivery_items_by_execution').on(t.executionId, t.itemKey),
  check('delivery_item_status', sql`${t.status} in ('pending','checking','missing','invalid','transferring',
    'transfer_failed','verified')`),
  check('delivery_item_rule', sql`${t.required} in (0,1) and ${t.minCount} >= ${t.required}
    and ${t.maxCount} >= max(1,${t.minCount}) and ${t.revision} > 0 and json_valid(${t.ruleJson})`),
])

export const deliveryAttempts = sqliteTable('delivery_attempts', {
  id: text('id').primaryKey(),
  taskId: text('task_id').notNull(),
  itemId: text('item_id').notNull(),
  executionId: text('execution_id').notNull(),
  sourceEventId: text('source_event_id').notNull(),
  sourceFileId: text('source_file_id').notNull(),
  sourceRef: text('source_ref').notNull(),
  sha256: text('sha256').notNull(),
  attemptNo: integer('attempt_no').notNull(),
  retryOf: text('retry_of'),
  triggerKind: text('trigger_kind').notNull(),
  status: text('status').notNull(),
  errorCode: text('error_code'),
  protectedUntil: integer('protected_until'),
  sourcePurgedAt: integer('source_purged_at'),
  createdAt: integer('created_at').notNull(),
  finishedAt: integer('finished_at'),
}, (t): SQLiteTableExtraConfigValue[] => [
  foreignKey({ columns: [t.itemId, t.taskId], foreignColumns: [deliveryItems.id, deliveryItems.taskId] }),
  foreignKey({ columns: [t.executionId, t.taskId], foreignColumns: [executions.id, executions.taskId] }),
  foreignKey({ columns: [t.sourceEventId, t.executionId], foreignColumns: [events.id, events.executionId] }),
  foreignKey({
    columns: [t.retryOf, t.executionId, t.itemId, t.sourceFileId, t.sha256, t.sourceEventId],
    foreignColumns: [t.id, t.executionId, t.itemId, t.sourceFileId, t.sha256, t.sourceEventId],
  }),
  unique().on(t.id, t.executionId, t.itemId, t.sourceFileId, t.sha256, t.sourceEventId),
  unique().on(t.executionId, t.sourceFileId, t.attemptNo),
  uniqueIndex('one_upload').on(t.executionId, t.sourceFileId).where(sql`${t.status} in ('queued','uploading')`),
  index('delivery_history').on(t.itemId, t.createdAt),
  check('delivery_attempt_status', sql`${t.status} in ('queued','uploading','failed','verified')`),
  check('delivery_attempt_digest', sql`length(${t.sha256}) = 64 and lower(${t.sha256}) not glob '*[^0-9a-f]*'`),
  check('delivery_attempt_retry', sql`(${t.triggerKind} = 'initial' and ${t.retryOf} is null and ${t.attemptNo} = 1)
    or (${t.triggerKind} in ('automatic','manual') and ${t.retryOf} is not null and ${t.retryOf} <> ${t.id}
      and ${t.attemptNo} > 1)`),
])

export const artifacts = sqliteTable('artifacts', {
  id: text('id').primaryKey(),
  attemptId: text('attempt_id').notNull().unique(),
  executionId: text('execution_id').notNull(),
  itemId: text('item_id').notNull(),
  sourceFileId: text('source_file_id').notNull(),
  sourceEventId: text('source_event_id').notNull(),
  sha256: text('sha256').notNull(),
  name: text('name').notNull(),
  mediaType: text('media_type').notNull(),
  sizeBytes: integer('size_bytes').notNull(),
  objectRef: text('object_ref').notNull().unique(),
  validationJson: text('validation_json').notNull(),
  availability: text('availability').notNull(),
  registeredAt: integer('registered_at').notNull(),
  expiresAt: integer('expires_at'),
  purgedAt: integer('purged_at'),
}, t => [
  foreignKey({
    columns: [t.attemptId, t.executionId, t.itemId, t.sourceFileId, t.sha256, t.sourceEventId],
    foreignColumns: [deliveryAttempts.id, deliveryAttempts.executionId, deliveryAttempts.itemId,
      deliveryAttempts.sourceFileId, deliveryAttempts.sha256, deliveryAttempts.sourceEventId],
  }),
  unique().on(t.executionId, t.sourceFileId),
  index('artifacts_by_item').on(t.itemId, t.availability),
  check('artifact_validation', sql`${t.sizeBytes} >= 0 and json_valid(${t.validationJson})`),
  check('artifact_availability', sql`${t.availability} in ('available','expired','unavailable','quarantined')`),
])

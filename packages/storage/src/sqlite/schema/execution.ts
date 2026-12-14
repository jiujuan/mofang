import { sql } from 'drizzle-orm'
import { check, foreignKey, index, integer, sqliteTable, text, unique, uniqueIndex } from 'drizzle-orm/sqlite-core'
import { tasks } from './tasks.js'

export const sessions = sqliteTable('sessions', {
  id: text('id').primaryKey(),
  taskId: text('task_id').notNull().unique().references(() => tasks.id),
  lastSequence: integer('last_sequence').notNull().default(0),
  replayFloor: integer('replay_floor').notNull().default(1),
  createdAt: integer('created_at').notNull(),
}, t => [
  unique().on(t.id, t.taskId),
  check('session_sequence', sql`${t.lastSequence} >= 0 and ${t.replayFloor} between 1 and (${t.lastSequence} + 1)`),
])

export const executions = sqliteTable('executions', {
  id: text('id').primaryKey(),
  taskId: text('task_id').notNull().unique().references(() => tasks.id),
  sessionId: text('session_id').notNull(),
  attemptNo: integer('attempt_no').notNull().default(1),
  state: text('state').notNull().default('Queued'),
  runtimeOutcome: text('runtime_outcome'),
  failurePhase: text('failure_phase'),
  errorCode: text('error_code'),
  stopReason: text('stop_reason'),
  stopRequestedAt: integer('stop_requested_at'),
  revision: integer('revision').notNull().default(1),
  createdAt: integer('created_at').notNull(),
  deadlineAt: integer('deadline_at'),
  startedAt: integer('started_at'),
  runtimeEndedAt: integer('runtime_ended_at'),
  finishedAt: integer('finished_at'),
}, t => [
  foreignKey({ columns: [t.sessionId, t.taskId], foreignColumns: [sessions.id, sessions.taskId] }),
  unique().on(t.id, t.sessionId),
  unique().on(t.id, t.taskId),
  index('execution_queue').on(t.state, t.createdAt, t.id),
  uniqueIndex('one_occupied_execution_slot').on(sql`(1)`).where(sql`${t.state} in (
    'Preparing','Starting','Running','WaitingApproval','Interrupting','Recovering','Unknown','NeedsAttention','Finalizing')`),
  check('execution_attempt', sql`${t.attemptNo} = 1 and ${t.revision} > 0`),
  check('execution_state', sql`${t.state} in ('Queued','Preparing','Starting','Running','WaitingApproval',
    'Interrupting','Recovering','Unknown','NeedsAttention','Finalizing','Cancelled','Interrupted',
    'TimedOut','Failed','Succeeded')`),
  check('runtime_outcome', sql`${t.runtimeOutcome} in ('normal','failed','interrupted','unknown')`),
  check('failure_phase', sql`${t.failurePhase} in ('preparation','execution','delivery')`),
  check('failed_execution_phase', sql`${t.state} <> 'Failed' or ${t.failurePhase} is not null`),
  check('cancelled_before_start', sql`${t.state} <> 'Cancelled' or ${t.startedAt} is null`),
])

export const snapshots = sqliteTable('snapshots', {
  id: text('id').primaryKey(),
  executionId: text('execution_id').notNull().references(() => executions.id),
  kind: text('kind').notNull(),
  sequence: integer('sequence').notNull(),
  schemaVersion: integer('schema_version').notNull().default(1),
  contentJson: text('content_json').notNull(),
  digest: text('digest').notNull(),
  capturedAt: integer('captured_at').notNull(),
}, t => [
  unique().on(t.executionId, t.kind, t.sequence),
  uniqueIndex('one_fixed_snapshot').on(t.executionId, t.kind).where(sql`${t.kind} in ('spec','context')`),
  check('snapshot_kind', sql`${t.kind} in ('spec','context','policy','environment')`),
  check('snapshot_content', sql`${t.sequence} > 0 and ${t.schemaVersion} > 0 and json_valid(${t.contentJson})`),
])

export const commands = sqliteTable('commands', {
  id: text('id').primaryKey(),
  executionId: text('execution_id').notNull().references(() => executions.id),
  kind: text('kind').notNull(),
  dedupeKey: text('dedupe_key').notNull(),
  phase: text('phase').notNull().default('pending'),
  generation: text('generation'),
  payloadJson: text('payload_json').notNull(),
  revision: integer('revision').notNull().default(1),
  createdAt: integer('created_at').notNull(),
  sentAt: integer('sent_at'),
  acceptedAt: integer('accepted_at'),
}, t => [
  unique().on(t.executionId, t.kind, t.dedupeKey),
  unique().on(t.id, t.executionId),
  uniqueIndex('once_per_execution').on(t.executionId, t.kind).where(sql`${t.kind} in ('start','interrupt')`),
  index('pending_commands').on(t.phase, t.createdAt, t.id),
  check('command_kind', sql`${t.kind} in ('start','interrupt','inspect','close')`),
  check('command_phase', sql`${t.phase} in ('pending','claimed','sending','accepted','uncertain','voided','rejected','settled')`),
  check('command_payload', sql`${t.revision} > 0 and json_valid(${t.payloadJson})`),
])

export const receipts = sqliteTable('receipts', {
  id: text('id').primaryKey(),
  commandId: text('command_id').notNull(),
  executionId: text('execution_id').notNull(),
  generation: text('generation').notNull(),
  sourceKey: text('source_key').notNull(),
  accepted: integer('accepted', { mode: 'boolean' }),
  confirmedStopped: integer('confirmed_stopped', { mode: 'boolean' }),
  nativeIdentity: text('native_identity'),
  evidenceJson: text('evidence_json').notNull(),
  receivedAt: integer('received_at').notNull(),
}, t => [
  foreignKey({ columns: [t.commandId, t.executionId], foreignColumns: [commands.id, commands.executionId] }),
  unique().on(t.generation, t.executionId, t.sourceKey),
  check('receipt_flags', sql`${t.accepted} in (0,1) and ${t.confirmedStopped} in (0,1)`),
  check('receipt_evidence', sql`json_valid(${t.evidenceJson})`),
])

// Drizzle schema for sessions, turns, executions, commands, receipts, leases and human reviews.
import { sql } from 'drizzle-orm'
import {
  check, foreignKey, index, integer, primaryKey, sqliteTable, text, unique, uniqueIndex,
} from 'drizzle-orm/sqlite-core'
import { requests, tasks } from './tasks.js'
import { users } from './identity.js'
import { inputRefs, workspaceDirectoryVersions } from './workspaces.js'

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

const turnStatusValues = `('pending','awaiting_input','cancelled','interrupted','timed_out',
  'execution_failed','delivery_failed','delivered')`

export const turns = sqliteTable('turns', {
  id: text('id').primaryKey(),
  taskId: text('task_id').notNull(),
  sessionId: text('session_id').notNull(),
  turnNo: integer('turn_no').notNull(),
  requestId: text('request_id').notNull().unique().references(() => requests.id),
  status: text('status').notNull().default('pending'),
  createdAt: integer('created_at').notNull(),
}, t => [
  foreignKey({ columns: [t.sessionId, t.taskId], foreignColumns: [sessions.id, sessions.taskId] }),
  unique().on(t.sessionId, t.turnNo),
  unique().on(t.id, t.taskId),
  unique().on(t.id, t.sessionId),
  unique().on(t.id, t.sessionId, t.taskId),
  index('turns_by_task').on(t.taskId, t.turnNo),
  check('turn_no', sql`${t.turnNo} >= 1`),
  check('turn_status', sql`${t.status} in ${sql.raw(turnStatusValues)}`),
])

// kind separates real answers from platform-written outcome notices for unfinished turns; both occupy the assistant slot.
export const messages = sqliteTable('messages', {
  id: text('id').primaryKey(),
  sessionId: text('session_id').notNull(),
  turnId: text('turn_id').notNull(),
  role: text('role').notNull(),
  kind: text('kind').notNull().default('answer'),
  content: text('content').notNull(),
  sequence: integer('sequence').notNull(),
  createdAt: integer('created_at').notNull(),
}, t => [
  foreignKey({ columns: [t.turnId, t.sessionId], foreignColumns: [turns.id, turns.sessionId] }),
  unique().on(t.turnId, t.role),
  unique().on(t.sessionId, t.sequence),
  index('messages_by_session').on(t.sessionId, t.sequence),
  check('message_role', sql`${t.role} in ('user','assistant')`),
  check('message_kind', sql`${t.kind} in ('answer','outcome_notice')`),
  check('message_sequence', sql`${t.sequence} > 0`),
])

export const turnInputs = sqliteTable('turn_inputs', {
  turnId: text('turn_id').notNull(),
  taskId: text('task_id').notNull(),
  workspaceId: text('workspace_id').notNull(),
  inputId: text('input_id').notNull(),
  position: integer('position').notNull(),
  nameKey: text('name_key').notNull(),
  sha256: text('sha256').notNull(),
}, t => [
  primaryKey({ columns: [t.turnId, t.inputId] }),
  unique().on(t.turnId, t.position),
  unique().on(t.turnId, t.nameKey),
  foreignKey({ columns: [t.turnId, t.taskId], foreignColumns: [turns.id, turns.taskId] }),
  foreignKey({ columns: [t.taskId, t.workspaceId], foreignColumns: [tasks.id, tasks.workspaceId] }),
  foreignKey({ columns: [t.inputId, t.workspaceId], foreignColumns: [inputRefs.id, inputRefs.workspaceId] }),
  index('input_usage').on(t.inputId),
  check('turn_input_position', sql`${t.position} >= 0`),
  check('turn_input_name', sql`length(trim(${t.nameKey})) between 1 and 255`),
  check('turn_input_digest', sql`length(${t.sha256}) = 64
    and lower(${t.sha256}) not glob '*[^0-9a-f]*'`),
])

export const executions = sqliteTable('executions', {
  id: text('id').primaryKey(),
  taskId: text('task_id').notNull().references(() => tasks.id),
  sessionId: text('session_id').notNull(),
  turnId: text('turn_id').notNull(),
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
  foreignKey({ columns: [t.turnId, t.sessionId, t.taskId], foreignColumns: [turns.id, turns.sessionId, turns.taskId] }),
  unique().on(t.turnId, t.attemptNo),
  uniqueIndex('one_active_attempt').on(t.turnId).where(sql`${t.state} in ('Queued','Preparing','Starting',
    'Running','WaitingApproval','Interrupting','Recovering','Unknown','NeedsAttention','Finalizing')`),
  unique().on(t.id, t.sessionId),
  unique().on(t.id, t.taskId),
  unique().on(t.id, t.turnId),
  index('execution_queue').on(t.state, t.createdAt, t.id),
  check('execution_attempt', sql`${t.attemptNo} >= 1 and ${t.revision} > 0`),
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

// System / workspace / engine slots are reserved together by one lease (data design §5).
export const leases = sqliteTable('leases', {
  id: text('id').primaryKey(),
  executionId: text('execution_id').notNull().references(() => executions.id),
  workerId: text('worker_id').notNull(),
  epoch: integer('epoch').notNull(),
  claimedAt: integer('claimed_at').notNull(),
  heartbeatAt: integer('heartbeat_at').notNull(),
  expiresAt: integer('expires_at').notNull(),
  releasedAt: integer('released_at'),
}, t => [
  unique().on(t.executionId, t.epoch),
  unique().on(t.id, t.executionId),
  uniqueIndex('one_live_lease').on(t.executionId).where(sql`${t.releasedAt} is null`),
  index('stale_leases').on(t.expiresAt).where(sql`${t.releasedAt} is null`),
  check('lease_worker', sql`length(trim(${t.workerId})) between 1 and 512`),
  check('lease_epoch', sql`${t.epoch} > 0`),
  check('lease_times', sql`${t.heartbeatAt} >= ${t.claimedAt} and ${t.expiresAt} > ${t.claimedAt}`),
  check('lease_release', sql`${t.releasedAt} is null or ${t.releasedAt} >= ${t.claimedAt}`),
])

export const slotHolds = sqliteTable('slot_holds', {
  leaseId: text('lease_id').notNull().references(() => leases.id),
  scopeKind: text('scope_kind').notNull(),
  scopeId: text('scope_id').notNull(),
  slotNo: integer('slot_no').notNull(),
  releasedAt: integer('released_at'),
}, t => [
  primaryKey({ columns: [t.leaseId, t.scopeKind] }),
  uniqueIndex('occupied_slot').on(t.scopeKind, t.scopeId, t.slotNo).where(sql`${t.releasedAt} is null`),
  check('slot_scope_kind', sql`${t.scopeKind} in ('system','workspace','engine','directory')`),
  check('slot_scope_id', sql`length(trim(${t.scopeId})) between 1 and 512`),
  check('slot_no', sql`${t.slotNo} >= 1`),
])

// Native session identity is recorded separately from platform task identifiers (EX-002).
// `runtime` stands in for the future instances table; T04/T10 can tighten it to instance_id.
export const runtimeSessionBindings = sqliteTable('runtime_session_bindings', {
  id: text('id').primaryKey(),
  executionId: text('execution_id').notNull().references(() => executions.id),
  runtime: text('runtime').notNull(),
  nativeSessionId: text('native_session_id').notNull(),
  boundAt: integer('bound_at').notNull(),
  endedAt: integer('ended_at'),
}, t => [
  uniqueIndex('current_binding').on(t.executionId).where(sql`${t.endedAt} is null`),
  uniqueIndex('native_binding').on(t.runtime, t.nativeSessionId).where(sql`${t.endedAt} is null`),
  index('session_bindings_by_execution').on(t.executionId, t.boundAt),
  check('binding_runtime', sql`${t.runtime} in ('pi','codex')`),
  check('binding_native_session', sql`length(trim(${t.nativeSessionId})) between 1 and 512`),
  check('binding_interval', sql`${t.endedAt} is null or ${t.endedAt} >= ${t.boundAt}`),
])

// Append-only human review records. Reviewers submit conclusions with execution evidence references;
// a review never grants a direct success transition or stores candidate body text.
export const reviews = sqliteTable('reviews', {
  id: text('id').primaryKey(),
  executionId: text('execution_id').notNull().references(() => executions.id),
  reviewerId: text('reviewer_id').notNull().references(() => users.id),
  expectedRevision: integer('expected_revision').notNull(),
  evidenceJson: text('evidence_json').notNull(),
  conclusion: text('conclusion').notNull(),
  reason: text('reason').notNull(),
  createdAt: integer('created_at').notNull(),
}, t => [
  index('review_history').on(t.executionId, t.createdAt),
  check('review_revision', sql`${t.expectedRevision} > 0`),
  check('review_conclusion', sql`${t.conclusion} in ('unresolved','running','not_sent','stopped','timed_out','failed','normal')`),
  check('review_evidence', sql`json_valid(${t.evidenceJson})`),
  check('review_reason', sql`length(trim(${t.reason})) between 1 and 1000`),
])

// Per-task workspace copy bound to one immutable directory version; host paths stay in local storage.
export const taskWorkspaces = sqliteTable('task_workspaces', {
  taskId: text('task_id').primaryKey().references(() => tasks.id),
  directoryVersionId: text('directory_version_id').notNull().references(() => workspaceDirectoryVersions.id),
  trustRevision: integer('trust_revision').notNull().default(1),
  mode: text('mode'),
  workRoot: text('work_root'),
  baseRef: text('base_ref'),
  status: text('status').notNull().default('pending'),
  errorCode: text('error_code'),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  cleanedAt: integer('cleaned_at'),
}, t => [
  index('task_workspaces_by_directory').on(t.directoryVersionId, t.status),
  check('task_workspace_trust_revision', sql`${t.trustRevision} > 0`),
  check('task_workspace_mode', sql`${t.mode} is null or ${t.mode} in ('worktree','staging')`),
  check('task_workspace_status', sql`${t.status} in ('pending','provisioning','ready','failed','cleaned')`),
  check('task_workspace_times', sql`${t.updatedAt} >= ${t.createdAt}
    and (${t.cleanedAt} is null or ${t.cleanedAt} >= ${t.createdAt})`),
])

// Per-execution workspace directories: the pre-turn baseline reference and isolated turn roots.
// Host paths stay in local storage and never enter public DTOs, events or diagnostics.
export const turnWorkspaces = sqliteTable('turn_workspaces', {
  executionId: text('execution_id').primaryKey().references(() => executions.id),
  taskId: text('task_id').notNull(),
  turnId: text('turn_id').notNull(),
  baselineRef: text('baseline_ref').notNull(),
  workRoot: text('work_root').notNull(),
  executionRoot: text('execution_root').notNull(),
  inputsRoot: text('inputs_root').notNull(),
  outputRoot: text('output_root').notNull(),
  accessMode: text('access_mode').notNull(),
  status: text('status').notNull().default('preparing'),
  sealedRef: text('sealed_ref'),
  sealedDigest: text('sealed_digest'),
  errorCode: text('error_code'),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  settledAt: integer('settled_at'),
}, t => [
  foreignKey({ columns: [t.executionId, t.taskId], foreignColumns: [executions.id, executions.taskId] }),
  foreignKey({ columns: [t.executionId, t.turnId], foreignColumns: [executions.id, executions.turnId] }),
  foreignKey({ columns: [t.taskId], foreignColumns: [taskWorkspaces.taskId] }),
  foreignKey({ columns: [t.turnId, t.taskId], foreignColumns: [turns.id, turns.taskId] }),
  index('turn_workspaces_by_task').on(t.taskId, t.createdAt),
  check('turn_workspace_access_mode', sql`${t.accessMode} in ('read_only','workspace_write')`),
  check('turn_workspace_status', sql`${t.status} in ('preparing','prepared','sealed','restored','failed','unknown','cleaned')`),
  check('turn_workspace_paths', sql`length(trim(${t.baselineRef})) between 1 and 128
    and length(trim(${t.workRoot})) between 1 and 4096
    and length(trim(${t.executionRoot})) between 1 and 4096
    and length(trim(${t.inputsRoot})) between 1 and 4096
    and length(trim(${t.outputRoot})) between 1 and 4096`),
  check('turn_workspace_sealed_digest', sql`${t.sealedDigest} is null or (length(${t.sealedDigest}) = 64
    and lower(${t.sealedDigest}) not glob '*[^0-9a-f]*')`),
  check('turn_workspace_times', sql`${t.updatedAt} >= ${t.createdAt}
    and (${t.settledAt} is null or ${t.settledAt} >= ${t.createdAt})`),
])

// One immutable changeset per execution; task/turn/execution ownership is enforced by composite foreign keys.
export const workspaceChangesets = sqliteTable('workspace_changesets', {
  id: text('id').primaryKey(),
  executionId: text('execution_id').notNull().unique(),
  taskId: text('task_id').notNull(),
  turnId: text('turn_id').notNull(),
  // Nullable columns keep pre-T05 rows readable; every newly sealed changeset fills them.
  predecessorId: text('predecessor_id'),
  manifestRef: text('manifest_ref'),
  manifestDigest: text('manifest_digest'),
  baselineRef: text('baseline_ref'),
  directoryVersionId: text('directory_version_id'),
  trustRevision: integer('trust_revision'),
  status: text('status').notNull(),
  summaryJson: text('summary_json').notNull(),
  conflictsJson: text('conflicts_json'),
  reasonCode: text('reason_code'),
  revision: integer('revision').notNull().default(1),
  appliedAt: integer('applied_at'),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
}, t => [
  foreignKey({ columns: [t.executionId, t.taskId], foreignColumns: [executions.id, executions.taskId] }),
  foreignKey({ columns: [t.executionId, t.turnId], foreignColumns: [executions.id, executions.turnId] }),
  foreignKey({ columns: [t.taskId], foreignColumns: [taskWorkspaces.taskId] }),
  foreignKey({ columns: [t.turnId, t.taskId], foreignColumns: [turns.id, turns.taskId] }),
  foreignKey({ columns: [t.directoryVersionId], foreignColumns: [workspaceDirectoryVersions.id] }),
  unique().on(t.id, t.taskId),
  index('workspace_changesets_by_task').on(t.taskId, t.createdAt),
  index('workspace_changesets_by_predecessor').on(t.predecessorId),
  check('workspace_changeset_status', sql`${t.status} in ('pending','conflicted','applying','recovery_required',
    'applied','discarded','superseded','expired','failed')`),
  check('workspace_changeset_content', sql`${t.revision} > 0 and json_valid(${t.summaryJson})
    and (${t.conflictsJson} is null or json_valid(${t.conflictsJson}))`),
  check('workspace_changeset_evidence', sql`(${t.manifestDigest} is null or (length(${t.manifestDigest}) = 64
    and lower(${t.manifestDigest}) not glob '*[^0-9a-f]*'))
    and (${t.trustRevision} is null or ${t.trustRevision} > 0)
    and (${t.predecessorId} is null or ${t.predecessorId} <> ${t.id})`),
])

// Apply operations hold an independent directory lock and persist the confirmed plan before any file write.
export const workspaceApplyOperations = sqliteTable('workspace_apply_operations', {
  id: text('id').primaryKey(),
  changesetId: text('changeset_id').notNull().references(() => workspaceChangesets.id),
  leaseId: text('lease_id').notNull(),
  confirmedRevision: integer('confirmed_revision').notNull(),
  previewDigest: text('preview_digest').notNull(),
  planRef: text('plan_ref').notNull(),
  status: text('status').notNull(),
  writerId: text('writer_id').notNull(),
  writerReleasedAt: integer('writer_released_at'),
  errorCode: text('error_code'),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
}, t => [
  index('workspace_apply_by_changeset').on(t.changesetId, t.createdAt),
  uniqueIndex('workspace_apply_one_active').on(t.changesetId)
    .where(sql`${t.status} in ('queued','applying','recovery_required')`),
  check('workspace_apply_operation_status', sql`${t.status} in ('queued','applying','recovery_required','completed','closed')`),
  check('workspace_apply_operation_content', sql`${t.confirmedRevision} > 0
    and length(${t.previewDigest}) = 64 and lower(${t.previewDigest}) not glob '*[^0-9a-f]*'
    and length(trim(${t.planRef})) between 1 and 1024
    and length(trim(${t.writerId})) between 1 and 512
    and (${t.writerReleasedAt} is null or ${t.writerReleasedAt} >= ${t.createdAt})`),
])

// Per-file evidence: the planned before/after state and what the writer actually observed.
export const workspaceApplySteps = sqliteTable('workspace_apply_steps', {
  operationId: text('operation_id').notNull().references(() => workspaceApplyOperations.id),
  stepNo: integer('step_no').notNull(),
  path: text('path').notNull(),
  action: text('action').notNull(),
  expectedBefore: text('expected_before'),
  expectedAfter: text('expected_after'),
  targetPath: text('target_path'),
  actualDigest: text('actual_digest'),
  status: text('status').notNull(),
  errorCode: text('error_code'),
}, t => [
  primaryKey({ columns: [t.operationId, t.stepNo] }),
  check('workspace_apply_step_action', sql`${t.action} in ('create','overwrite','delete','keep_both','skip')`),
  check('workspace_apply_step_status', sql`${t.status} in ('ready','writing','applied','skipped','unknown','failed')`),
  check('workspace_apply_step_path', sql`length(${t.path}) between 1 and 1024
    and (${t.expectedBefore} is null or length(${t.expectedBefore}) = 64)
    and (${t.expectedAfter} is null or length(${t.expectedAfter}) = 64)
    and (${t.actualDigest} is null or length(${t.actualDigest}) = 64)`),
])

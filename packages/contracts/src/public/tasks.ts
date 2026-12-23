// Public task command/query contracts: submit, continue, cancel, inspect and receipts.
import { z } from 'zod/v4'
import { eventSequenceSchema, idSchema, revisionSchema, textSchema, timestampSchema } from '../shared/fields.js'
import { modelBindingIdSchema, modelRouteSummarySchema } from './agents.js'
import { approvalSummarySchema } from './approvals.js'
import { deliverySummarySchema } from './deliveries.js'
import { apiErrorSchema } from './errors.js'
import { commandRequestSchema, operationResponseSchema } from './operation.js'
import type { Operation, OperationInput, OperationOutput } from './operation.js'
import { pageInputFields, pageSchema } from './pagination.js'
import { approvalLevelSchema } from './tools.js'
import {
  executionStates, executionStateSchema, failurePhaseSchema, runtimeOutcomeSchema, taskResultSchema,
} from './executions.js'

// Optional task search text: trimmed, bounded, and limited to characters that can be safely escaped in SQL LIKE.
export const taskQuerySchema = z.string().trim().min(1).max(64)
  .regex(/^[\p{L}\p{N}][\p{L}\p{M}\p{N} _.-]*$/u)

// Single status filter accepts either an execution state or a task/turn result enum; the two sets are disjoint.
export const taskFilterStatusSchema = z.enum([...executionStates, ...taskResultSchema.options])
export type TaskFilterStatus = z.output<typeof taskFilterStatusSchema>

export const taskFilterFields = {
  status: taskFilterStatusSchema.optional(),
  agent_id: idSchema.optional(),
  updated_after: timestampSchema.optional(),
  updated_before: timestampSchema.optional(),
} as const

const validUpdatedRange = (input: { updated_after?: string | undefined; updated_before?: string | undefined }) =>
  input.updated_after === undefined || input.updated_before === undefined ||
  Date.parse(input.updated_after) <= Date.parse(input.updated_before)

// Standalone filter validator used by the application service on top of its legacy query handling.
export const taskFilterSchema = z.strictObject(taskFilterFields).refine(validUpdatedRange, {
  message: 'invalid_updated_range', path: ['updated_before'],
})

export const submitTaskSchema = z.strictObject({
  workspace_id: idSchema,
  agent_id: idSchema,
  expected_agent_version_id: idSchema,
  model_binding_id: modelBindingIdSchema.optional(),
  goal: textSchema,
  instructions: z.string().optional(),
  input_refs: z.array(idSchema.regex(/^[^/\\:]+$/)),
  // Optional for older callers; the host records the resolved level (default auto) in the execution policy snapshot.
  approval_level: approvalLevelSchema.optional(),
})

// Host can apply these Desktop MVP constraints after decoding the compatible v1 request.
export const mvpSubmitTaskSchema = submitTaskSchema.extend({
  goal: z.string().trim().min(1).max(8000),
  input_refs: submitTaskSchema.shape.input_refs.max(32),
})

export const continueTaskSchema = z.strictObject({
  task_id: idSchema,
  session_id: idSchema,
  expected_turn_id: idSchema,
  message: textSchema,
  input_refs: z.array(idSchema.regex(/^[^/\\:]+$/)),
  artifact_refs: z.array(idSchema.regex(/^[^/\\:]+$/)).optional(),
  approval_level: approvalLevelSchema.optional(),
  // Set when continuing on a pending workspace copy; both fields identify the earliest pending changeset.
  pending_changeset_id: idSchema.optional(),
  pending_changeset_revision: revisionSchema.optional(),
}).refine(input => (input.pending_changeset_id === undefined) === (input.pending_changeset_revision === undefined), {
  message: 'pending_changeset_pair_required', path: [],
})

export const mvpContinueTaskSchema = continueTaskSchema.safeExtend({
  message: z.string().trim().min(1).max(8000),
  input_refs: continueTaskSchema.shape.input_refs.max(32),
  artifact_refs: z.array(idSchema.regex(/^[^/\\:]+$/)).max(0).optional(),
})

// Retrying creates a new attempt of the same turn; task, session and turn identifiers stay fixed.
export const retryTaskSchema = z.strictObject({
  task_id: idSchema,
  turn_id: idSchema,
  execution_id: idSchema,
  expected_revision: revisionSchema,
  reason: z.string().trim().min(1).max(1000).optional(),
})


export const turnSummarySchema = z.object({
  turn_id: idSchema,
  turn_no: z.int().positive(),
  status: taskResultSchema,
  execution_id: idSchema.nullable(),
  attempt_no: z.int().positive().optional(),
  created_at: timestampSchema,
})

export const eventCursorSchema = z.object({ event_id: idSchema, sequence: eventSequenceSchema })

// Host-authoritative action blockers. Absence of a key means the action is permitted; the page never recomputes policy
// from execution_state, it only maps these codes to user-facing reasons.
export const taskActionBlockersSchema = z.object({
  continue: z.enum(['pending_confirmation', 'unsettled']).optional(),
  retry: z.enum(['pending_confirmation', 'unsettled', 'delivered', 'not_retryable']).optional(),
})

// Model cooldown waits carry their scope and deadline; directory admission waits have no deadline.
export const modelQueueWaitSchema = z.strictObject({
  reason: z.enum(['rate_limited', 'quota_exhausted']),
  scope: z.enum(['route', 'provider', 'account', 'shared_quota', 'gateway']),
  cooldown_until: timestampSchema,
})
export const directoryQueueWaitSchema = z.strictObject({
  reason: z.literal('directory_busy'),
  scope: z.literal('directory'),
})
export const queueWaitSchema = z.union([modelQueueWaitSchema, directoryQueueWaitSchema])
export const taskReceiptSchema = z.object({
  task_id: idSchema,
  session_id: idSchema,
  turn_id: idSchema.optional(),
  turn_no: z.int().positive().optional(),
  execution_id: idSchema,
  attempt_no: z.int().positive().optional(),
  agent_version_id: idSchema,
  revision: revisionSchema,
  execution_state: executionStateSchema,
  task_result: taskResultSchema,
  connection_state: z.enum(['not_started', 'connecting', 'connected', 'suspect', 'disconnected', 'closed']),
  approval_summary: z.array(approvalSummarySchema),
  delivery_items: z.array(deliverySummarySchema),
  allowed_actions: z.array(textSchema),
  action_blockers: taskActionBlockersSchema.optional(),
  diagnostic_id: idSchema,
  event_cursor: eventCursorSchema,
})

// Retry receipts always state which attempt of the turn was queued.
export const retryTaskReceiptSchema = taskReceiptSchema.extend({ attempt_no: z.int().positive() })

export const taskViewSchema = taskReceiptSchema.extend({
  workspace_id: idSchema,
  // Optional so older hosts and samples without the agent id stay readable.
  agent_id: idSchema.optional(),
  goal: textSchema,
  run_summary: textSchema.nullable(),
  runtime_outcome: runtimeOutcomeSchema.nullable(),
  failure_phase: failurePhaseSchema.nullable(),
  last_trusted_at: timestampSchema.nullable(),
  updated_at: timestampSchema,
  review_summary: textSchema.nullable(),
  queue_wait: queueWaitSchema.optional(),
  turn_summaries: z.array(turnSummarySchema).optional(),
  selected_model: z.object({
    model_binding_id: modelBindingIdSchema,
    requested_route: modelRouteSummarySchema,
    actual_route: modelRouteSummarySchema.nullable(),
  }).optional(),
})

export const submitTaskOperation = {
  name: 'tasks.submit',
  kind: 'command',
  idempotency: 'required',
  input: submitTaskSchema,
  output: taskReceiptSchema,
  error: apiErrorSchema,
} as const satisfies Operation

export const continueTaskOperation = {
  name: 'tasks.continue',
  kind: 'command',
  idempotency: 'required',
  input: continueTaskSchema,
  output: taskReceiptSchema,
  error: apiErrorSchema,
} as const satisfies Operation

export const retryTaskOperation = {
  name: 'tasks.retry',
  kind: 'command',
  idempotency: 'required',
  input: retryTaskSchema,
  output: retryTaskReceiptSchema,
  error: apiErrorSchema,
} as const satisfies Operation

// A mapping does not enable a route. The host registers each public endpoint explicitly.
export const submitTaskHeadersSchema = z.object({
  'x-request-id': idSchema,
  'idempotency-key': idSchema,
})
export const submitTaskHttp = {
  operation: submitTaskOperation,
  method: 'POST',
  path: '/api/v1/tasks',
  headers: submitTaskHeadersSchema,
  successStatus: 202,
} as const

export const submitTaskRequestSchema = commandRequestSchema(submitTaskOperation)
export const submitTaskResponseSchema = operationResponseSchema(submitTaskOperation)

export const continueTaskHeadersSchema = z.object({
  'x-request-id': idSchema,
  'idempotency-key': idSchema,
})
export const continueTaskHttp = {
  operation: continueTaskOperation,
  method: 'POST',
  path: '/api/v1/tasks/:task_id/turns',
  headers: continueTaskHeadersSchema,
  successStatus: 202,
} as const

export const continueTaskRequestSchema = commandRequestSchema(continueTaskOperation)
export const continueTaskResponseSchema = operationResponseSchema(continueTaskOperation)

export const retryTaskHeadersSchema = z.object({
  'x-request-id': idSchema,
  'idempotency-key': idSchema,
})
export const retryTaskParamsSchema = z.strictObject({ task_id: idSchema, turn_id: idSchema })
export const retryTaskHttp = {
  operation: retryTaskOperation,
  method: 'POST',
  path: '/api/v1/tasks/:task_id/turns/:turn_id/retries',
  params: retryTaskParamsSchema,
  headers: retryTaskHeadersSchema,
  successStatus: 202,
} as const

export const retryTaskRequestSchema = commandRequestSchema(retryTaskOperation)
export const retryTaskResponseSchema = operationResponseSchema(retryTaskOperation)

const taskInputSchema = z.strictObject({ task_id: idSchema })
const taskListItemPick = {
  task_id: true, workspace_id: true, session_id: true, execution_id: true, agent_version_id: true, agent_id: true,
  execution_state: true, task_result: true, goal: true, updated_at: true, selected_model: true, revision: true,
  queue_wait: true, turn_summaries: true,
} as const

export const taskListItemSchema = taskViewSchema.pick(taskListItemPick)

// total counts every task visible to the caller under the current filter, independent of the page size.
// Optional so older readers and v1 samples without a count stay valid.
export const taskListPageSchema = pageSchema(taskListItemSchema).extend({
  total: z.int().min(0).optional(),
})

// updated_after / updated_before are inclusive ISO-8601 bounds on task.updated_at.
export const listTasksInputSchema = z.strictObject({
  workspace_id: idSchema, ...pageInputFields, query: taskQuerySchema.optional(), ...taskFilterFields,
}).refine(validUpdatedRange, { message: 'invalid_updated_range', path: ['updated_before'] })

export const recentTasksInputSchema = z.strictObject({
  ...pageInputFields, query: taskQuerySchema.optional(), ...taskFilterFields,
}).refine(validUpdatedRange, { message: 'invalid_updated_range', path: ['updated_before'] })

export const listTasksOperation = {
  name: 'tasks.list', kind: 'query', idempotency: 'none',
  input: listTasksInputSchema,
  output: taskListPageSchema,
  error: apiErrorSchema,
} as const satisfies Operation

export const recentTasksOperation = {
  name: 'tasks.recent', kind: 'query', idempotency: 'none',
  input: recentTasksInputSchema,
  output: taskListPageSchema,
  error: apiErrorSchema,
} as const satisfies Operation

export const getTaskOperation = {
  name: 'tasks.get', kind: 'query', idempotency: 'none',
  input: taskInputSchema, output: taskViewSchema, error: apiErrorSchema,
} as const satisfies Operation

export const inspectTaskOperation = {
  name: 'tasks.inspect', kind: 'query', idempotency: 'none',
  input: taskInputSchema, output: taskViewSchema, error: apiErrorSchema,
} as const satisfies Operation

const cancellationSchema = taskReceiptSchema.pick({
  task_id: true, execution_id: true, execution_state: true, revision: true, diagnostic_id: true,
}).extend({
  command_id: idSchema.nullable(),
  accepted: z.boolean(),
  confirmed_stopped: z.boolean().nullable(),
})

export const cancelTaskOperation = {
  name: 'tasks.cancel', kind: 'command', idempotency: 'required',
  input: taskInputSchema.extend({
    execution_id: idSchema, expected_revision: revisionSchema,
    reason: z.string().trim().min(1).max(1000).optional(),
  }),
  output: cancellationSchema,
  error: apiErrorSchema,
} as const satisfies Operation

export const cancelTaskRequestSchema = commandRequestSchema(cancelTaskOperation)

export type SubmitTaskInput = OperationInput<typeof submitTaskOperation>
export type SubmitTask = z.output<typeof submitTaskSchema>
export type ContinueTaskInput = OperationInput<typeof continueTaskOperation>
export type ContinueTask = z.output<typeof continueTaskSchema>
export type TurnSummary = z.output<typeof turnSummarySchema>
export type TaskReceipt = OperationOutput<typeof submitTaskOperation>
export type TaskView = z.output<typeof taskViewSchema>
export type TaskListItemView = z.output<typeof taskListItemSchema>
export type QueueWait = z.output<typeof queueWaitSchema>
export type SubmitTaskRequest = z.output<typeof submitTaskRequestSchema>
export type SubmitTaskResponse = z.output<typeof submitTaskResponseSchema>
export type ContinueTaskRequest = z.output<typeof continueTaskRequestSchema>
export type ContinueTaskResponse = z.output<typeof continueTaskResponseSchema>
export type RetryTaskInput = OperationInput<typeof retryTaskOperation>
export type RetryTask = z.output<typeof retryTaskSchema>
export type RetryTaskReceipt = OperationOutput<typeof retryTaskOperation>
export type RetryTaskRequest = z.output<typeof retryTaskRequestSchema>
export type RetryTaskResponse = z.output<typeof retryTaskResponseSchema>

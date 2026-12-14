import { z } from 'zod/v4'
import { idSchema, revisionSchema, textSchema, timestampSchema } from '../shared/fields.js'
import { approvalSummarySchema } from './approvals.js'
import { deliverySummarySchema } from './deliveries.js'
import { apiErrorSchema } from './errors.js'
import type { Operation, OperationInput, OperationOutput } from './operation.js'
import {
  executionStateSchema, failurePhaseSchema, runtimeOutcomeSchema, taskResultSchema,
} from './executions.js'

export const submitTaskSchema = z.strictObject({
  workspace_id: idSchema,
  agent_id: idSchema,
  expected_agent_version_id: idSchema,
  goal: textSchema,
  instructions: z.string().optional(),
  input_refs: z.array(idSchema.regex(/^[^/\\:]+$/)),
})

export const taskReceiptSchema = z.object({
  task_id: idSchema,
  session_id: idSchema,
  execution_id: idSchema,
  agent_version_id: idSchema,
  revision: revisionSchema,
  execution_state: executionStateSchema,
  task_result: taskResultSchema,
  connection_state: z.enum(['not_started', 'connecting', 'connected', 'suspect', 'disconnected', 'closed']),
  approval_summary: z.array(approvalSummarySchema),
  delivery_items: z.array(deliverySummarySchema),
  allowed_actions: z.array(textSchema),
  diagnostic_id: idSchema,
  event_cursor: z.object({ event_id: idSchema, sequence: z.int().positive() }),
})

export const taskViewSchema = taskReceiptSchema.extend({
  workspace_id: idSchema,
  goal: textSchema,
  run_summary: textSchema.nullable(),
  runtime_outcome: runtimeOutcomeSchema.nullable(),
  failure_phase: failurePhaseSchema.nullable(),
  last_trusted_at: timestampSchema.nullable(),
  updated_at: timestampSchema,
  review_summary: textSchema.nullable(),
})

export const submitTaskOperation = {
  name: 'tasks.submit',
  kind: 'command',
  idempotency: 'required',
  input: submitTaskSchema,
  output: taskReceiptSchema,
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

export const submitTaskRequestSchema = z.strictObject({
  schema_version: z.literal(1),
  operation: z.literal(submitTaskOperation.name),
  request_id: idSchema,
  idempotency_key: idSchema,
  input: submitTaskOperation.input,
})
const correlation = { request_id: idSchema, trace_id: idSchema }
export const submitTaskResponseSchema = z.discriminatedUnion('ok', [
  z.strictObject({ ...correlation, ok: z.literal(true), data: submitTaskOperation.output }),
  z.strictObject({ ...correlation, ok: z.literal(false), error: submitTaskOperation.error }),
])

export type SubmitTaskInput = OperationInput<typeof submitTaskOperation>
export type SubmitTask = z.output<typeof submitTaskSchema>
export type TaskReceipt = OperationOutput<typeof submitTaskOperation>
export type TaskView = z.output<typeof taskViewSchema>
export type SubmitTaskRequest = z.output<typeof submitTaskRequestSchema>
export type SubmitTaskResponse = z.output<typeof submitTaskResponseSchema>

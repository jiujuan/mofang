// Public read-only context provenance contract: per-turn snapshot references, authorization facts and bindings.
import { z } from 'zod/v4'
import { idSchema, revisionSchema, sha256Schema, textSchema, timestampSchema } from '../shared/fields.js'
import { apiErrorSchema } from './errors.js'
import type { Operation, OperationInput } from './operation.js'

export const taskContextInputSchema = z.strictObject({
  task_id: idSchema,
  turn_id: idSchema.optional(),
  execution_id: idSchema.optional(),
})

export const taskContextMessageRefSchema = z.strictObject({
  message_id: idSchema,
  turn_id: idSchema,
  role: z.enum(['user', 'assistant']),
  sequence: z.int().positive(),
})

export const taskContextInputRefSchema = z.strictObject({
  input_id: idSchema,
  version: z.int().positive(),
  name: textSchema,
  media_type: textSchema,
  size_bytes: z.int().nonnegative(),
  sha256: sha256Schema,
  expires_at: timestampSchema,
  // Capture-time conclusion only: the reference passed authorization when the fixed snapshot was assembled.
  authorization_conclusion: z.literal('allowed'),
})

export const taskContextArtifactRefSchema = z.strictObject({
  artifact_id: idSchema,
  turn_id: idSchema,
  execution_id: idSchema,
  name: textSchema,
  sha256: sha256Schema,
  availability: z.enum(['available', 'expired', 'unavailable', 'quarantined']),
})

export const taskContextAuthorizationSchema = z.strictObject({
  basis: z.enum(['local_session', 'grant', 'ownership']),
  auth_version: revisionSchema,
  security_epoch: revisionSchema,
})

export const taskContextNativeBindingSchema = z.strictObject({
  runtime: z.enum(['pi', 'codex']),
  bound_at: timestampSchema,
  ended_at: timestampSchema.nullable(),
})

export const taskContextTurnSchema = z.strictObject({
  turn_id: idSchema,
  turn_no: z.int().positive(),
  execution_id: idSchema,
  attempt_no: z.int().positive().optional(),
  schema_version: z.union([z.literal(1), z.literal(2)]),
  snapshot_digest: sha256Schema,
  captured_at: timestampSchema,
  history_messages: z.array(taskContextMessageRefSchema),
  input_refs: z.array(taskContextInputRefSchema),
  artifact_refs: z.array(taskContextArtifactRefSchema),
  authorization: taskContextAuthorizationSchema.nullable(),
  native_bindings: z.array(taskContextNativeBindingSchema),
})

export const taskContextResultSchema = z.strictObject({
  task_id: idSchema,
  turns: z.array(taskContextTurnSchema),
})

export const taskContextOperation = {
  name: 'tasks.context', kind: 'query', idempotency: 'none',
  input: taskContextInputSchema, output: taskContextResultSchema, error: apiErrorSchema,
} as const satisfies Operation

export const taskContextQuerySchema = z.strictObject({
  turn_id: idSchema.optional(),
  execution_id: idSchema.optional(),
})

export const taskContextParamsSchema = z.strictObject({ task_id: idSchema })

export const taskContextHttp = {
  operation: taskContextOperation,
  method: 'GET',
  path: '/api/v1/tasks/:task_id/context',
  params: taskContextParamsSchema,
  query: taskContextQuerySchema,
  successStatus: 200,
} as const

export type TaskContextInput = OperationInput<typeof taskContextOperation>
export type TaskContextResult = z.output<typeof taskContextResultSchema>
export type TaskContextTurn = z.output<typeof taskContextTurnSchema>
export type TaskContextMessageRef = z.output<typeof taskContextMessageRefSchema>
export type TaskContextInputRef = z.output<typeof taskContextInputRefSchema>
export type TaskContextArtifactRef = z.output<typeof taskContextArtifactRefSchema>
export type TaskContextAuthorization = z.output<typeof taskContextAuthorizationSchema>
export type TaskContextNativeBinding = z.output<typeof taskContextNativeBindingSchema>

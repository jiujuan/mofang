// Public delivery contracts: per-turn manifests, artifacts, provenance and retry.
import { z } from 'zod/v4'
import { idSchema, sha256Schema, textSchema, timestampSchema } from '../shared/fields.js'
import { executionStateSchema, failurePhaseSchema, runtimeOutcomeSchema, taskResultSchema } from './executions.js'
import { apiErrorSchema } from './errors.js'
import type { Operation } from './operation.js'

export const deliverySummarySchema = z.object({
  key: idSchema,
  required: z.boolean(),
  status: z.enum([
    'pending', 'checking', 'missing', 'invalid', 'transferring', 'transfer_failed', 'verified',
  ]),
})

export const artifactSchema = z.object({
  artifact_id: idSchema,
  name: textSchema,
  media_type: textSchema,
  size_bytes: z.int().nonnegative(),
  sha256: sha256Schema,
  availability: z.enum(['available', 'expired', 'unavailable', 'quarantined']),
  expires_at: timestampSchema.nullable(),
  turn_id: idSchema,
  execution_id: idSchema,
  agent_version_id: idSchema,
  context_snapshot_id: idSchema,
  source_event_id: idSchema,
  source_message_id: idSchema.nullable(),
})

const deliveryItemSchema = deliverySummarySchema.extend({
  item_id: idSchema,
  last_attempt_id: idSchema.nullable(),
  reason_code: textSchema.nullable(),
  artifacts: z.array(artifactSchema),
  allowed_actions: z.array(textSchema),
})

// One attempt of a turn with its own manifest; older attempts stay listed after a same-turn retry.
export const deliveryTurnAttemptSchema = z.object({
  attempt_no: z.int().positive(),
  execution_id: idSchema,
  task_result: taskResultSchema,
  runtime_outcome: runtimeOutcomeSchema.nullable(),
  execution_state: executionStateSchema,
  failure_phase: failurePhaseSchema.nullable(),
  items: z.array(deliveryItemSchema),
})

export const deliveryTurnSchema = z.object({
  turn_id: idSchema,
  turn_no: z.int().positive(),
  execution_id: idSchema,
  attempt_no: z.int().positive().optional(),
  task_result: taskResultSchema,
  runtime_outcome: runtimeOutcomeSchema.nullable(),
  execution_state: executionStateSchema,
  failure_phase: failurePhaseSchema.nullable(),
  items: z.array(deliveryItemSchema),
  // Attempts are additive: older readers keep reading the latest attempt from the fields above.
  attempts: z.array(deliveryTurnAttemptSchema).optional(),
})

export const deliveryListSchema = z.object({
  task_id: idSchema,
  turn_id: idSchema,
  turn_no: z.int().positive(),
  execution_id: idSchema,
  task_result: taskResultSchema,
  runtime_outcome: runtimeOutcomeSchema.nullable(),
  execution_state: executionStateSchema,
  failure_phase: failurePhaseSchema.nullable(),
  items: z.array(deliveryItemSchema),
  turns: z.array(deliveryTurnSchema),
})

export const retryDeliverySchema = z.strictObject({ item_id: idSchema, failed_attempt_id: idSchema })
export const retryDeliveryInputSchema = z.strictObject({
  execution_id: idSchema,
  item_id: idSchema,
  failed_attempt_id: idSchema,
})
export const deliveryAttemptSchema = z.object({
  execution_id: idSchema,
  item_id: idSchema,
  attempt_id: idSchema,
  retry_of: idSchema,
  status: textSchema,
})

export const artifactProvenanceSchema = z.object({
  artifact_id: idSchema,
  name: textSchema,
  media_type: textSchema,
  size_bytes: z.int().nonnegative(),
  sha256: sha256Schema,
  availability: artifactSchema.shape.availability,
  expires_at: timestampSchema.nullable(),
  task_id: idSchema,
  session_id: idSchema,
  turn_id: idSchema,
  turn_no: z.int().positive(),
  execution_id: idSchema,
  agent_version_id: idSchema,
  context_snapshot_id: idSchema,
  context_snapshot_digest: textSchema,
  input_ref_ids: z.array(idSchema),
  item_id: idSchema,
  attempt_id: idSchema,
  source_event_id: idSchema,
  source_event_type: textSchema,
  source_message_id: idSchema.nullable(),
})

export type DeliveryList = z.output<typeof deliveryListSchema>
export type DeliveryTurn = z.output<typeof deliveryTurnSchema>
export type DeliveryTurnAttempt = z.output<typeof deliveryTurnAttemptSchema>
export type RetryDelivery = z.output<typeof retryDeliverySchema>
export type DeliveryAttempt = z.output<typeof deliveryAttemptSchema>
export type ArtifactProvenance = z.output<typeof artifactProvenanceSchema>

export const listDeliveriesOperation = {
  name: 'deliveries.list', kind: 'query', idempotency: 'none',
  input: z.strictObject({ task_id: idSchema, execution_id: idSchema.optional() }),
  output: deliveryListSchema,
  error: apiErrorSchema,
} as const satisfies Operation

export const retryDeliveryOperation = {
  name: 'deliveries.retry', kind: 'command', idempotency: 'required',
  input: retryDeliveryInputSchema,
  output: deliveryAttemptSchema,
  error: apiErrorSchema,
} as const satisfies Operation

export const artifactProvenanceOperation = {
  name: 'deliveries.provenance', kind: 'query', idempotency: 'none',
  input: z.strictObject({ artifact_id: idSchema }),
  output: artifactProvenanceSchema,
  error: apiErrorSchema,
} as const satisfies Operation

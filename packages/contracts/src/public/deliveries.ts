import { z } from 'zod/v4'
import { idSchema, sha256Schema, textSchema, timestampSchema } from '../shared/fields.js'
import {
  executionStateSchema, failurePhaseSchema, runtimeOutcomeSchema, taskResultSchema,
} from './executions.js'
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
  source_event_id: idSchema,
  agent_version_id: idSchema,
})

export const deliveryListSchema = z.object({
  task_id: idSchema,
  execution_id: idSchema,
  task_result: taskResultSchema,
  runtime_outcome: runtimeOutcomeSchema.nullable(),
  execution_state: executionStateSchema,
  failure_phase: failurePhaseSchema.nullable(),
  items: z.array(deliverySummarySchema.extend({
    item_id: idSchema,
    last_attempt_id: idSchema.nullable(),
    reason_code: textSchema.nullable(),
    artifacts: z.array(artifactSchema),
    allowed_actions: z.array(textSchema),
  })),
})

export const retryDeliverySchema = z.strictObject({ item_id: idSchema, failed_attempt_id: idSchema })
export const deliveryAttemptSchema = z.object({
  execution_id: idSchema,
  item_id: idSchema,
  attempt_id: idSchema,
  retry_of: idSchema,
  status: textSchema,
})

export type DeliveryList = z.output<typeof deliveryListSchema>
export type RetryDelivery = z.output<typeof retryDeliverySchema>
export type DeliveryAttempt = z.output<typeof deliveryAttemptSchema>

export const listDeliveriesOperation = {
  name: 'deliveries.list', kind: 'query', idempotency: 'none',
  input: z.strictObject({ task_id: idSchema }), output: deliveryListSchema, error: apiErrorSchema,
} as const satisfies Operation

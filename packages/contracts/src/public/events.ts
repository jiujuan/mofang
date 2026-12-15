import { z } from 'zod/v4'
import { eventSequenceSchema, idSchema, revisionSchema, textSchema, timestampSchema } from '../shared/fields.js'
import { deliverySummarySchema } from './deliveries.js'
import { apiErrorSchema } from './errors.js'
import { executionStateSchema, failurePhaseSchema, runtimeOutcomeSchema, taskResultSchema } from './executions.js'
import type { Operation } from './operation.js'
import { pageLimitSchema } from './pagination.js'
import { eventCursorSchema, taskViewSchema } from './tasks.js'

const eventBaseSchema = z.object({
  event_id: idSchema,
  event_version: z.literal(1),
  session_id: idSchema,
  task_id: idSchema,
  turn_id: idSchema.optional(),
  execution_id: idSchema,
  sequence: eventSequenceSchema,
  source: z.enum(['adapter', 'platform', 'collector']),
  occurred_at: timestampSchema,
  received_at: timestampSchema,
})

export const sessionEventSchema = z.discriminatedUnion('event_type', [
  eventBaseSchema.extend({
    event_type: z.literal('task.accepted'),
    payload: z.object({ execution_state: z.literal('Queued') }),
  }),
  eventBaseSchema.extend({
    event_type: z.literal('execution.state_changed'),
    payload: z.object({ execution_state: executionStateSchema, task_result: taskResultSchema }),
  }),
  eventBaseSchema.extend({
    event_type: z.literal('runtime.finished'),
    payload: z.object({ outcome: runtimeOutcomeSchema }),
  }),
  eventBaseSchema.extend({
    event_type: z.literal('runtime.failed'),
    payload: z.object({ code: apiErrorSchema.shape.code, diagnostic_id: idSchema, failure_phase: failurePhaseSchema }),
  }),
  eventBaseSchema.extend({
    event_type: z.literal('delivery.updated'),
    payload: z.object({ item: deliverySummarySchema, artifact_ids: z.array(idSchema) }),
  }),
  // Live assistant output. These events advance the session cursor but never change the task revision.
  eventBaseSchema.extend({
    event_type: z.literal('assistant.thinking'),
    payload: z.object({ delta: z.string().min(1).max(4096) }),
  }),
  eventBaseSchema.extend({
    event_type: z.literal('assistant.answer'),
    payload: z.object({ delta: z.string().min(1).max(4096) }),
  }),
])

const eventFrame = z.object({ kind: z.literal('event'), task_revision: revisionSchema, event: sessionEventSchema })
const gapFrame = z.object({
  kind: z.literal('gap'),
  from_sequence: eventSequenceSchema,
  to_sequence: eventSequenceSchema,
  reason: textSchema,
  snapshot: taskViewSchema,
}).refine(frame => frame.from_sequence <= frame.to_sequence)

export const sessionFrameSchema = z.discriminatedUnion('kind', [
  eventFrame,
  z.object({ kind: z.literal('snapshot'), snapshot: taskViewSchema }),
  gapFrame,
  z.strictObject({ kind: z.literal('access_revoked'), reason: textSchema }),
  z.strictObject({ kind: z.literal('heartbeat') }),
  z.object({ kind: z.literal('error'), error: apiErrorSchema }),
])

const eventSelector = z.object({
  kind: z.literal('event'),
  event: z.object({ event_version: z.int().positive(), event_type: textSchema }),
})

export function readSessionFrame(value: unknown) {
  const frame = sessionFrameSchema.safeParse(value)
  if (frame.success) return { kind: 'frame', frame: frame.data } as const
  const selector = eventSelector.safeParse(value)
  if (selector.success && selector.data.event.event_version !== 1) {
    return { kind: 'refresh_snapshot', reason: 'unsupported_event_version' } as const
  }
  return { kind: 'refresh_snapshot', reason: 'invalid_or_unknown_frame' } as const
}

export const sessionWatchSchema = z.strictObject({
  session_id: idSchema,
  after_event_id: idSchema.optional(),
})
export const sessionSubscriptionSchema = z.strictObject({ subscription_id: idSchema })
export const sessionUnwatchResultSchema = z.strictObject({ closed: z.literal(true) })

export const watchSessionSubscription = {
  name: 'sessions.watch',
  input: sessionWatchSchema,
  receipt: sessionSubscriptionSchema,
  frame: sessionFrameSchema,
  error: apiErrorSchema,
} as const

export const unwatchSessionSubscription = {
  name: 'sessions.unwatch',
  input: sessionSubscriptionSchema,
  receipt: sessionUnwatchResultSchema,
  error: apiErrorSchema,
} as const

export const sessionEventsOperation = {
  name: 'sessions.events', kind: 'query', idempotency: 'none',
  input: sessionWatchSchema.extend({ limit: pageLimitSchema.optional() }),
  output: z.object({
    frames: z.array(z.discriminatedUnion('kind', [eventFrame, gapFrame])),
    next_cursor: eventCursorSchema.nullable(),
    high_watermark: eventCursorSchema,
  }),
  error: apiErrorSchema,
} as const satisfies Operation

export type SessionFrame = z.output<typeof sessionFrameSchema>
export type SessionWatch = z.output<typeof sessionWatchSchema>

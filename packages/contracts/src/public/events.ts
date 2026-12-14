import { z } from 'zod/v4'
import { idSchema, revisionSchema, textSchema, timestampSchema } from '../shared/fields.js'
import { runtimeOutcomeSchema } from './executions.js'
import { taskViewSchema } from './tasks.js'

// Only runtime.finished v1 is understood by the W00 reader.
const runtimeFinishedSchema = z.object({
  event_id: idSchema,
  event_version: z.literal(1),
  event_type: z.literal('runtime.finished'),
  session_id: idSchema,
  task_id: idSchema,
  execution_id: idSchema,
  sequence: z.int().positive(),
  source: z.enum(['adapter', 'platform', 'collector']),
  occurred_at: timestampSchema,
  received_at: timestampSchema,
  payload: z.object({ outcome: runtimeOutcomeSchema }),
})

export const sessionFrameSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('event'), task_revision: revisionSchema, event: runtimeFinishedSchema }),
  z.object({ kind: z.literal('snapshot'), snapshot: taskViewSchema }),
  z.object({
    kind: z.literal('gap'),
    from_sequence: z.int().positive(),
    to_sequence: z.int().positive(),
    reason: textSchema,
    snapshot: taskViewSchema,
  }).refine(frame => frame.from_sequence <= frame.to_sequence),
  z.strictObject({ kind: z.literal('access_revoked'), reason: textSchema }),
  z.strictObject({ kind: z.literal('heartbeat') }),
])

export type SessionFrame = z.output<typeof sessionFrameSchema>

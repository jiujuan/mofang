import { z } from 'zod/v4'
import { idSchema } from '../shared/fields.js'
import { apiErrorSchema } from '../public/errors.js'
import { operationResponseSchema } from '../public/operation.js'

const desktopCorrelation = z.strictObject({
  version: z.literal(1), generation: z.uuid(), id: z.uuid(), operation: idSchema,
})

export const desktopRequest = desktopCorrelation.extend({
  kind: z.literal('desktop.request'), request_id: idSchema, idempotency_key: idSchema.optional(), input: z.unknown(),
})
export const desktopReply = desktopCorrelation.extend({
  kind: z.literal('desktop.reply'), response: operationResponseSchema({ output: z.unknown(), error: apiErrorSchema }),
})

export type DesktopRequest = z.output<typeof desktopRequest>
export type DesktopReply = z.output<typeof desktopReply>

import { z } from 'zod/v4'

export const platformStatusSchema = z.strictObject({
  database: z.enum(['ready', 'unavailable']),
  worker: z.enum(['starting', 'ready', 'offline']),
  initialized: z.boolean(),
})

export type PlatformStatus = z.output<typeof platformStatusSchema>

export const healthResponseSchema = z.strictObject({ ok: z.literal(true) })

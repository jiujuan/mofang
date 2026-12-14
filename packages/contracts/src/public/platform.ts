import { z } from 'zod/v4'
import { apiErrorSchema } from './errors.js'
import type { Operation } from './operation.js'

export const platformStatusSchema = z.strictObject({
  database: z.enum(['ready', 'unavailable']),
  worker: z.enum(['starting', 'ready', 'offline']),
  initialized: z.boolean(),
})

export type PlatformStatus = z.output<typeof platformStatusSchema>
export const getStatusOperation = {
  name: 'platform.getStatus', kind: 'query', idempotency: 'none',
  input: z.strictObject({}), output: platformStatusSchema, error: apiErrorSchema,
} as const satisfies Operation

export const healthResponseSchema = z.strictObject({ ok: z.literal(true) })

export const platformCapabilitiesSchema = z.object({
  schema_version: z.literal(1),
  model_binding_selection: z.boolean(),
  event_versions: z.array(z.int().positive()),
})

export const getCapabilitiesOperation = {
  name: 'platform.getCapabilities',
  kind: 'query',
  idempotency: 'none',
  input: z.strictObject({}),
  output: platformCapabilitiesSchema,
  error: apiErrorSchema,
} as const satisfies Operation

export function supportsModelBinding(value: unknown): boolean {
  const capabilities = platformCapabilitiesSchema.safeParse(value)
  return capabilities.success && capabilities.data.model_binding_selection
}

export type PlatformCapabilities = z.output<typeof platformCapabilitiesSchema>

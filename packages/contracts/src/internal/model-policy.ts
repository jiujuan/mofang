import { z } from 'zod/v4'
import { gatewayRouteSchema, modelIdSchema, stableIdSchema } from '../shared/fields.js'

export const modelSelectionPolicySchema = z.strictObject({
  schema_version: z.literal(1),
  candidates: z.array(z.strictObject({
    id: stableIdSchema,
    provider: stableIdSchema,
    model: modelIdSchema,
    route: gatewayRouteSchema,
  }).refine(candidate => candidate.route === candidate.provider + '/' + candidate.model)).min(1),
  default_binding_id: stableIdSchema.nullable(),
}).refine(policy => {
  const ids = new Set(policy.candidates.map(candidate => candidate.id))
  const routes = new Set(policy.candidates.map(candidate => candidate.route))
  return ids.size === policy.candidates.length && routes.size === policy.candidates.length &&
    (policy.default_binding_id === null || ids.has(policy.default_binding_id))
})

export type ModelSelectionPolicy = z.output<typeof modelSelectionPolicySchema>

const allowedToolsSchema = z.array(stableIdSchema).max(32).refine(
  tools => new Set(tools).size === tools.length,
  { message: 'duplicate_tool' },
)

const approvalModeSchema = z.enum(['none', 'required'])

export const piProfileSchema = z.strictObject({
  schema_version: z.literal(1),
  runtime: z.literal('pi'),
  gateway: z.literal('magpie'),
  supports_interrupt: z.literal(true),
  approval_mode: approvalModeSchema,
  allowed_tools: allowedToolsSchema,
  network: z.literal('gateway_only'),
  execution_timeout_ms: z.int().positive(),
})

export const codexProfileSchema = z.strictObject({
  schema_version: z.literal(1),
  runtime: z.literal('codex'),
  gateway: z.literal('magpie'),
  supports_interrupt: z.literal(true),
  approval_mode: approvalModeSchema,
  allowed_tools: allowedToolsSchema,
  network: z.literal('gateway_only'),
  execution_timeout_ms: z.int().positive(),
})

export const runtimeProfileSchema = z.discriminatedUnion('runtime', [piProfileSchema, codexProfileSchema])

export const piDeliverySpecItemSchema = z.strictObject({
  key: z.string().regex(/^[a-z][a-z0-9_-]{0,31}$/),
  name: z.string().trim().min(1).max(128).regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/),
  required: z.boolean(),
})

export const piDeliverySpecSchema = z.array(piDeliverySpecItemSchema).min(1).max(32)

export type PiProfile = z.output<typeof piProfileSchema>
export type CodexProfile = z.output<typeof codexProfileSchema>
export type RuntimeProfile = z.output<typeof runtimeProfileSchema>
export type PiDeliverySpec = z.output<typeof piDeliverySpecSchema>
export type PiDeliverySpecItem = z.output<typeof piDeliverySpecItemSchema>

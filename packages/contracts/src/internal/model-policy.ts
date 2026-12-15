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

export const piProfileSchema = z.strictObject({
  schema_version: z.literal(1),
  runtime: z.literal('pi'),
  gateway: z.literal('magpie'),
  supports_interrupt: z.literal(true),
  approval_mode: z.literal('none'),
  allowed_tools: z.tuple([]),
  network: z.literal('gateway_only'),
  execution_timeout_ms: z.int().positive(),
})

export const piDeliverySpecSchema = z.tuple([
  z.strictObject({ key: z.literal('result'), name: z.literal('result.md'), required: z.literal(true) }),
])

export type PiProfile = z.output<typeof piProfileSchema>
export type PiDeliverySpec = z.output<typeof piDeliverySpecSchema>

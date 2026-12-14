import { z } from 'zod/v4'
import { gatewayRouteSchema, stableIdSchema } from '../shared/fields.js'

export const modelSelectionPolicySchema = z.strictObject({
  schema_version: z.literal(1),
  candidates: z.array(z.strictObject({
    id: stableIdSchema,
    provider: stableIdSchema,
    model: stableIdSchema,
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

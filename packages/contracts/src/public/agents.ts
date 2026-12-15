import { z } from 'zod/v4'
import { gatewayRouteSchema, idSchema, modelIdSchema, stableIdSchema, textSchema, timestampSchema } from '../shared/fields.js'
import { apiErrorSchema } from './errors.js'
import type { Operation } from './operation.js'
import { pageInputFields, pageSchema } from './pagination.js'

export const modelBindingIdSchema = stableIdSchema

export const modelRouteSummarySchema = z.object({
  provider: stableIdSchema,
  model: modelIdSchema,
  provider_label: textSchema,
  model_label: textSchema,
  route: gatewayRouteSchema,
}).refine(data => data.route === data.provider + '/' + data.model)

const restrictionScopeSchema = z.enum(['route', 'provider', 'account', 'shared_quota', 'gateway'])
const restrictionFields = { scope: restrictionScopeSchema, cooldown_until: timestampSchema.nullable() }
export const modelAccessSchema = z.discriminatedUnion('state', [
  z.object({ state: z.literal('available'), verification: z.enum(['catalog_only', 'inference_verified']) }),
  z.object({ state: z.literal('unavailable'), ...restrictionFields, reason: z.enum([
    'gateway_unavailable', 'model_unavailable', 'runtime_incompatible', 'not_verified',
    'authentication_failed', 'permission_denied', 'quota_exhausted', 'request_failed',
    'routing_unsafe', 'routing_unverified',
  ]) }),
  z.object({ state: z.literal('cooldown'), ...restrictionFields,
    reason: z.literal('rate_limited'), cooldown_until: timestampSchema }),
])

export const modelEffortOptionSchema = z.object({ id: textSchema, label: textSchema })

export const modelCandidateSchema = z.object({
  model_binding_id: modelBindingIdSchema,
  selection: modelRouteSummarySchema,
  access: modelAccessSchema,
  effort_options: z.array(modelEffortOptionSchema).min(1).optional(),
  default_effort_id: textSchema.nullable().optional(),
}).refine(candidate => candidate.default_effort_id == null ||
  !!candidate.effort_options?.some(option => option.id === candidate.default_effort_id))

const agentSummarySchema = z.object({
  agent_id: idSchema,
  agent_version_id: idSchema,
  label: textSchema,
})

export const agentRunSummarySchema = agentSummarySchema.extend({
  runtime: stableIdSchema,
  model_candidates: z.array(modelCandidateSchema),
  default_model_binding_id: modelBindingIdSchema.nullable(),
  capabilities: z.object({
    supports_interrupt: z.boolean(),
    approval_mode: z.enum(['none', 'required']),
    allowed_tools: z.array(stableIdSchema),
    network: z.enum(['disabled', 'gateway_only']),
    execution_timeout_ms: z.int().positive(),
  }),
  required_deliveries: z.array(z.object({ key: idSchema, name: textSchema })),
  providers: z.array(z.object({
    provider: stableIdSchema, label: textSchema, model_binding_ids: z.array(modelBindingIdSchema),
  })).optional(),
  environment: z.object({
    runtime: z.enum(['ready', 'missing', 'incompatible', 'unavailable']),
    gateway: z.enum(['ready', 'missing', 'incompatible', 'unavailable']),
    gateway_reason: z.enum(['command_missing', 'status_unavailable', 'unsafe_address', 'identity_mismatch',
      'catalog_unavailable', 'unsupported_version', 'worker_unavailable']).optional(),
  }).optional(),
}).refine(summary => {
  const bindings = new Set(summary.model_candidates.map(candidate => candidate.model_binding_id))
  return bindings.size === summary.model_candidates.length &&
    (summary.default_model_binding_id === null || bindings.has(summary.default_model_binding_id))
})

export const listAgentsOperation = {
  name: 'agents.list', kind: 'query', idempotency: 'none',
  input: z.strictObject(pageInputFields),
  output: pageSchema(agentSummarySchema),
  error: apiErrorSchema,
} as const satisfies Operation

export const agentRunSummaryOperation = {
  name: 'agents.runSummary', kind: 'query', idempotency: 'none',
  input: z.strictObject({ agent_id: idSchema, refresh: z.boolean().optional() }),
  output: agentRunSummarySchema,
  error: apiErrorSchema,
} as const satisfies Operation

export type AgentRunSummary = z.output<typeof agentRunSummarySchema>
export type ModelCandidate = z.output<typeof modelCandidateSchema>
export type ModelEffortOption = z.output<typeof modelEffortOptionSchema>
export type ModelAccess = z.output<typeof modelAccessSchema>

export const agentDeliverySpecItemSchema = z.strictObject({
  key: idSchema,
  name: textSchema,
  required: z.boolean(),
})

export const agentProfileConfigSchema = z.object({
  profile_version_id: idSchema,
  schema_version: z.literal(1),
  runtime: stableIdSchema,
  gateway: stableIdSchema,
  supports_interrupt: z.boolean(),
  approval_mode: z.enum(['none', 'required']),
  allowed_tools: z.array(stableIdSchema),
  network: z.enum(['disabled', 'gateway_only']),
  execution_timeout_ms: z.int().positive(),
})

export const agentModelCandidateSchema = z.strictObject({
  id: stableIdSchema,
  selection: modelRouteSummarySchema,
})

export const agentModelPolicySchema = z.object({
  model_policy_version_id: idSchema,
  default_binding_id: stableIdSchema.nullable(),
  candidates: z.array(agentModelCandidateSchema).min(1),
}).refine(policy => {
  const ids = new Set(policy.candidates.map(candidate => candidate.id))
  const routes = new Set(policy.candidates.map(candidate => candidate.selection.route))
  return ids.size === policy.candidates.length && routes.size === policy.candidates.length &&
    (policy.default_binding_id === null || ids.has(policy.default_binding_id))
})

export const agentReleaseSchema = z.object({
  agent_id: idSchema,
  agent_version_id: idSchema,
  version_no: z.int().positive(),
  label: textSchema,
  runtime: stableIdSchema,
  profile: agentProfileConfigSchema,
  model_policy: agentModelPolicySchema,
  delivery_spec: z.array(agentDeliverySpecItemSchema).min(1),
  published_by: idSchema,
  published_at: timestampSchema,
  digest: textSchema,
}).refine(release => release.runtime === release.profile.runtime &&
  new Set(release.delivery_spec.map(item => item.key)).size === release.delivery_spec.length &&
  release.delivery_spec.some(item => item.required))

export const publishAgentInputSchema = z.strictObject({
  agent_id: stableIdSchema,
  name: z.string().trim().min(1).max(128),
  profile_version_id: idSchema,
  model_policy_version_id: idSchema,
  delivery_spec: z.array(agentDeliverySpecItemSchema).max(32),
})

export const agentVersionSummarySchema = z.object({
  agent_id: idSchema,
  agent_version_id: idSchema,
  version_no: z.int().positive(),
  label: textSchema,
  current: z.boolean(),
  published_by: idSchema,
  published_at: timestampSchema,
})

export const publishAgentOperation = {
  name: 'agents.publish', kind: 'command', idempotency: 'required',
  input: publishAgentInputSchema,
  output: agentReleaseSchema,
  error: apiErrorSchema,
} as const satisfies Operation

export const getAgentOperation = {
  name: 'agents.get', kind: 'query', idempotency: 'none',
  input: z.strictObject({ agent_id: idSchema, agent_version_id: idSchema.optional() }),
  output: agentReleaseSchema,
  error: apiErrorSchema,
} as const satisfies Operation

export const listAgentVersionsOperation = {
  name: 'agents.versions', kind: 'query', idempotency: 'none',
  input: z.strictObject({ agent_id: idSchema, ...pageInputFields }),
  output: pageSchema(agentVersionSummarySchema),
  error: apiErrorSchema,
} as const satisfies Operation

export type AgentRelease = z.output<typeof agentReleaseSchema>
export type AgentVersionSummary = z.output<typeof agentVersionSummarySchema>
export type AgentDeliverySpecItem = z.output<typeof agentDeliverySpecItemSchema>
export type AgentProfileConfig = z.output<typeof agentProfileConfigSchema>
export type AgentModelPolicy = z.output<typeof agentModelPolicySchema>
export type PublishAgentInput = z.output<typeof publishAgentInputSchema>

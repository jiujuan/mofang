import { z } from 'zod/v4'
import { gatewayRouteSchema, idSchema, modelIdSchema, revisionSchema, stableIdSchema, textSchema, timestampSchema } from '../shared/fields.js'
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

export const agentDeliverySpecItemSchema = z.strictObject({
  key: idSchema,
  name: textSchema,
  required: z.boolean(),
})

export const agentStatusSchema = z.enum(['draft', 'active', 'disabled'])
export const agentDraftMissingFieldSchema = z.enum([
  'name', 'responsibility', 'instructions', 'profile_version_id', 'model_policy_version_id', 'delivery_spec',
])

export const agentDraftSchema = z.strictObject({
  draft_id: idSchema,
  agent_id: stableIdSchema,
  name: z.string().max(128),
  responsibility: z.string().max(4096),
  instructions: z.string().max(32768),
  profile_version_id: idSchema.nullable(),
  model_policy_version_id: idSchema.nullable(),
  delivery_spec: z.array(agentDeliverySpecItemSchema).max(32),
  revision: revisionSchema,
  missing_fields: z.array(agentDraftMissingFieldSchema),
  created_at: timestampSchema,
  updated_at: timestampSchema,
})

export const agentListSummarySchema = z.strictObject({
  agent_id: idSchema,
  agent_version_id: idSchema.nullable(),
  label: z.string().max(128),
  status: agentStatusSchema,
  builtin: z.boolean(),
  version_no: z.int().positive().nullable(),
  has_draft: z.boolean(),
  responsibility: z.string().max(4096),
  runtime: stableIdSchema.nullable(),
  revision: revisionSchema,
  updated_at: timestampSchema,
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
  input: z.strictObject({ ...pageInputFields, status: agentStatusSchema.optional() }),
  output: pageSchema(agentListSummarySchema),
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
  responsibility: z.string().max(4096),
  instructions: z.string().max(32768),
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
  agent_id: stableIdSchema.optional(),
  draft_id: idSchema.optional(),
  name: z.string().trim().min(1).max(128).optional(),
  responsibility: z.string().trim().max(4096).optional(),
  instructions: z.string().trim().max(32768).optional(),
  profile_version_id: idSchema.optional(),
  model_policy_version_id: idSchema.optional(),
  delivery_spec: z.array(agentDeliverySpecItemSchema).max(32).optional(),
  expected_revision: z.int().min(0).optional(),
}).refine(input => input.draft_id !== undefined
  ? input.expected_revision !== undefined && input.expected_revision > 0 &&
    input.agent_id === undefined && input.name === undefined && input.responsibility === undefined &&
    input.instructions === undefined && input.profile_version_id === undefined &&
    input.model_policy_version_id === undefined && input.delivery_spec === undefined
  : input.agent_id !== undefined && input.name !== undefined && input.profile_version_id !== undefined &&
    input.model_policy_version_id !== undefined && input.delivery_spec !== undefined)

export const saveAgentDraftInputSchema = z.strictObject({
  draft_id: idSchema.optional(),
  agent_id: stableIdSchema.optional(),
  name: z.string().trim().max(128),
  responsibility: z.string().trim().max(4096),
  instructions: z.string().trim().max(32768),
  profile_version_id: idSchema.nullable(),
  model_policy_version_id: idSchema.nullable(),
  delivery_spec: z.array(agentDeliverySpecItemSchema).max(32),
  expected_revision: z.int().min(0),
})

export const discardAgentDraftInputSchema = z.strictObject({
  draft_id: idSchema,
  expected_revision: revisionSchema,
})

export const agentDraftDiscardedSchema = z.strictObject({
  agent_id: stableIdSchema,
  draft_id: idSchema,
  discarded: z.literal(true),
})

export const agentLifecycleInputSchema = z.strictObject({
  agent_id: stableIdSchema,
  expected_revision: revisionSchema,
})

export const agentStatusResultSchema = z.strictObject({
  agent_id: idSchema,
  status: z.enum(['active', 'disabled']),
  revision: revisionSchema,
  disabled_at: timestampSchema.nullable(),
}).refine(
  value => (value.status === 'disabled') === (value.disabled_at !== null),
  { message: 'disabled status and disabled_at must match', path: ['disabled_at'] },
)

// Runtime configuration inputs used by the Agent editor. Profiles are immutable catalog versions; the editor can
// reuse an existing matching profile or store a new version without touching already published Agents.
export const runtimeProfileDraftSchema = z.strictObject({
  runtime: z.enum(['pi', 'codex']),
  approval_mode: z.enum(['none', 'required']),
  allowed_tools: z.array(stableIdSchema).max(32).refine(
    tools => new Set(tools).size === tools.length,
    { message: 'duplicate_tool' },
  ),
  network: z.literal('gateway_only'),
  execution_timeout_ms: z.int().positive().max(86_400_000),
})

export const catalogProfileOptionSchema = z.strictObject({
  profile_version_id: idSchema,
  label: textSchema,
  version_no: z.int().positive(),
  status: z.enum(['enabled', 'disabled']),
  config: agentProfileConfigSchema,
}).refine(option => option.config.profile_version_id === option.profile_version_id, {
  message: 'profile_reference_mismatch',
  path: ['profile_version_id'],
})

export const catalogModelPolicyOptionSchema = z.strictObject({
  model_policy_version_id: idSchema,
  label: textSchema,
  version_no: z.int().positive(),
  status: z.enum(['enabled', 'disabled']),
  default_binding_id: stableIdSchema.nullable(),
  candidates: z.array(agentModelCandidateSchema).min(1),
}).refine(policy => {
  const ids = new Set(policy.candidates.map(candidate => candidate.id))
  const routes = new Set(policy.candidates.map(candidate => candidate.selection.route))
  return ids.size === policy.candidates.length && routes.size === policy.candidates.length &&
    (policy.default_binding_id === null || ids.has(policy.default_binding_id))
})

export const catalogRuntimeOptionsSchema = z.strictObject({
  profiles: z.array(catalogProfileOptionSchema).max(256),
  model_policies: z.array(catalogModelPolicyOptionSchema).max(256),
})

export const saveRuntimeProfileResultSchema = z.strictObject({
  profile_version_id: idSchema,
})

export const agentVersionSummarySchema = z.object({
  agent_id: idSchema,
  agent_version_id: idSchema,
  version_no: z.int().positive(),
  label: textSchema,
  digest: textSchema,
  current: z.boolean(),
  published_by: idSchema,
  published_at: timestampSchema,
})

export const agentDetailSchema = z.strictObject({
  agent_id: idSchema,
  label: z.string().max(128),
  status: agentStatusSchema,
  builtin: z.boolean(),
  revision: revisionSchema,
  current_version: agentReleaseSchema.nullable(),
  requested_version: agentReleaseSchema.nullable().optional(),
  draft: agentDraftSchema.nullable(),
  disabled_at: timestampSchema.nullable(),
})

export const publishAgentOperation = {
  name: 'agents.publish', kind: 'command', idempotency: 'required',
  input: publishAgentInputSchema,
  output: agentReleaseSchema,
  error: apiErrorSchema,
} as const satisfies Operation

export const saveAgentDraftOperation = {
  name: 'agents.saveDraft', kind: 'command', idempotency: 'required',
  input: saveAgentDraftInputSchema,
  output: agentDraftSchema,
  error: apiErrorSchema,
} as const satisfies Operation

export const discardAgentDraftOperation = {
  name: 'agents.discardDraft', kind: 'command', idempotency: 'required',
  input: discardAgentDraftInputSchema,
  output: agentDraftDiscardedSchema,
  error: apiErrorSchema,
} as const satisfies Operation

export const disableAgentOperation = {
  name: 'agents.disable', kind: 'command', idempotency: 'required',
  input: agentLifecycleInputSchema,
  output: agentStatusResultSchema,
  error: apiErrorSchema,
} as const satisfies Operation

export const enableAgentOperation = {
  name: 'agents.enable', kind: 'command', idempotency: 'required',
  input: agentLifecycleInputSchema,
  output: agentStatusResultSchema,
  error: apiErrorSchema,
} as const satisfies Operation

export const catalogRuntimeOptionsOperation = {
  name: 'agents.runtimeOptions', kind: 'query', idempotency: 'none',
  input: z.strictObject({}),
  output: catalogRuntimeOptionsSchema,
  error: apiErrorSchema,
} as const satisfies Operation

export const saveRuntimeProfileOperation = {
  name: 'agents.saveRuntimeProfile', kind: 'command', idempotency: 'required',
  input: runtimeProfileDraftSchema,
  output: saveRuntimeProfileResultSchema,
  error: apiErrorSchema,
} as const satisfies Operation

export const getAgentOperation = {
  name: 'agents.get', kind: 'query', idempotency: 'none',
  input: z.strictObject({ agent_id: idSchema, agent_version_id: idSchema.optional() }),
  output: agentDetailSchema,
  error: apiErrorSchema,
} as const satisfies Operation

export const listAgentVersionsOperation = {
  name: 'agents.versions', kind: 'query', idempotency: 'none',
  input: z.strictObject({ agent_id: idSchema, ...pageInputFields }),
  output: pageSchema(agentVersionSummarySchema),
  error: apiErrorSchema,
} as const satisfies Operation

export type AgentStatus = z.output<typeof agentStatusSchema>
export type AgentDraft = z.output<typeof agentDraftSchema>
export type AgentDraftMissingField = z.output<typeof agentDraftMissingFieldSchema>
export type AgentListSummary = z.output<typeof agentListSummarySchema>
export type AgentDetail = z.output<typeof agentDetailSchema>
export type AgentStatusResult = z.output<typeof agentStatusResultSchema>
export type SaveAgentDraftInput = z.output<typeof saveAgentDraftInputSchema>
export type DiscardAgentDraftInput = z.output<typeof discardAgentDraftInputSchema>
export type AgentRelease = z.output<typeof agentReleaseSchema>
export type AgentVersionSummary = z.output<typeof agentVersionSummarySchema>
export type AgentDeliverySpecItem = z.output<typeof agentDeliverySpecItemSchema>
export type AgentProfileConfig = z.output<typeof agentProfileConfigSchema>
export type AgentModelPolicy = z.output<typeof agentModelPolicySchema>
export type PublishAgentInput = z.output<typeof publishAgentInputSchema>
export type RuntimeProfileDraft = z.output<typeof runtimeProfileDraftSchema>
export type CatalogProfileOption = z.output<typeof catalogProfileOptionSchema>
export type CatalogModelPolicyOption = z.output<typeof catalogModelPolicyOptionSchema>
export type CatalogRuntimeOptions = z.output<typeof catalogRuntimeOptionsSchema>
export type SaveRuntimeProfileResult = z.output<typeof saveRuntimeProfileResultSchema>

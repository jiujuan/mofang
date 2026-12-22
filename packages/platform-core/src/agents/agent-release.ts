import {
  modelSelectionPolicySchema, piDeliverySpecSchema, runtimeProfileSchema,
  type ModelSelectionPolicy, type PiDeliverySpec, type RuntimeProfile,
} from '@mofang/contracts/internal'
import type { AgentDeliverySpecItem } from '@mofang/contracts/public'
import type { LocalTransaction } from '../dependencies.js'
import { parseToolCatalogRecord } from '../governance/tool-catalog.js'
import { PlatformError, type PlatformFieldError } from '../kernel/errors.js'

export const maxExecutionTimeoutMs = 86_400_000

export interface ParsedReleaseConfig {
  profile: RuntimeProfile
  modelPolicy: ModelSelectionPolicy
  deliveries: PiDeliverySpec
}

export interface ValidatedReleaseConfig extends ParsedReleaseConfig {
  profileId: string
  policyId: string
  name: string
  responsibility: string
  instructions: string
  deliverySpecJson: string
  specJson: string
  toolBindings: { toolId: string; catalogVersionId: string }[]
}

export interface PublishReleaseConfigInput {
  agent_id: string
  name: string
  responsibility?: string | undefined
  instructions?: string | undefined
  profile_version_id: string
  model_policy_version_id: string
  delivery_spec: readonly AgentDeliverySpecItem[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseJson(value: string): unknown {
  try {
    return JSON.parse(value)
  } catch {
    return undefined
  }
}

function fieldPath(prefix: string, path: readonly PropertyKey[]): string {
  const rest = path.map(String).join('.')
  return rest ? `${prefix}.${rest}` : prefix
}

function issueErrors(prefix: string, code: string, issues: readonly { path: PropertyKey[] }[], errors: PlatformFieldError[]) {
  for (const issue of issues) {
    const field = fieldPath(prefix, issue.path)
    if (!errors.some(error => error.field === field)) errors.push({ field, code })
  }
}

export function validatePublishConfig(tx: LocalTransaction, input: PublishReleaseConfigInput): ValidatedReleaseConfig {
  const errors: PlatformFieldError[] = []
  const add = (field: string, code: string) => {
    if (!errors.some(error => error.field === field && error.code === code)) errors.push({ field, code })
  }
  const name = typeof input.name === 'string' ? input.name.trim() : ''
  if (name === '') add('name', 'required')
  const responsibility = input.responsibility?.trim() ?? ''
  const instructions = input.instructions?.trim() ?? ''

  let profile: RuntimeProfile | undefined
  let toolBindings: ValidatedReleaseConfig['toolBindings'] = []
  const profileRecord = input.profile_version_id
    ? tx.agents.findCatalogVersion(input.profile_version_id)
    : undefined
  if (!input.profile_version_id) add('profile_version_id', 'profile_required')
  else if (!profileRecord) add('profile_version_id', 'profile_not_found')
  else if (profileRecord.kind !== 'profile') add('profile_version_id', 'profile_kind_mismatch')
  else if (profileRecord.entryStatus !== 'enabled') add('profile_version_id', 'profile_disabled')
  else {
    const raw = parseJson(profileRecord.specJson)
    if (!isRecord(raw)) add('profile', 'invalid_profile_json')
    else {
      if (raw.runtime !== 'pi' && raw.runtime !== 'codex') add('profile.runtime', 'unsupported_runtime')
      if (raw.supports_interrupt !== true) add('profile.supports_interrupt', 'supports_interrupt_required')
      if (raw.network !== 'gateway_only') add('profile.network', 'gateway_only_required')
      const timeout = raw.execution_timeout_ms
      if (typeof timeout !== 'number' || !Number.isInteger(timeout) || timeout <= 0) {
        add('profile.execution_timeout_ms', 'invalid_execution_timeout')
      } else if (timeout > maxExecutionTimeoutMs) {
        add('profile.execution_timeout_ms', 'execution_timeout_out_of_range')
      }
      const rawTools = raw.allowed_tools
      const resolvedTools: { toolId: string; catalogVersionId: string; risk: 'low' | 'high' }[] = []
      if (rawTools !== undefined) {
        if (!Array.isArray(rawTools)) add('profile.allowed_tools', 'invalid_allowed_tools')
        else {
          const seen = new Set<string>()
          rawTools.forEach((value, index) => {
            const field = `profile.allowed_tools.${index}`
            if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(value)) {
              add(field, 'invalid_tool_id')
              return
            }
            if (seen.has(value)) {
              add(field, 'duplicate_tool')
              return
            }
            seen.add(value)
            const toolRecord = tx.tools.findLatestTool(value)
            if (!toolRecord) {
              add(field, 'tool_not_registered')
              return
            }
            if (toolRecord.status !== 'enabled') {
              add(field, 'tool_disabled')
              return
            }
            try {
              const spec = parseToolCatalogRecord(toolRecord)
              resolvedTools.push({ toolId: value, catalogVersionId: toolRecord.catalogVersionId, risk: spec.risk_level })
            } catch {
              add(field, 'invalid_tool_catalog')
            }
          })
          const hasHighRisk = resolvedTools.some(tool => tool.risk === 'high')
          if (rawTools.length === 0 && raw.approval_mode === 'required') {
            add('profile.approval_mode', 'approval_mode_not_allowed')
          } else if (raw.approval_mode === 'none' && hasHighRisk) {
            add('profile.approval_mode', 'approval_required_for_high_risk')
          }
        }
      }
      const parsed = runtimeProfileSchema.safeParse(raw)
      if (!parsed.success) issueErrors('profile', 'invalid_profile', parsed.error.issues, errors)
      else {
        profile = parsed.data
        toolBindings = resolvedTools.map(({ toolId, catalogVersionId }) => ({ toolId, catalogVersionId }))
      }
    }
  }

  let modelPolicy: ModelSelectionPolicy | undefined
  const policyRecord = input.model_policy_version_id
    ? tx.agents.findCatalogVersion(input.model_policy_version_id)
    : undefined
  if (!input.model_policy_version_id) add('model_policy_version_id', 'model_policy_required')
  else if (!policyRecord) add('model_policy_version_id', 'model_policy_not_found')
  else if (policyRecord.kind !== 'model') add('model_policy_version_id', 'model_policy_kind_mismatch')
  else if (policyRecord.entryStatus !== 'enabled') add('model_policy_version_id', 'model_policy_disabled')
  else {
    const raw = parseJson(policyRecord.specJson)
    if (!isRecord(raw)) add('model_policy', 'invalid_model_policy_json')
    else {
      if (!Array.isArray(raw.candidates) || raw.candidates.length === 0) {
        add('model_policy.candidates', 'model_candidates_required')
      } else {
        raw.candidates.forEach((candidate, index) => {
          if (!isRecord(candidate)) {
            add(`model_policy.candidates.${index}`, 'invalid_model_candidate')
            return
          }
          const { provider, model, route } = candidate
          if (typeof provider === 'string' && typeof model === 'string' && typeof route === 'string' &&
              route !== `${provider}/${model}`) {
            add(`model_policy.candidates.${index}.route`, 'route_provider_model_mismatch')
          }
        })
        if (raw.default_binding_id !== null && raw.default_binding_id !== undefined) {
          const ids = new Set(raw.candidates.filter(isRecord).map(candidate => candidate.id))
          if (!ids.has(raw.default_binding_id)) add('model_policy.default_binding_id', 'unknown_default_binding')
        }
      }
      const parsed = modelSelectionPolicySchema.safeParse(raw)
      if (!parsed.success) issueErrors('model_policy', 'invalid_model_policy', parsed.error.issues, errors)
      else modelPolicy = parsed.data
    }
  }

  let deliveries: PiDeliverySpec | undefined
  if (!Array.isArray(input.delivery_spec)) {
    add('delivery_spec', 'invalid_delivery_spec')
  } else {
    if (input.delivery_spec.length === 0) add('delivery_spec', 'required_delivery_missing')
    const keys = input.delivery_spec.map(item => item.key)
    if (new Set(keys).size !== keys.length) add('delivery_spec', 'duplicate_delivery_key')
    if (input.delivery_spec.length > 0 && !input.delivery_spec.some(item => item.required)) {
      add('delivery_spec', 'required_delivery_missing')
    }
    const parsed = piDeliverySpecSchema.safeParse(input.delivery_spec)
    if (!parsed.success) {
      add('delivery_spec', 'invalid_delivery_spec')
      issueErrors('delivery_spec', 'invalid_delivery_spec', parsed.error.issues, errors)
    } else deliveries = parsed.data
  }

  if (errors.length > 0 || !profile || !modelPolicy || !deliveries) {
    throw new PlatformError('INVALID_AGENT_RELEASE', errors)
  }
  const deliverySpecJson = JSON.stringify(deliveries.map(item => ({
    key: item.key, name: item.name, required: item.required,
  })))
  return {
    profileId: input.profile_version_id,
    policyId: input.model_policy_version_id,
    name,
    responsibility,
    instructions,
    profile,
    modelPolicy,
    deliveries,
    deliverySpecJson,
    specJson: JSON.stringify({ schema_version: 1, runtime: profile.runtime }),
    toolBindings,
  }
}

// Draft publication requires the creator-facing fields to be complete before the shared release checks run.
export function validateDraftForPublish(tx: LocalTransaction, draft: {
  name: string
  responsibility: string
  instructions: string
  profileVersionId: string | null
  modelPolicyVersionId: string | null
  deliverySpec: readonly AgentDeliverySpecItem[]
}): ValidatedReleaseConfig {
  const errors: PlatformFieldError[] = []
  const add = (field: string, code: string) => {
    if (!errors.some(error => error.field === field && error.code === code)) errors.push({ field, code })
  }
  if (draft.responsibility.trim() === '') add('responsibility', 'required')
  if (draft.instructions.trim() === '') add('instructions', 'required')

  let validated: ValidatedReleaseConfig | undefined
  try {
    validated = validatePublishConfig(tx, {
      agent_id: '', name: draft.name, responsibility: draft.responsibility, instructions: draft.instructions,
      profile_version_id: draft.profileVersionId ?? '', model_policy_version_id: draft.modelPolicyVersionId ?? '',
      delivery_spec: draft.deliverySpec,
    })
  } catch (error) {
    if (!(error instanceof PlatformError) || error.code !== 'INVALID_AGENT_RELEASE') throw error
    for (const item of error.fieldErrors ?? []) add(item.field, item.code)
  }
  if (errors.length > 0 || validated === undefined) throw new PlatformError('INVALID_AGENT_RELEASE', errors)
  return validated
}

export function parseStoredRelease(release: {
  profileId: string
  profileJson: string
  policyId: string
  policyJson: string
  deliverySpecJson: string
}): ParsedReleaseConfig {
  const errors: PlatformFieldError[] = []
  let profile: RuntimeProfile | undefined
  let modelPolicy: ModelSelectionPolicy | undefined
  let deliveries: PiDeliverySpec | undefined

  const rawProfile = parseJson(release.profileJson)
  if (!isRecord(rawProfile)) {
    errors.push({ field: 'profile', code: 'invalid_profile_json' })
  } else {
    const parsed = runtimeProfileSchema.safeParse(rawProfile)
    if (!parsed.success) issueErrors('profile', 'invalid_profile', parsed.error.issues, errors)
    else profile = parsed.data
  }

  const rawPolicy = parseJson(release.policyJson)
  if (!isRecord(rawPolicy)) {
    errors.push({ field: 'model_policy', code: 'invalid_model_policy_json' })
  } else {
    const parsed = modelSelectionPolicySchema.safeParse(rawPolicy)
    if (!parsed.success) issueErrors('model_policy', 'invalid_model_policy', parsed.error.issues, errors)
    else modelPolicy = parsed.data
  }

  const rawDeliveries = parseJson(release.deliverySpecJson)
  if (rawDeliveries === undefined) {
    errors.push({ field: 'delivery_spec', code: 'invalid_delivery_spec_json' })
  } else {
    const parsed = piDeliverySpecSchema.safeParse(rawDeliveries)
    if (!parsed.success) issueErrors('delivery_spec', 'invalid_delivery_spec', parsed.error.issues, errors)
    else deliveries = parsed.data
  }

  if (errors.length > 0 || !profile || !modelPolicy || !deliveries) {
    throw new PlatformError('INVALID_AGENT_RELEASE', errors)
  }
  return { profile, modelPolicy, deliveries }
}

export function toDeliveryItems(deliveries: PiDeliverySpec): AgentDeliverySpecItem[] {
  return deliveries.map(item => ({ key: item.key, name: item.name, required: item.required }))
}

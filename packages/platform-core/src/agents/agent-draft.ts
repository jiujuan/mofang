// Draft content projection and completeness rules shared by draft and publish operations.
import {
  agentDeliverySpecItemSchema, agentDraftSchema,
  type AgentDeliverySpecItem, type AgentDraft, type AgentDraftMissingField,
} from '@mofang/contracts/public'
import type { AgentDraftRecord } from './agents-repo.js'
import { PlatformError } from '../kernel/errors.js'

export interface AgentDraftContent {
  name: string
  responsibility: string
  instructions: string
  profileVersionId: string | null
  modelPolicyVersionId: string | null
  deliverySpec: AgentDeliverySpecItem[]
}

export function parseDraftDeliverySpec(json: string): AgentDeliverySpecItem[] {
  let raw: unknown
  try {
    raw = JSON.parse(json)
  } catch {
    throw new PlatformError('INTERNAL_ERROR')
  }
  if (!Array.isArray(raw) || raw.length > 32) throw new PlatformError('INTERNAL_ERROR')
  const items: AgentDeliverySpecItem[] = []
  for (const entry of raw) {
    const parsed = agentDeliverySpecItemSchema.safeParse(entry)
    if (!parsed.success) throw new PlatformError('INTERNAL_ERROR')
    items.push(parsed.data)
  }
  return items
}

export function draftContentOf(record: AgentDraftRecord): AgentDraftContent {
  return {
    name: record.name, responsibility: record.responsibility, instructions: record.instructions,
    profileVersionId: record.profileVersionId, modelPolicyVersionId: record.modelPolicyVersionId,
    deliverySpec: parseDraftDeliverySpec(record.deliverySpecJson),
  }
}

export function draftMissingFields(content: AgentDraftContent): AgentDraftMissingField[] {
  const missing: AgentDraftMissingField[] = []
  if (content.name.trim() === '') missing.push('name')
  if (content.responsibility.trim() === '') missing.push('responsibility')
  if (content.instructions.trim() === '') missing.push('instructions')
  if (content.profileVersionId === null) missing.push('profile_version_id')
  if (content.modelPolicyVersionId === null) missing.push('model_policy_version_id')
  if (content.deliverySpec.length === 0) missing.push('delivery_spec')
  return missing
}

export function toAgentDraft(record: AgentDraftRecord): AgentDraft {
  const content = draftContentOf(record)
  return agentDraftSchema.parse({
    draft_id: record.id, agent_id: record.agentId, name: content.name,
    responsibility: content.responsibility, instructions: content.instructions,
    profile_version_id: content.profileVersionId, model_policy_version_id: content.modelPolicyVersionId,
    delivery_spec: content.deliverySpec, revision: record.revision,
    missing_fields: draftMissingFields(content),
    created_at: new Date(record.createdAt).toISOString(), updated_at: new Date(record.updatedAt).toISOString(),
  })
}

export function serializeDeliverySpec(deliverySpec: readonly AgentDeliverySpecItem[]): string {
  return JSON.stringify(deliverySpec.map(item => ({ key: item.key, name: item.name, required: item.required })))
}

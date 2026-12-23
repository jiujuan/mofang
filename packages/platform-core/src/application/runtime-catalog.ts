// Agent runtime configuration catalog: list immutable profile/model policy versions for the editor and store new
// custom runtime profiles as deduplicated catalog versions without touching draft or release rules.
import { modelSelectionPolicySchema, runtimeProfileSchema } from '@mofang/contracts/internal'
import {
  catalogModelPolicyOptionSchema, catalogProfileOptionSchema, catalogRuntimeOptionsOperation, catalogRuntimeOptionsSchema,
  saveRuntimeProfileOperation, saveRuntimeProfileResultSchema,
  type CatalogModelPolicyOption, type CatalogProfileOption, type CommandMetadata, type OperationInput, type OperationOutput,
} from '@mofang/contracts/public'
import type { CatalogVersionRecord } from '../agents/agents-repo.js'
import { modelLabel, providerLabel } from '../agents/model-labels.js'
import type { LocalTransaction, ServiceDependencies } from '../dependencies.js'
import { operationCapabilities } from '../identity/capabilities.js'
import { requireLocalActor, type LocalSession } from '../identity/local-identity.js'
import { PlatformError } from '../kernel/errors.js'

export type AgentRuntimeCatalogDeps = ServiceDependencies

const runtimeLabels = { pi: 'Pi', codex: 'Codex' } as const

function parseJson(value: string): unknown {
  try {
    return JSON.parse(value)
  } catch {
    return undefined
  }
}

// Catalog rows are trusted internal data, but malformed legacy rows are skipped rather than breaking the editor.
function toProfileOption(record: CatalogVersionRecord): CatalogProfileOption | undefined {
  const raw = parseJson(record.specJson)
  const profile = runtimeProfileSchema.safeParse(raw)
  if (!profile.success) return undefined
  const option = catalogProfileOptionSchema.safeParse({
    profile_version_id: record.id,
    label: record.label,
    version_no: record.versionNo,
    status: record.entryStatus,
    config: { profile_version_id: record.id, ...profile.data },
  })
  return option.success ? option.data : undefined
}

function toModelPolicyOption(record: CatalogVersionRecord): CatalogModelPolicyOption | undefined {
  const raw = parseJson(record.specJson)
  const policy = modelSelectionPolicySchema.safeParse(raw)
  if (!policy.success) return undefined
  const option = catalogModelPolicyOptionSchema.safeParse({
    model_policy_version_id: record.id,
    label: record.label,
    version_no: record.versionNo,
    status: record.entryStatus,
    default_binding_id: policy.data.default_binding_id,
    candidates: policy.data.candidates.map(candidate => ({
      id: candidate.id,
      selection: {
        provider: candidate.provider,
        provider_label: providerLabel(candidate.provider),
        model: candidate.model,
        model_label: modelLabel(candidate.model),
        route: candidate.route,
      },
    })),
  })
  return option.success ? option.data : undefined
}

function runtimeSpec(input: OperationInput<typeof saveRuntimeProfileOperation>) {
  const parsed = runtimeProfileSchema.safeParse({
    schema_version: 1,
    runtime: input.runtime,
    gateway: 'magpie',
    supports_interrupt: true,
    approval_mode: input.approval_mode,
    allowed_tools: input.allowed_tools,
    network: input.network,
    execution_timeout_ms: input.execution_timeout_ms,
  })
  if (!parsed.success) throw new PlatformError('MALFORMED_REQUEST')
  return parsed.data
}

function saveRuntimeProfileRequestHash(
  input: OperationInput<typeof saveRuntimeProfileOperation>,
  hash: (value: string) => string,
) {
  return hash(JSON.stringify([
    input.runtime, input.approval_mode, input.allowed_tools, input.network, input.execution_timeout_ms,
  ]))
}

export function createAgentRuntimeCatalogOperations(deps: AgentRuntimeCatalogDeps) {
  const { transaction, clock, newId, hash } = deps

  return {
    runtimeOptions(
      session: LocalSession,
      raw: OperationInput<typeof catalogRuntimeOptionsOperation>,
    ): OperationOutput<typeof catalogRuntimeOptionsOperation> {
      catalogRuntimeOptionsOperation.input.parse(raw)
      return transaction((tx: LocalTransaction) => {
        requireLocalActor(tx.identity.account(), session, operationCapabilities['agents.runtimeOptions'])
        const profiles = tx.agents.listCatalogVersions('profile')
          .flatMap(record => toProfileOption(record) ?? [])
        const modelPolicies = tx.agents.listCatalogVersions('model')
          .flatMap(record => toModelPolicyOption(record) ?? [])
        return catalogRuntimeOptionsSchema.parse({ profiles, model_policies: modelPolicies })
      })
    },
    saveRuntimeProfile(
      session: LocalSession,
      raw: OperationInput<typeof saveRuntimeProfileOperation>,
      metadata: CommandMetadata,
    ): OperationOutput<typeof saveRuntimeProfileOperation> {
      const input = saveRuntimeProfileOperation.input.parse(raw)
      const requestHash = saveRuntimeProfileRequestHash(input, hash)
      const profile = runtimeSpec(input)
      return transaction(tx => {
        const actor = requireLocalActor(
          tx.identity.account(), session, operationCapabilities['agents.saveRuntimeProfile'],
        )
        const previous = tx.requests.find(actor.actorId, saveRuntimeProfileOperation.name, metadata.idempotency_key)
        if (previous) {
          if (previous.requestHash !== requestHash) throw new PlatformError('KEY_CONFLICT')
          return saveRuntimeProfileResultSchema.parse(JSON.parse(previous.receiptJson))
        }
        const now = clock()
        const entryId = `custom-${input.runtime}-runtime`
        const label = `自定义 ${runtimeLabels[input.runtime]} 运行配置`
        const specJson = JSON.stringify(profile)
        const digest = hash(specJson)
        const latest = tx.agents.latestCatalogVersion(entryId)
        let profileId: string
        if (latest?.digest === digest) {
          profileId = latest.id
        } else {
          profileId = newId()
          tx.agents.addCatalogVersion({
            id: profileId, entryId, kind: 'profile', label, digest, specJson,
            versionNo: (latest?.versionNo ?? 0) + 1, createdBy: actor.actorId, createdAt: now,
          })
        }
        const result = saveRuntimeProfileResultSchema.parse({ profile_version_id: profileId })
        tx.requests.add({
          id: newId(), actorId: actor.actorId, role: actor.activeRole, operation: saveRuntimeProfileOperation.name,
          idempotencyKey: metadata.idempotency_key, requestHash, resourceId: profileId,
          receiptJson: JSON.stringify(result), acceptedAt: now,
        })
        return result
      })
    },
  }
}

export type AgentRuntimeCatalogOperations = ReturnType<typeof createAgentRuntimeCatalogOperations>

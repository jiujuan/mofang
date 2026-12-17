// Built-in Codex Agent preset: publishes the Codex runtime profile and shared model selection policy.
import { codexProfileSchema, modelSelectionPolicySchema, piDeliverySpecSchema } from '@mofang/contracts/internal'
import type { RunTransaction } from '../dependencies.js'
import { authorizeLocalSession, type LocalSession } from '../identity/local-identity.js'
import { PlatformError } from '../application/platform-error.js'
import { defaultPresetPolicy } from './pi-preset.js'

export const codexAgentId = 'codex'
const profileEntryId = 'codex-app-server'
const policyEntryId = 'codex-model-selection'

const profile = codexProfileSchema.parse({
  schema_version: 1, runtime: 'codex', gateway: 'magpie', supports_interrupt: true,
  approval_mode: 'none', allowed_tools: [], network: 'gateway_only', execution_timeout_ms: 300_000,
})
const deliveries = piDeliverySpecSchema.parse([{ key: 'result', name: 'result.md', required: true }])

export function initializeCodexPreset(
  deps: { transaction: RunTransaction; clock(): number; newId(): string; hash(content: string): string },
  session: LocalSession,
  input: unknown = defaultPresetPolicy,
) {
  const policy = modelSelectionPolicySchema.parse(input)
  const profileJson = JSON.stringify(profile)
  const policyJson = JSON.stringify(policy)
  const deliverySpecJson = JSON.stringify(deliveries)
  const specJson = JSON.stringify({ schema_version: 1, runtime: 'codex' })
  const name = 'Codex'
  return deps.transaction(({ identity, agents }) => {
    const actor = authorizeLocalSession(identity.account(), session, 'Admin')
    if (!actor) throw new PlatformError('ACCESS_DENIED')
    const now = deps.clock()
    const agent = agents.ensurePreset(codexAgentId, actor.actorId, now)
    const publishCatalog = (entryId: string, kind: 'profile' | 'model', label: string, content: string) => {
      const digest = deps.hash(content)
      const latest = agents.latestCatalogVersion(entryId)
      if (latest?.digest === digest) return latest.id
      const id = deps.newId()
      agents.addCatalogVersion({
        id, entryId, kind, label, digest, specJson: content,
        versionNo: (latest?.versionNo ?? 0) + 1, createdBy: actor.actorId, createdAt: now,
      })
      return id
    }
    const profileId = publishCatalog(profileEntryId, 'profile', 'Codex App Server', profileJson)
    const policyId = publishCatalog(policyEntryId, 'model', 'Codex Model Selection', policyJson)
    const digest = deps.hash(JSON.stringify([name, specJson, deliverySpecJson, profileId, policyId]))
    if (agent.published?.digest === digest) return agent.published.id
    const id = deps.newId()
    agents.publish({
      id, agentId: codexAgentId, name, specJson, deliverySpecJson, digest, versionNo: (agent.published?.versionNo ?? 0) + 1,
      publishedBy: actor.actorId, publishedAt: now, profileId, policyId,
    })
    return id
  })
}

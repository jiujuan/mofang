import { modelSelectionPolicySchema, piDeliverySpecSchema, piProfileSchema } from '@mofang/contracts/internal'
import type { RunTransaction } from '../dependencies.js'
import { authorizeHeldRole, type LocalSession } from '../identity/local-identity.js'
import { PlatformError } from '../application/platform-error.js'

export const piAgentId = 'pi'
const profileEntryId = 'pi-rpc'
const policyEntryId = 'pi-model-selection'

export const defaultPresetPolicy = {
  schema_version: 1,
  default_binding_id: 'deepseek-v4-1-flash',
  candidates: [
    { id: 'deepseek-v4-1-flash', provider: 'deepseek', model: 'deepseek-flash', route: 'deepseek/deepseek-flash' },
    { id: 'deepseek-v4-flash', provider: 'deepseek', model: 'deepseek-v4-flash', route: 'deepseek/deepseek-v4-flash' },
    { id: 'deepseek-v4-pro', provider: 'deepseek', model: 'deepseek-v4-pro', route: 'deepseek/deepseek-v4-pro' },
    { id: 'deepseek-v4-pro-1m', provider: 'deepseek', model: 'deepseek-v4-pro[1M]', route: 'deepseek/deepseek-v4-pro[1M]' },
    { id: 'agnes-cn-25-flash', provider: 'agnes-cn', model: 'agnes-2.5-flash', route: 'agnes-cn/agnes-2.5-flash' },
    { id: 'agnes-cn-30-flash', provider: 'agnes-cn', model: 'agnes-3.0-flash', route: 'agnes-cn/agnes-3.0-flash' },
    { id: 'agnes-30-flash', provider: 'agnes', model: 'agnes-3.0-flash', route: 'agnes/agnes-3.0-flash' },
  ],
}

const profile = piProfileSchema.parse({
  schema_version: 1, runtime: 'pi', gateway: 'magpie', supports_interrupt: true,
  approval_mode: 'none', allowed_tools: [], network: 'gateway_only', execution_timeout_ms: 300_000,
})
const deliveries = piDeliverySpecSchema.parse([{ key: 'result', name: 'result.md', required: true }])

export function initializePiPreset(
  deps: { transaction: RunTransaction; clock(): number; newId(): string; hash(content: string): string },
  session: LocalSession,
  input: unknown = defaultPresetPolicy,
) {
  const policy = modelSelectionPolicySchema.parse(input)
  const profileJson = JSON.stringify(profile)
  const policyJson = JSON.stringify(policy)
  const deliverySpecJson = JSON.stringify(deliveries)
  const specJson = JSON.stringify({ schema_version: 1, runtime: 'pi' })
  const name = 'Pi'
  return deps.transaction(({ identity, agents }) => {
    // Built-in presets are provisioned for an account that holds Admin; the active role may still be Member.
    const actor = authorizeHeldRole(identity.account(), session, 'Admin')
    if (!actor) throw new PlatformError('ACCESS_DENIED')
    const now = deps.clock()
    const agent = agents.ensurePreset(piAgentId, actor.actorId, now)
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
    const profileId = publishCatalog(profileEntryId, 'profile', 'Pi RPC', profileJson)
    const policyId = publishCatalog(policyEntryId, 'model', 'Pi Model Selection', policyJson)
    const digest = deps.hash(JSON.stringify([name, specJson, deliverySpecJson, profileId, policyId]))
    if (agent.published?.digest === digest) return agent.published.id
    const id = deps.newId()
    agents.publish({
      id, agentId: piAgentId, name, specJson, deliverySpecJson, digest, versionNo: (agent.published?.versionNo ?? 0) + 1,
      publishedBy: actor.actorId, publishedAt: now, profileId, policyId,
    })
    return id
  })
}

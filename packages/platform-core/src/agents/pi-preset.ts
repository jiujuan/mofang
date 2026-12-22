import { modelSelectionPolicySchema, piDeliverySpecSchema, piProfileSchema } from '@mofang/contracts/internal'
import type { LocalTransaction, ServiceDependencies } from '../dependencies.js'
import { ensureInitialToolCatalog, parseToolCatalogRecord } from '../governance/tool-catalog.js'
import { authorizeHeldRole, type LocalSession } from '../identity/local-identity.js'
import { PlatformError, type PlatformFieldError } from '../kernel/errors.js'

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

// scheduler.requiresWorkspaceWrite treats shell_command as needing workspace_write; binding shell.exec
// here would fail every task while workspaceWriteEnabled is off. Keep the default preset read-only and
// let the Pi tool guard fail closed on bash until controlled writes are enabled.
const profile = piProfileSchema.parse({
  schema_version: 1, runtime: 'pi', gateway: 'magpie', supports_interrupt: true,
  approval_mode: 'none', allowed_tools: ['fs.read'],
  network: 'gateway_only', execution_timeout_ms: 300_000,
})
const deliveries = piDeliverySpecSchema.parse([{ key: 'result', name: 'result.md', required: true }])

function resolveToolBindings(tx: LocalTransaction, allowedTools: readonly string[]) {
  const errors: PlatformFieldError[] = []
  const bindings: { toolId: string; catalogVersionId: string }[] = []
  allowedTools.forEach((toolId, index) => {
    const field = `profile.allowed_tools.${index}`
    const record = tx.tools.findLatestTool(toolId)
    if (!record) {
      errors.push({ field, code: 'tool_not_registered' })
      return
    }
    if (record.status !== 'enabled') {
      errors.push({ field, code: 'tool_disabled' })
      return
    }
    try {
      if (parseToolCatalogRecord(record).tool_id !== toolId) errors.push({ field, code: 'invalid_tool_catalog' })
      else bindings.push({ toolId, catalogVersionId: record.catalogVersionId })
    } catch {
      errors.push({ field, code: 'invalid_tool_catalog' })
    }
  })
  if (errors.length > 0) throw new PlatformError('INVALID_AGENT_RELEASE', errors)
  return bindings
}

export function initializePiPreset(
  deps: ServiceDependencies,
  session: LocalSession,
  input: unknown = defaultPresetPolicy,
) {
  const policy = modelSelectionPolicySchema.parse(input)
  const profileJson = JSON.stringify(profile)
  const policyJson = JSON.stringify(policy)
  const deliverySpecJson = JSON.stringify(deliveries)
  const specJson = JSON.stringify({ schema_version: 1, runtime: 'pi' })
  const name = 'Pi'
  return deps.transaction(tx => {
    const { identity, agents } = tx
    // Built-in presets are provisioned for an account that holds Admin; the active role may still be Member.
    const actor = authorizeHeldRole(identity.account(), session, 'Admin')
    if (!actor) throw new PlatformError('ACCESS_DENIED')
    // A preset with allowed tools must publish catalog bindings in the same transaction.
    ensureInitialToolCatalog(tx, actor.actorId, deps)
    const toolBindings = resolveToolBindings(tx, profile.allowed_tools)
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
    const digest = deps.hash(JSON.stringify([name, specJson, deliverySpecJson, profileId, policyId, toolBindings]))
    if (agent.published?.digest === digest) return agent.published.id
    const id = deps.newId()
    agents.publish({
      id, agentId: piAgentId, name, specJson, deliverySpecJson, digest, versionNo: (agent.published?.versionNo ?? 0) + 1,
      publishedBy: actor.actorId, publishedAt: now, profileId, policyId, toolBindings,
    })
    return id
  })
}

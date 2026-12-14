import { modelSelectionPolicySchema, piDeliverySpecSchema, piProfileSchema, type PiCatalogProbe } from '@mofang/contracts/internal'
import type { agentRunSummaryOperation, AgentRunSummary, listAgentsOperation, ModelAccess, ModelCandidate,
  OperationInput, OperationOutput } from '@mofang/contracts/public'
import { piAgentId } from '../agents/pi-preset.js'
import { classifyModelFailure, restrictionForRoute, restrictionFromFailure,
  type ModelFailureEvidence, type ModelRestriction } from '../catalog/model-access.js'
import type { LocalTransaction, RunTransaction } from '../dependencies.js'
import { authorizeLocalSession, type LocalSession } from '../identity/local-identity.js'
import { PlatformError } from './platform-error.js'

export const workerUnavailable: PiCatalogProbe = {
  runtime: { status: 'unavailable' }, gateway: { status: 'unavailable', reason: 'worker_unavailable' },
}

interface BindingSelection {
  agent_id: string
  agent_version_id: string
  model_binding_id: string
}

export interface ResolvedPiBinding extends BindingSelection {
  runtime: 'pi'
  runtime_profile_id: string
  model_policy_id: string
  provider: string
  model: string
  route: string
}

export class ModelAccessError extends PlatformError {
  constructor(readonly access: ModelAccess) {
    super('MODEL_ACCESS_RESTRICTED')
  }
}

function unavailable(reason: Extract<ModelAccess, { state: 'unavailable' }>['reason'], scope: 'route' | 'gateway' = 'route'): ModelAccess {
  return { state: 'unavailable', reason, scope, cooldown_until: null }
}

export function createPiCatalog(deps: {
  transaction: RunTransaction
  clock(): number
  hash(content: string): string
  probe(): Promise<PiCatalogProbe>
}) {
  let pending: Promise<PiCatalogProbe> | undefined
  let cache: { values: PiCatalogProbe; expires: number } | undefined
  const verifiedRoutes = new Map<string, number>()

  function probe(refresh: boolean) {
    if (pending) return pending
    if (!refresh && cache && deps.clock() < cache.expires) return Promise.resolve(cache.values)
    pending = Promise.resolve().then(deps.probe).catch(() => workerUnavailable).then(values => {
      cache = values === workerUnavailable ? undefined : { values, expires: deps.clock() + 60_000 }
      return values
    }).finally(() => { pending = undefined })
    return pending
  }

  function forMember<Result>(session: LocalSession, run: (tx: LocalTransaction, actorId: string) =>
    Result & (Result extends PromiseLike<unknown> ? never : unknown),
  ) {
    return deps.transaction<Result>(tx => {
      const actor = authorizeLocalSession(tx.identity.account(), session)
      if (!actor) throw new PlatformError('SESSION_EXPIRED')
      return run(tx, actor.actorId)
    })
  }

  function getRelease(tx: LocalTransaction, actorId: string, agentId: string, pinnedVersionId?: string) {
    const release = agentId === piAgentId ? tx.agents.findRelease(agentId, actorId, pinnedVersionId) : undefined
    if (!release) throw new PlatformError('RESOURCE_NOT_FOUND')
    return release
  }

  function describe(release: ReturnType<typeof getRelease>) {
    const policy = modelSelectionPolicySchema.parse(JSON.parse(release.policyJson))
    const publicId = (id: string) => 'pi-' + deps.hash(JSON.stringify([release.id, id]))
    return {
      candidates: policy.candidates.map(candidate => ({
        model_binding_id: publicId(candidate.id),
        selection: {
          provider: candidate.provider, provider_label: candidate.provider, model: candidate.model,
          model_label: { 'agnes-2.5-flash': 'Agnes 2.5 Flash', 'agnes-3.0-flash': 'Agnes 3.0 Flash' }[candidate.model] ?? candidate.model,
          route: candidate.route,
        },
      })),
      defaultId: policy.default_binding_id ? publicId(policy.default_binding_id) : null,
    }
  }

  function routeAccess(route: string, environment: PiCatalogProbe, restrictions: ModelRestriction[], now: number): ModelAccess {
    if (environment.gateway.status !== 'ready') return unavailable('gateway_unavailable', 'gateway')
    const visible = environment.gateway.routes.find(entry => entry.route === route)
    if (!visible) return unavailable('model_unavailable')
    if (environment.runtime.status !== 'ready') return unavailable('runtime_incompatible')
    if (visible.routing !== 'exact') return unavailable(visible.routing === 'unsafe' ? 'routing_unsafe' : 'routing_unverified')
    return restrictionForRoute(route, restrictions) ?? {
      state: 'available', verification: (verifiedRoutes.get(route) ?? 0) > now ? 'inference_verified' : 'catalog_only',
    }
  }

  function binding(tx: LocalTransaction, actorId: string, input: BindingSelection, pinned: boolean): ResolvedPiBinding {
    const release = getRelease(tx, actorId, input.agent_id, pinned ? input.agent_version_id : undefined)
    if (release.id !== input.agent_version_id) throw new PlatformError('VERSION_CHANGED')
    const candidate = describe(release).candidates.find(entry => entry.model_binding_id === input.model_binding_id)
    if (!candidate) throw new PlatformError('INVALID_MODEL_BINDING')
    piProfileSchema.parse(JSON.parse(release.profileJson))
    const { route, provider, model } = candidate.selection
    return {
      agent_id: input.agent_id, agent_version_id: release.id, model_binding_id: candidate.model_binding_id,
      runtime: 'pi', runtime_profile_id: release.profileId, model_policy_id: release.policyId, provider, model, route,
    }
  }

  function assertAvailable(tx: LocalTransaction, route: string, environment: PiCatalogProbe) {
    const now = deps.clock()
    const access = routeAccess(route, environment, tx.modelRestrictions.active(now), now)
    if (access.state !== 'available') throw new ModelAccessError(access)
  }

  return {
    listAgents(session: LocalSession, input: OperationInput<typeof listAgentsOperation>): OperationOutput<typeof listAgentsOperation> {
      return forMember(session, (tx, actorId) => {
        const published = tx.agents.findRelease(piAgentId, actorId)
        if (input.cursor && (input.cursor !== piAgentId || !published)) throw new PlatformError('INVALID_CURSOR')
        return { items: published && !input.cursor
          ? [{ agent_id: piAgentId, agent_version_id: published.id, label: published.name }] : [], next_cursor: null }
      })
    },
    async getAgentRunSummary(session: LocalSession, input: OperationInput<typeof agentRunSummaryOperation>): Promise<AgentRunSummary> {
      forMember(session, (tx, actorId) => getRelease(tx, actorId, input.agent_id))
      const snapshot = await probe(input.refresh === true)
      return forMember(session, (tx, actorId) => {
        const release = getRelease(tx, actorId, input.agent_id)
        const { candidates, defaultId } = describe(release)
        const now = deps.clock()
        const restrictions = tx.modelRestrictions.active(now)
        const visible = new Set(snapshot.gateway.status === 'ready' ? snapshot.gateway.routes.map(entry => entry.route) : [])
        const models: ModelCandidate[] = candidates.filter(entry => visible.has(entry.selection.route)).map(entry => ({
          ...entry, access: routeAccess(entry.selection.route, snapshot, restrictions, now),
        }))
        const providers = new Map<string, { provider: string; label: string; model_binding_ids: string[] }>()
        for (const { model_binding_id, selection: { provider, provider_label } } of models) {
          const group = providers.get(provider) ?? { provider, label: provider_label, model_binding_ids: [] }
          group.model_binding_ids.push(model_binding_id)
          providers.set(provider, group)
        }
        const profile = piProfileSchema.parse(JSON.parse(release.profileJson))
        return {
          agent_id: piAgentId, agent_version_id: release.id, label: release.name, runtime: profile.runtime,
          capabilities: {
            supports_interrupt: profile.supports_interrupt, approval_mode: profile.approval_mode,
            allowed_tools: profile.allowed_tools, network: profile.network, execution_timeout_ms: profile.execution_timeout_ms,
          },
          model_candidates: models, providers: [...providers.values()],
          default_model_binding_id: models.some(entry => entry.model_binding_id === defaultId && entry.access.state === 'available') ? defaultId : null,
          required_deliveries: piDeliverySpecSchema.parse(JSON.parse(release.deliverySpecJson)).map(({ key, name }) => ({ key, name })),
          environment: { runtime: snapshot.runtime.status, gateway: snapshot.gateway.status,
            ...('reason' in snapshot.gateway ? { gateway_reason: snapshot.gateway.reason } : {}) },
        }
      })
    },
    async resolveBinding(session: LocalSession, input: BindingSelection): Promise<ResolvedPiBinding> {
      forMember(session, (tx, actorId) => binding(tx, actorId, input, false))
      const snapshot = await probe(true)
      return forMember(session, (tx, actorId) => {
        const resolved = binding(tx, actorId, input, false)
        assertAvailable(tx, resolved.route, snapshot)
        return resolved
      })
    },
    async recheckPinnedBinding(session: LocalSession, pinned: ResolvedPiBinding): Promise<ResolvedPiBinding> {
      const resolve = (tx: LocalTransaction, actorId: string) => {
        const resolved = binding(tx, actorId, pinned, true)
        if (resolved.route !== pinned.route || resolved.provider !== pinned.provider || resolved.model !== pinned.model ||
            resolved.runtime !== pinned.runtime || resolved.runtime_profile_id !== pinned.runtime_profile_id ||
            resolved.model_policy_id !== pinned.model_policy_id) throw new PlatformError('INVALID_MODEL_BINDING')
        return resolved
      }
      forMember(session, resolve)
      const snapshot = await probe(true)
      return forMember(session, (tx, actorId) => {
        const resolved = resolve(tx, actorId)
        assertAvailable(tx, resolved.route, snapshot)
        return resolved
      })
    },
    recordAccessFailure(route: string, evidence: ModelFailureEvidence) {
      verifiedRoutes.delete(route)
      deps.transaction(({ modelRestrictions }) => {
        const now = deps.clock()
        const restriction = restrictionFromFailure(route, evidence, now)
        if (restriction) {
          modelRestrictions.active(now)
          modelRestrictions.save(restriction)
        }
      })
      return classifyModelFailure(evidence)
    },
    // Only a trusted successful execution with a verified actual route can call this hook.
    recordVerifiedAccess(route: string) {
      deps.transaction(({ modelRestrictions }) => modelRestrictions.removeRoute(route))
      verifiedRoutes.set(route, deps.clock() + 60_000)
    },
  }
}

export type PiCatalog = ReturnType<typeof createPiCatalog>

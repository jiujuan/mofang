import {
  TOOL_POLICY_RULES_VERSION, toolPolicySnapshotSchema,
  type PiCatalogProbe, type ModelSelectionPolicy, type RuntimeKind, type ToolPolicySnapshot,
} from '@mofang/contracts/internal'
import type { agentRunSummaryOperation, AgentRunSummary, ApprovalLevel, listAgentsOperation, ModelAccess,
  ModelCandidate, OperationInput, OperationOutput, QueueWait } from '@mofang/contracts/public'
import { parseStoredRelease } from '../agents/agent-release.js'
import { parseToolCatalogRecord } from '../governance/tool-catalog.js'
import { modelLabel, providerLabel } from '../agents/model-labels.js'
import { runtimeProbeFor, runtimeReadyForExecution } from '../catalog/runtime-compatibility.js'
import { restrictionForRoute } from '../catalog/model-access.js'
import type { LocalTransaction, ServiceDependencies } from '../dependencies.js'
import { authorizeLocalSession, type LocalSession } from '../identity/local-identity.js'
import { PlatformError } from '../kernel/errors.js'
import { operationCapabilities } from '../identity/capabilities.js'
import { isBuiltinAgent } from '../agents/agent-policy.js'
import { createMemberAccess } from './member-access.js'
import { createAgentDraftOperations } from './agent-drafts.js'
import { createAgentStatusOperations } from './agent-status.js'
import { createAgentReleaseOperations } from './publish-agent.js'
import { createAgentRuntimeCatalogOperations } from './runtime-catalog.js'

export const workerUnavailable: PiCatalogProbe = {
  runtime: { status: 'unavailable' }, gateway: { status: 'unavailable', reason: 'worker_unavailable' },
}

interface BindingSelection {
  agent_id: string
  agent_version_id: string
  model_binding_id?: string | undefined
  approval_level?: ApprovalLevel | undefined
}

export interface ResolvedPiBinding extends BindingSelection {
  model_binding_id: string
  runtime: RuntimeKind
  runtime_profile_id: string
  model_policy_id: string
  provider: string
  model: string
  route: string
}

export class ModelAccessError extends PlatformError {
  readonly access: ModelAccess

  constructor(access: ModelAccess) {
    super('MODEL_ACCESS_RESTRICTED')
    this.access = access
  }
}

function unavailable(reason: Extract<ModelAccess, { state: 'unavailable' }>['reason'], scope: 'route' | 'gateway' = 'route'): ModelAccess {
  return { state: 'unavailable', reason, scope, cooldown_until: null }
}

// A rate or quota restriction with a known deadline becomes a queue wait; other access errors fail the check.
function cooldownOf(error: unknown): QueueWait | undefined {
  if (!(error instanceof ModelAccessError) || error.access.state === 'available') return
  const { reason, scope, cooldown_until } = error.access
  if ((reason === 'rate_limited' || reason === 'quota_exhausted') && cooldown_until) return { reason, scope, cooldown_until }
}

function failedBindingCheck(error: unknown) {
  const wait = cooldownOf(error)
  return wait ? { ok: false as const, error, wait } : { ok: false as const, error }
}

export interface PiCatalogDeps extends ServiceDependencies {
  probe(): Promise<PiCatalogProbe>
}

export function createPiCatalog(deps: PiCatalogDeps) {
  let pending: Promise<PiCatalogProbe> | undefined
  let cache: { values: PiCatalogProbe; expires: number } | undefined
  const { forMember } = createMemberAccess(deps, operationCapabilities['agents.list'])

  function probe(refresh: boolean) {
    if (pending) return pending
    if (!refresh && cache && deps.clock() < cache.expires) return Promise.resolve(cache.values)
    pending = Promise.resolve().then(deps.probe).catch(() => workerUnavailable).then(values => {
      cache = values === workerUnavailable ? undefined : { values, expires: deps.clock() + 60_000 }
      return values
    }).finally(() => { pending = undefined })
    return pending
  }

  // Binding checks also run from background scheduling after the user may have switched active roles.
  function withSession<Result>(session: LocalSession, run: (tx: LocalTransaction, actorId: string) =>
    Result & (Result extends PromiseLike<unknown> ? never : unknown),
  ) {
    return deps.transaction<Result>(tx => {
      const actor = authorizeLocalSession(tx.identity.account(), session)
      if (!actor) throw new PlatformError('SESSION_EXPIRED')
      return run(tx, actor.actorId)
    })
  }

  function getRelease(tx: LocalTransaction, actorId: string, agentId: string, pinnedVersionId?: string) {
    if (pinnedVersionId === undefined) {
      const agent = tx.agents.findAgent(agentId)
      if (!agent || agent.ownerId !== actorId) throw new PlatformError('RESOURCE_NOT_FOUND')
      if (agent.status === 'disabled') throw new PlatformError('AGENT_DISABLED')
      if (agent.status !== 'active' || agent.currentVersionId === null) throw new PlatformError('RESOURCE_NOT_FOUND')
    } else {
      const agent = tx.agents.findAgent(agentId)
      if (!agent || agent.ownerId !== actorId) throw new PlatformError('RESOURCE_NOT_FOUND')
    }
    const release = tx.agents.findRelease(agentId, actorId, pinnedVersionId)
    if (!release) throw new PlatformError('RESOURCE_NOT_FOUND')
    return release
  }

  function profileRuntimeOf(tx: LocalTransaction, versionId: string | null): string | null {
    if (versionId === null) return null
    const record = tx.agents.findCatalogVersion(versionId)
    if (!record || record.kind !== 'profile') return null
    try {
      const raw = JSON.parse(record.specJson) as { runtime?: unknown }
      return typeof raw.runtime === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(raw.runtime)
        ? raw.runtime : null
    } catch {
      return null
    }
  }

  function releaseRuntimeOf(record: { specJson: string }): string | null {
    try {
      const raw = JSON.parse(record.specJson) as { runtime?: unknown }
      return typeof raw.runtime === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(raw.runtime)
        ? raw.runtime : null
    } catch {
      return null
    }
  }

  function describe(releaseId: string, policy: ModelSelectionPolicy) {
    const publicId = (id: string) => 'pi-' + deps.hash(JSON.stringify([releaseId, id]))
    return {
      candidates: policy.candidates.map(candidate => ({
        model_binding_id: publicId(candidate.id),
        selection: {
          provider: candidate.provider,
          provider_label: providerLabel(candidate.provider),
          model: candidate.model,
          model_label: modelLabel(candidate.model),
          route: candidate.route,
        },
      })),
      defaultId: policy.default_binding_id ? publicId(policy.default_binding_id) : null,
    }
  }

  function routeAccess(runtime: RuntimeKind, route: string, environment: PiCatalogProbe,
    restriction?: ModelAccess): ModelAccess {
    if (environment.gateway.status !== 'ready') return unavailable('gateway_unavailable', 'gateway')
    const visible = environment.gateway.routes.find(entry => entry.route === route)
    if (!visible) return unavailable('model_unavailable')
    if (!runtimeReadyForExecution(runtime, runtimeProbeFor(environment, runtime))) {
      return unavailable('runtime_incompatible')
    }
    if (visible.routing !== 'exact') return unavailable(visible.routing === 'unsafe' ? 'routing_unsafe' : 'routing_unverified')
    return restriction ?? { state: 'available', verification: 'catalog_only' }
  }

  function toolPolicyFor(tx: LocalTransaction, releaseId: string, profile: ReturnType<typeof parseStoredRelease>['profile'],
    approvalLevel: ApprovalLevel = 'auto'): ToolPolicySnapshot {
    const bound = new Map(tx.tools.listBound(releaseId).map(record => [record.toolId, record]))
    const resolved = profile.allowed_tools.map(toolId => {
      const record = bound.get(toolId)
      if (!record) {
        throw new PlatformError('INVALID_AGENT_RELEASE', [{ field: 'profile.allowed_tools', code: 'tool_binding_missing' }])
      }
      try {
        const spec = parseToolCatalogRecord(record)
        return {
          binding: {
            catalog_version_id: record.catalogVersionId,
            tool_id: toolId,
            version: record.versionNo,
            status: 'enabled' as const,
            name: record.name,
            risk_level: spec.risk_level,
            rules: spec.rules,
          },
          rulesVersion: spec.policy_rules_version,
        }
      } catch {
        throw new PlatformError('INVALID_AGENT_RELEASE', [{ field: 'profile.allowed_tools', code: 'invalid_tool_catalog' }])
      }
    })
    const parsed = toolPolicySnapshotSchema.safeParse({
      schema_version: 1,
      policy_rules_version: Math.max(TOOL_POLICY_RULES_VERSION, ...resolved.map(tool => tool.rulesVersion)),
      allowed_tools: [...profile.allowed_tools],
      approval_mode: profile.approval_mode,
      approval_level: approvalLevel,
      tools: resolved.map(tool => tool.binding),
    })
    if (!parsed.success) {
      throw new PlatformError('INVALID_AGENT_RELEASE', [{ field: 'profile.allowed_tools', code: 'invalid_tool_policy' }])
    }
    return parsed.data
  }

  function binding(tx: LocalTransaction, actorId: string, input: BindingSelection, pinned: boolean) {
    const release = getRelease(tx, actorId, input.agent_id, pinned ? input.agent_version_id : undefined)
    if (release.id !== input.agent_version_id) {
      throw new PlatformError('VERSION_CHANGED', [{ field: 'expected_agent_version_id', code: 'stale_version' }])
    }
    const parsed = parseStoredRelease(release)
    const { candidates, defaultId } = describe(release.id, parsed.modelPolicy)
    const id = input.model_binding_id ?? (candidates.length === 1 ? defaultId : null)
    const candidate = candidates.find(entry => entry.model_binding_id === id)
    if (!candidate) {
      throw new PlatformError('INVALID_MODEL_BINDING', [{ field: 'model_binding_id', code: 'not_in_release_policy' }])
    }
    const { route, provider, model } = candidate.selection
    const resolved: ResolvedPiBinding = {
      agent_id: input.agent_id, agent_version_id: release.id, model_binding_id: candidate.model_binding_id,
      runtime: parsed.profile.runtime, runtime_profile_id: release.profileId, model_policy_id: release.policyId,
      provider, model, route,
    }
    return {
      resolved, profile: parsed.profile, selection: candidate.selection,
      deliveries: parsed.deliveries, modelPolicy: parsed.modelPolicy,
      toolPolicy: toolPolicyFor(tx, release.id, parsed.profile, input.approval_level ?? 'auto'),
    }
  }

  function assertAvailable(tx: LocalTransaction, runtime: RuntimeKind, route: string, environment: PiCatalogProbe) {
    const now = deps.clock()
    // A failed catalog probe cannot erase a known access restriction or its deadline.
    const restriction = restrictionForRoute(route, tx.modelRestrictions.active(now))
    const access = restriction ?? routeAccess(runtime, route, environment)
    if (access.state !== 'available') throw new ModelAccessError(access)
    return access
  }

  function pinnedBinding(tx: LocalTransaction, actorId: string, pinned: ResolvedPiBinding) {
    const configured = binding(tx, actorId, pinned, true)
    const { resolved } = configured
    if (resolved.route !== pinned.route || resolved.provider !== pinned.provider || resolved.model !== pinned.model ||
        resolved.runtime !== pinned.runtime || resolved.runtime_profile_id !== pinned.runtime_profile_id ||
        resolved.model_policy_id !== pinned.model_policy_id) {
      throw new PlatformError('INVALID_MODEL_BINDING', [{ field: 'model_binding_id', code: 'binding_changed' }])
    }
    return configured
  }

  function continuationBinding(tx: LocalTransaction, actorId: string, pinned: ResolvedPiBinding) {
    const agent = tx.agents.findAgent(pinned.agent_id)
    if (!agent || agent.ownerId !== actorId) throw new PlatformError('RESOURCE_NOT_FOUND')
    if (agent.status !== 'active' && agent.status !== 'disabled') throw new PlatformError('RESOURCE_NOT_FOUND')
    if (agent.currentVersionId !== pinned.agent_version_id) {
      throw new PlatformError('VERSION_CHANGED', [{ field: 'expected_agent_version_id', code: 'stale_version' }])
    }
    return binding(tx, actorId, pinned, true)
  }

  async function prepareBindingCheck(
    session: LocalSession,
    resolveBinding: (tx: LocalTransaction, actorId: string) => ReturnType<typeof binding>,
  ) {
    const resolve = (tx: LocalTransaction) => {
      const actor = authorizeLocalSession(tx.identity.account(), session)
      if (!actor) throw new PlatformError('SESSION_EXPIRED')
      return resolveBinding(tx, actor.actorId)
    }
    try {
      withSession(session, resolve)
    } catch (error) {
      return failedBindingCheck(error)
    }
    const snapshot = await probe(true)
    const checkedAt = deps.clock()
    return {
      ok: true as const,
      verify(tx: LocalTransaction) {
        try {
          const configured = resolve(tx)
          if (deps.clock() >= checkedAt + 60_000) throw new PlatformError('PLATFORM_UNAVAILABLE')
          const access = assertAvailable(tx, configured.resolved.runtime, configured.resolved.route, snapshot)
          return {
            ok: true as const,
            value: { ...configured,
              environment: { runtime: snapshot.runtime, gateway: snapshot.gateway.status, verification: access.verification } },
          }
        } catch (error) {
          return failedBindingCheck(error)
        }
      },
    }
  }

  function resolvePrepared(
    session: LocalSession,
    check: Awaited<ReturnType<typeof prepareBindingCheck>>,
  ): ResolvedPiBinding {
    if (!check.ok) throw check.error
    return withSession(session, tx => {
      const verified = check.verify(tx)
      if (!verified.ok) throw verified.error
      return verified.value.resolved
    })
  }

  const releases = createAgentReleaseOperations(deps)
  const drafts = createAgentDraftOperations(deps)
  const status = createAgentStatusOperations(deps)
  const runtimeCatalog = createAgentRuntimeCatalogOperations(deps)
  return {
    publishAgent: releases.publishAgent,
    getAgent: releases.getAgent,
    listAgentVersions: releases.listAgentVersions,
    saveDraft: drafts.saveDraft,
    discardDraft: drafts.discardDraft,
    disableAgent: status.disableAgent,
    enableAgent: status.enableAgent,
    runtimeOptions: runtimeCatalog.runtimeOptions,
    saveRuntimeProfile: runtimeCatalog.saveRuntimeProfile,
    listAgents(session: LocalSession, input: OperationInput<typeof listAgentsOperation>): OperationOutput<typeof listAgentsOperation> {
      return forMember(session, (tx, actorId) => {
        let after: ReturnType<LocalTransaction['agents']['findAgent']>
        if (input.cursor) {
          after = tx.agents.findAgent(input.cursor)
          if (!after || after.ownerId !== actorId) throw new PlatformError('INVALID_CURSOR')
        }
        const limit = input.limit ?? 30
        const rows = tx.agents.listOwnedAgents(actorId, after, limit + 1, input.status)
        const page = rows.slice(0, limit)
        return {
          items: page.map(row => {
            const draftRecord = tx.agents.findDraftByAgent(row.id)
            const draft = draftRecord && draftRecord.ownerId === actorId ? draftRecord : undefined
            const release = row.currentVersionId === null
              ? undefined
              : tx.agents.findRelease(row.id, actorId, row.currentVersionId)
            const releaseRuntime = release ? releaseRuntimeOf(release) : null
            const draftRuntime = draft ? profileRuntimeOf(tx, draft.profileVersionId) : null
            const updatedAt = Math.max(row.createdAt, release?.publishedAt ?? 0, draft?.updatedAt ?? 0)
            return {
              agent_id: row.id,
              agent_version_id: release?.id ?? null,
              label: release?.name || draft?.name || '',
              status: row.status as 'draft' | 'active' | 'disabled',
              builtin: isBuiltinAgent(row.id),
              version_no: release?.versionNo ?? null,
              has_draft: draft !== undefined,
              responsibility: draft ? draft.responsibility : release?.responsibility ?? '',
              runtime: draftRuntime ?? releaseRuntime,
              revision: row.revision,
              updated_at: new Date(updatedAt).toISOString(),
            }
          }),
          next_cursor: rows.length > limit ? page.at(-1)!.id : null,
        }
      })
    },
    async getAgentRunSummary(session: LocalSession, input: OperationInput<typeof agentRunSummaryOperation>): Promise<AgentRunSummary> {
      forMember(session, (tx, actorId) => getRelease(tx, actorId, input.agent_id))
      const snapshot = await probe(input.refresh === true)
      return forMember(session, (tx, actorId) => {
        const release = getRelease(tx, actorId, input.agent_id)
        const parsed = parseStoredRelease(release)
        const { candidates, defaultId } = describe(release.id, parsed.modelPolicy)
        const now = deps.clock()
        const profile = parsed.profile
        const runtimeProbe = runtimeProbeFor(snapshot, profile.runtime)
        const restrictions = tx.modelRestrictions.active(now)
        const visible = new Set(snapshot.gateway.status === 'ready' ? snapshot.gateway.routes.map(entry => entry.route) : [])
        const models: ModelCandidate[] = candidates.filter(entry => visible.has(entry.selection.route)).map(entry => ({
          ...entry, access: routeAccess(profile.runtime, entry.selection.route, snapshot,
            restrictionForRoute(entry.selection.route, restrictions)),
        }))
        const providers = new Map<string, { provider: string; label: string; model_binding_ids: string[] }>()
        for (const { model_binding_id, selection: { provider, provider_label } } of models) {
          const group = providers.get(provider) ?? { provider, label: provider_label, model_binding_ids: [] }
          group.model_binding_ids.push(model_binding_id)
          providers.set(provider, group)
        }
        return {
          agent_id: release.agentId, agent_version_id: release.id, label: release.name, runtime: profile.runtime,
          capabilities: {
            supports_interrupt: profile.supports_interrupt, approval_mode: profile.approval_mode,
            allowed_tools: profile.allowed_tools, network: profile.network, execution_timeout_ms: profile.execution_timeout_ms,
          },
          model_candidates: models, providers: [...providers.values()],
          default_model_binding_id: models.some(entry => entry.model_binding_id === defaultId && entry.access.state === 'available') ? defaultId : null,
          required_deliveries: parsed.deliveries.map(({ key, name }) => ({ key, name })),
          environment: { runtime: runtimeProbe.status, gateway: snapshot.gateway.status,
            ...('reason' in snapshot.gateway ? { gateway_reason: snapshot.gateway.reason } : {}) },
        }
      })
    },
    async resolveBinding(session: LocalSession, input: BindingSelection): Promise<ResolvedPiBinding> {
      return resolvePrepared(session, await prepareBindingCheck(session,
        (tx, actorId) => binding(tx, actorId, input, false)))
    },
    async recheckPinnedBinding(session: LocalSession, pinned: ResolvedPiBinding): Promise<ResolvedPiBinding> {
      return resolvePrepared(session, await prepareBindingCheck(session,
        (tx, actorId) => pinnedBinding(tx, actorId, pinned)))
    },
    prepareActiveBinding: (session: LocalSession, input: BindingSelection) =>
      prepareBindingCheck(session, (tx, actorId) => binding(tx, actorId, input, false)),
    preparePinnedBinding: (session: LocalSession, pinned: ResolvedPiBinding) =>
      prepareBindingCheck(session, (tx, actorId) => pinnedBinding(tx, actorId, pinned)),
    prepareContinuationBinding: (session: LocalSession, pinned: ResolvedPiBinding) =>
      prepareBindingCheck(session, (tx, actorId) => continuationBinding(tx, actorId, pinned)),
  }
}

export type PiCatalog = ReturnType<typeof createPiCatalog>

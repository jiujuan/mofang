// Runtime overview and reprobe application service: Admin-only orchestration, idempotent receipts, audit and whitelist DTOs.
import {
  gatewayProbeSchema, modelSelectionPolicySchema, piTaskSpecSchema, runtimeEnginesProbeSchema,
  runtimeProfileSchema, runtimeProbeSchema, type PiCatalogProbe, type RuntimeKind,
} from '@mofang/contracts/internal'
import {
  commandMetadataSchema, runtimeOverviewOperation, runtimeOverviewResultSchema, runtimeReprobeOperation,
  runtimeReprobeResultSchema, type CommandMetadata, type OperationInput, type RuntimeOverviewResult,
  type RuntimeReprobeFailureCode, type RuntimeReprobeResult,
} from '@mofang/contracts/public'
import { modelLabel, providerLabel } from '../agents/model-labels.js'
import { engineOverviews, modelReferenceOf, type ModelReferenceSource } from '../catalog/runtime-health.js'
import type { LocalTransaction, ServiceDependencies } from '../dependencies.js'
import { operationCapabilities } from '../identity/capabilities.js'
import type { LocalRole } from '../identity/identity-repo.js'
import { requireLocalActor, type LocalSession } from '../identity/local-identity.js'
import { PlatformError } from '../kernel/errors.js'
import { workerUnavailable } from './pi-catalog.js'

export interface RuntimeOverviewDeps extends ServiceDependencies {
  probe(): Promise<PiCatalogProbe>
}

type ProbeOutcome =
  | { ok: true; values: PiCatalogProbe; probedAt: number }
  | { ok: false; failureCode: RuntimeReprobeFailureCode }

function failureCodeOf(error: unknown): RuntimeReprobeFailureCode {
  if (error instanceof PlatformError && (error.code === 'PLATFORM_TIMEOUT' || error.code === 'INTERNAL_ERROR')) {
    return error.code
  }
  return 'PLATFORM_UNAVAILABLE'
}

// Only a broken Host-Worker probe link counts as probe failure; engine/gateway incompatibility is a healthy probe fact.
function isWorkerLinkFailure(values: PiCatalogProbe): boolean {
  return values.gateway.status === 'unavailable' && values.gateway.reason === 'worker_unavailable'
}

function isValidProbe(values: PiCatalogProbe): boolean {
  return runtimeProbeSchema.safeParse(values.runtime).success &&
    gatewayProbeSchema.safeParse(values.gateway).success &&
    (values.engines === undefined || runtimeEnginesProbeSchema.safeParse(values.engines).success)
}

function parseJson(value: string): unknown {
  try {
    return JSON.parse(value)
  } catch {
    return undefined
  }
}

function profileRuntime(value: string): RuntimeKind | undefined {
  const parsed = runtimeProfileSchema.safeParse(parseJson(value))
  return parsed.success ? parsed.data.runtime : undefined
}

// Resolve model policy -> runtime bindings from the actor's current agent releases and drafts, never from labels.
function modelReferenceSources(tx: LocalTransaction, actorId: string): ModelReferenceSource[] {
  const entryRuntimes = new Map<string, Set<RuntimeKind>>()
  const addBinding = (policyVersionId: string | null, runtime: RuntimeKind | undefined) => {
    if (!policyVersionId || !runtime) return
    const record = tx.agents.findCatalogVersion(policyVersionId)
    if (!record || record.kind !== 'model') return
    const set = entryRuntimes.get(record.entryId) ?? new Set<RuntimeKind>()
    set.add(runtime)
    entryRuntimes.set(record.entryId, set)
  }

  for (const agent of tx.agents.listOwnedAgents(actorId, undefined, 200)) {
    if (agent.currentVersionId) {
      const release = tx.agents.findRelease(agent.id, actorId, agent.currentVersionId)
      if (release) addBinding(release.policyId, profileRuntime(release.profileJson))
    }
    const draft = tx.agents.findDraftByAgent(agent.id)
    if (draft && draft.profileVersionId && draft.modelPolicyVersionId) {
      const profile = tx.agents.findCatalogVersion(draft.profileVersionId)
      const runtime = profile ? profileRuntime(profile.specJson) : undefined
      addBinding(draft.modelPolicyVersionId, runtime)
    }
  }

  const latestByEntry = new Map<string, ReturnType<LocalTransaction['agents']['listCatalogVersions']>[number]>()
  for (const record of tx.agents.listCatalogVersions('model')) {
    const current = latestByEntry.get(record.entryId)
    if (!current || record.versionNo > current.versionNo) latestByEntry.set(record.entryId, record)
  }

  const sources = new Map<string, ModelReferenceSource>()
  for (const record of latestByEntry.values()) {
    const runtimes = entryRuntimes.get(record.entryId)
    if (!runtimes || record.entryStatus !== 'enabled') continue
    const policy = modelSelectionPolicySchema.safeParse(parseJson(record.specJson))
    if (!policy.success) continue
    for (const runtime of [...runtimes].sort()) {
      for (const candidate of policy.data.candidates) {
        sources.set(runtime + ':' + candidate.route, {
          runtime, route: candidate.route, provider: candidate.provider, model: candidate.model,
          providerLabel: providerLabel(candidate.provider), modelLabel: modelLabel(candidate.model),
        })
      }
    }
  }
  return [...sources.values()].sort((left, right) =>
    left.runtime.localeCompare(right.runtime) || left.route.localeCompare(right.route))
}

export function createRuntimeOverview(deps: RuntimeOverviewDeps) {
  const { transaction, clock, newId, hash } = deps
  const capability = operationCapabilities['runtime.overview']
  let lastGood: { values: PiCatalogProbe; probedAt: number } | undefined
  let pending: Promise<ProbeOutcome> | undefined

  function runProbe(): Promise<ProbeOutcome> {
    if (pending) return pending
    pending = Promise.resolve().then(deps.probe).then(values => {
      if (!isValidProbe(values) || isWorkerLinkFailure(values)) return { ok: false, failureCode: 'PLATFORM_UNAVAILABLE' } as const
      const probedAt = clock()
      lastGood = { values, probedAt }
      return { ok: true, values, probedAt } as const
    }).catch(error => ({ ok: false as const, failureCode: failureCodeOf(error) }))
      .finally(() => { pending = undefined })
    return pending
  }

  // Collects only diagnostic ids and runtime/route selectors from the latest owned turn specs; never reads goal bodies.
  function diagnosticIndex(tx: LocalTransaction, actorId: string) {
    const engineDiagnostics = { pi: null, codex: null, magpie: null } as Record<'pi' | 'codex' | 'magpie', string | null>
    const routeDiagnostics: Record<string, string> = {}
    for (const row of tx.tasks.listRecentOwned(actorId, undefined, 50)) {
      const spec = piTaskSpecSchema.safeParse(parseJson(row.specJson))
      if (!spec.success) continue
      const { runtime, route } = spec.data.binding
      engineDiagnostics[runtime] ??= row.task.diagnosticId
      engineDiagnostics.magpie ??= row.task.diagnosticId
      routeDiagnostics[runtime + ':' + route] ??= row.task.diagnosticId
    }
    return { engineDiagnostics, routeDiagnostics }
  }

  function buildOverview(tx: LocalTransaction, actorId: string): RuntimeOverviewResult {
    const probedAt = lastGood?.probedAt ?? null
    const snapshot = lastGood?.values ?? workerUnavailable
    const now = clock()
    const context = {
      probedAtIso: probedAt === null ? null : new Date(probedAt).toISOString(),
      restrictions: tx.modelRestrictions.active(now),
      ...diagnosticIndex(tx, actorId),
    }
    return runtimeOverviewResultSchema.parse({
      engines: engineOverviews(snapshot, context),
      models: modelReferenceSources(tx, actorId).map(source => modelReferenceOf(source, snapshot, context)).slice(0, 512),
      probed_at: context.probedAtIso,
      generated_at: new Date(now).toISOString(),
    })
  }

  function replayPrior(tx: LocalTransaction, actorId: string, idempotencyKey: string, requestHash: string) {
    const prior = tx.requests.find(actorId, runtimeReprobeOperation.name, idempotencyKey)
    if (!prior) return undefined
    if (prior.requestHash !== requestHash) throw new PlatformError('KEY_CONFLICT')
    return runtimeReprobeResultSchema.parse(JSON.parse(prior.receiptJson))
  }

  function persistReprobe(
    tx: LocalTransaction, actorId: string, role: LocalRole, key: string, requestHash: string, result: RuntimeReprobeResult,
  ): RuntimeReprobeResult {
    const now = clock()
    tx.requests.add({
      id: newId(), actorId, role, operation: runtimeReprobeOperation.name,
      idempotencyKey: key, requestHash, resourceId: 'runtime', receiptJson: JSON.stringify(result), acceptedAt: now,
    })
    tx.audit.add({
      id: newId(), actorId, role, operation: runtimeReprobeOperation.name,
      objectType: 'runtime', objectId: 'runtime', outcome: result.probe_ok ? 'succeeded' : 'failed',
      reasonCode: result.probe_ok ? 'read_only_probe' : (result.failure_code ?? 'PLATFORM_UNAVAILABLE'), createdAt: now,
    })
    return result
  }

  return {
    async overview(session: LocalSession, raw: OperationInput<typeof runtimeOverviewOperation> = {}): Promise<RuntimeOverviewResult> {
      runtimeOverviewOperation.input.parse(raw)
      // Authorize before touching the worker so non-Admin calls never trigger probes or side effects.
      transaction(tx => { requireLocalActor(tx.identity.account(), session, capability) })
      if (!lastGood) await runProbe()
      return transaction(tx => {
        const actor = requireLocalActor(tx.identity.account(), session, capability)
        return buildOverview(tx, actor.actorId)
      })
    },
    async reprobe(session: LocalSession, raw: OperationInput<typeof runtimeReprobeOperation>,
      metadata: CommandMetadata): Promise<RuntimeReprobeResult> {
      const input = runtimeReprobeOperation.input.parse(raw)
      const command = commandMetadataSchema.safeParse({ request_id: metadata.request_id, idempotency_key: metadata.idempotency_key })
      if (!command.success) throw new PlatformError('MALFORMED_REQUEST')
      const requestHash = hash(JSON.stringify([runtimeReprobeOperation.name, input]))
      const key = command.data.idempotency_key

      // A replay returns the original receipt before any probe, and non-Admin roles fail with zero writes.
      const prior = transaction(tx => {
        const actor = requireLocalActor(tx.identity.account(), session, operationCapabilities['runtime.reprobe'])
        return replayPrior(tx, actor.actorId, key, requestHash)
      })
      if (prior) return prior

      const outcome = await runProbe()

      return transaction(tx => {
        // Active role may have switched while the asynchronous probe was running.
        const actor = requireLocalActor(tx.identity.account(), session, operationCapabilities['runtime.reprobe'])
        const winner = replayPrior(tx, actor.actorId, key, requestHash)
        if (winner) return winner
        const result = runtimeReprobeResultSchema.parse({
          overview: buildOverview(tx, actor.actorId),
          probe_ok: outcome.ok,
          failure_code: outcome.ok ? null : outcome.failureCode,
        })
        return persistReprobe(tx, actor.actorId, actor.activeRole, key, requestHash, result)
      })
    },
  }
}

export type RuntimeOverviewOperations = ReturnType<typeof createRuntimeOverview>

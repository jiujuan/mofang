// Pure domain projection of engine/gateway health and model reference access; no IO, clock or storage access.
import type { PiCatalogProbe, RuntimeKind } from '@mofang/contracts/internal'
import type {
  ModelAccess, RuntimeEngineKey, RuntimeEngineOverview, RuntimeEngineStatus, RuntimeModelReference, RuntimeModelStatus,
} from '@mofang/contracts/public'
import { restrictionForRoute, routeAccess, type ModelRestriction } from './model-access.js'
import { runtimeCompatibilityIssue, runtimeProbeFor, type RuntimeProbe } from './runtime-compatibility.js'

type GatewayProbe = PiCatalogProbe['gateway']

export interface HealthProjectionContext {
  probedAtIso: string | null
  restrictions: ModelRestriction[]
  engineDiagnostics: Record<RuntimeEngineKey, string | null>
  routeDiagnostics: Record<string, string>
}

export function engineHealthOf(probe: RuntimeProbe, runtime: RuntimeKind): {
  status: RuntimeEngineStatus
  reason: string | null
} {
  if (probe.status === 'ready') {
    const issue = runtimeCompatibilityIssue(runtime, probe)
    if (!issue) return { status: 'ready', reason: null }
    if (issue === 'health_degraded' || issue.startsWith('capability_')) return { status: 'degraded', reason: issue }
    if (issue === 'health_disconnected') return { status: 'unavailable', reason: issue }
    return { status: 'incompatible', reason: issue }
  }
  if (probe.status === 'incompatible') return { status: 'incompatible', reason: 'status_incompatible' }
  if (probe.status === 'unavailable') {
    return { status: 'unavailable', reason: probe.health ? 'health_' + probe.health : 'status_unavailable' }
  }
  return { status: 'unavailable', reason: 'status_missing' }
}

export function gatewayHealthOf(gateway: GatewayProbe, gatewayAccess?: ModelAccess): {
  status: RuntimeEngineStatus
  reason: string | null
} {
  if (gateway.status === 'ready') {
    if (gatewayAccess?.state === 'cooldown') return { status: 'degraded', reason: 'gateway_cooldown' }
    if (gatewayAccess?.state === 'unavailable') return { status: 'degraded', reason: 'gateway_restricted' }
    return { status: 'ready', reason: null }
  }
  if (gateway.status === 'incompatible') return { status: 'incompatible', reason: gateway.reason }
  return { status: 'unavailable', reason: gateway.reason }
}

function gatewayAccessOf(restrictions: ModelRestriction[]): ModelAccess | undefined {
  let cooldown: ModelRestriction | undefined
  for (const item of restrictions) {
    if (item.scope !== 'gateway') continue
    if (item.reason !== 'rate_limited') {
      return { state: 'unavailable', reason: item.reason, scope: 'gateway', cooldown_until: null }
    }
    if (!cooldown || (item.until ?? Infinity) > (cooldown.until ?? Infinity)) cooldown = item
  }
  if (!cooldown || cooldown.until === null) return undefined
  return {
    state: 'cooldown', reason: 'rate_limited', scope: 'gateway', cooldown_until: new Date(cooldown.until).toISOString(),
  }
}

const runtimeImpact: Record<RuntimeKind, Record<RuntimeEngineStatus, string>> = {
  pi: {
    ready: 'Pi 引擎通过只读探测；单次任务的模型访问仍取决于路由、冷却与网关状态。',
    degraded: 'Pi 引擎部分运行能力受限；需要该能力的任务可能无法启动或交付。',
    unavailable: 'Pi 引擎当前不可用；绑定 Pi 引擎的新任务无法通过运行环境与模型检查。',
    incompatible: 'Pi 引擎版本、适配协议或兼容性与平台契约不一致；绑定 Pi 引擎的新任务会被阻止提交。',
  },
  codex: {
    ready: 'Codex 引擎通过只读探测；单次任务的模型访问仍取决于路由、冷却与网关状态。',
    degraded: 'Codex 引擎部分运行能力受限；需要该能力的任务可能无法启动或交付。',
    unavailable: 'Codex 引擎当前不可用；绑定 Codex 引擎的新任务无法通过运行环境与模型检查。',
    incompatible: 'Codex 引擎版本、适配协议或兼容性与平台契约不一致；绑定 Codex 引擎的新任务会被阻止提交。',
  },
}

function gatewayImpact(status: RuntimeEngineStatus): string {
  if (status === 'ready') return 'Magpie 网关可达；具体模型是否可投递仍取决于路由绑定、账号状态与模型访问限制。'
  if (status === 'degraded') return 'Magpie 网关冷却或受限期间，排队任务暂不投递；冷却解除后可重新探测确认。'
  if (status === 'unavailable') return 'Magpie 网关当前不可用；经 Magpie 路由的模型任务在网关恢复前无法投递。'
  return 'Magpie 网关身份或版本与平台要求不兼容；经 Magpie 路由的模型任务无法投递。'
}

const toggleNotes: Record<RuntimeEngineKey, string> = {
  pi: 'Pi 进程按任务按需启动，当前版本不支持运行时启停开关；此处为只读状态展示。',
  codex: 'Codex 进程按任务按需启动，当前版本不支持运行时启停开关；此处为只读状态展示。',
  magpie: 'Magpie 网关是由本机独立管理的进程，当前版本不提供运行时启停；请用重新探测刷新状态。',
}

export function engineOverviews(probe: PiCatalogProbe, context: HealthProjectionContext): RuntimeEngineOverview[] {
  const magpie = gatewayHealthOf(probe.gateway, gatewayAccessOf(context.restrictions))
  const items: {
    key: RuntimeEngineKey
    health: { status: RuntimeEngineStatus; reason: string | null }
    impact: string
    version: string | null
    adapterVersion: string | null
    protocolVersion: string | null
  }[] = []

  for (const runtime of ['pi', 'codex'] as const) {
    const item = runtimeProbeFor(probe, runtime)
    const health = engineHealthOf(item, runtime)
    items.push({
      key: runtime,
      health,
      impact: runtimeImpact[runtime][health.status],
      version: item.status === 'ready' ? item.version : (item.engine_version ?? null),
      adapterVersion: item.adapter_version ?? null,
      protocolVersion: item.protocol_version ?? null,
    })
  }
  items.push({
    key: 'magpie',
    health: magpie,
    impact: gatewayImpact(magpie.status),
    version: probe.gateway.version ?? null,
    adapterVersion: null,
    protocolVersion: null,
  })

  return items.map(item => ({
    engine: item.key,
    status: item.health.status,
    version: item.version,
    adapter_version: item.adapterVersion,
    protocol_version: item.protocolVersion,
    probed_at: context.probedAtIso,
    status_reason: item.health.reason,
    impact: item.impact,
    can_toggle: false,
    toggle_note: toggleNotes[item.key],
    diagnostic_id: context.engineDiagnostics[item.key],
  }))
}

export function modelStatusOf(access: ModelAccess): Pick<
  RuntimeModelReference, 'status' | 'reason' | 'scope' | 'cooldown_until'
> {
  if (access.state === 'cooldown') {
    return { status: 'cooldown', reason: access.reason, scope: access.scope, cooldown_until: access.cooldown_until }
  }
  if (access.state === 'unavailable') {
    return { status: 'restricted', reason: access.reason, scope: access.scope, cooldown_until: access.cooldown_until }
  }
  const status: RuntimeModelStatus = access.verification === 'inference_verified' ? 'inference_verified' : 'catalog_only'
  return { status, reason: null, scope: null, cooldown_until: null }
}

export interface ModelReferenceSource {
  runtime: RuntimeKind
  route: string
  provider: string
  model: string
  providerLabel: string
  modelLabel: string
}

export function modelReferenceOf(source: ModelReferenceSource, probe: PiCatalogProbe, context: HealthProjectionContext): RuntimeModelReference {
  const routeRestriction = restrictionForRoute(source.route, context.restrictions)
  const access = routeAccess(source.runtime, source.route, probe, routeRestriction)
  const health = modelStatusOf(access)
  return {
    runtime: source.runtime,
    route: source.route,
    provider: source.provider,
    provider_label: source.providerLabel,
    model: source.model,
    model_label: source.modelLabel,
    status: health.status,
    reason: health.reason,
    scope: health.scope,
    cooldown_until: health.cooldown_until,
    diagnostic_id: context.routeDiagnostics[source.runtime + ':' + source.route] ?? null,
  }
}

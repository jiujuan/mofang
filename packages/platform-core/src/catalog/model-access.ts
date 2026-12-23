import type { PiCatalogProbe, RuntimeKind } from '@mofang/contracts/internal'
import type { ModelAccess, ModelCandidate } from '@mofang/contracts/public'
import { runtimeProbeFor, runtimeReadyForExecution } from './runtime-compatibility.js'

type Route = ModelCandidate['selection']['route']
type RestrictionReason = 'authentication_failed' | 'permission_denied' | 'model_unavailable' | 'quota_exhausted' | 'rate_limited'
type RestrictionScope = 'route' | 'shared_quota' | 'gateway'

export interface ModelRestriction {
  scope: RestrictionScope
  target: string
  reason: RestrictionReason
  until: number | null
}

// Restrictions are read-only legacy state: no adapter reports trusted HTTP failure evidence today.
export interface ModelRestrictionsRepo {
  active(now: number): ModelRestriction[]
}

function routeUnavailable(
  reason: Extract<ModelAccess, { state: 'unavailable' }>['reason'],
  scope: 'route' | 'gateway' = 'route',
): ModelAccess {
  return { state: 'unavailable', reason, scope, cooldown_until: null }
}

// Single model-route admission rule shared by run summaries and the runtime health overview.
export function routeAccess(runtime: RuntimeKind, route: string, environment: PiCatalogProbe,
  restriction?: ModelAccess): ModelAccess {
  if (environment.gateway.status !== 'ready') return routeUnavailable('gateway_unavailable', 'gateway')
  const visible = environment.gateway.routes.find(entry => entry.route === route)
  if (!visible) return routeUnavailable('model_unavailable')
  if (!runtimeReadyForExecution(runtime, runtimeProbeFor(environment, runtime))) {
    return routeUnavailable('runtime_incompatible')
  }
  if (visible.routing !== 'exact') return routeUnavailable(visible.routing === 'unsafe' ? 'routing_unsafe' : 'routing_unverified')
  return restriction ?? { state: 'available', verification: 'catalog_only' }
}

export function restrictionForRoute(route: Route, restrictions: ModelRestriction[]): ModelAccess | undefined {
  let result: ModelRestriction | undefined
  for (const item of restrictions) {
    const applies = item.scope === 'gateway' || (item.scope === 'route' && item.target === route) ||
      (item.scope === 'shared_quota' && (JSON.parse(item.target) as string[]).includes(route))
    if (!applies) continue
    // Use the restriction that will keep this route blocked the longest.
    if (!result || (item.until ?? Infinity) > (result.until ?? Infinity)) result = item
  }
  if (!result) return
  const cooldown_until = result.until === null ? null : new Date(result.until).toISOString()
  if (result.reason === 'rate_limited' && cooldown_until) {
    return { state: 'cooldown', reason: 'rate_limited', scope: result.scope, cooldown_until }
  }
  if (result.reason !== 'rate_limited') {
    return { state: 'unavailable', reason: result.reason, scope: result.scope, cooldown_until }
  }
}

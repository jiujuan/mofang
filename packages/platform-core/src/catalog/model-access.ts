import type { ModelAccess, ModelCandidate } from '@mofang/contracts/public'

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

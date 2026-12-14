import type { ModelAccess, ModelCandidate } from '@mofang/contracts/public'
import { gatewayRouteSchema } from '@mofang/contracts/internal'

type Route = ModelCandidate['selection']['route']
type RestrictionReason = 'authentication_failed' | 'permission_denied' | 'model_unavailable' | 'quota_exhausted' | 'rate_limited'
type RestrictionScope = 'route' | 'shared_quota' | 'gateway'

export interface ModelRestriction {
  scope: RestrictionScope
  target: string
  reason: RestrictionReason
  until: number | null
}

export interface ModelRestrictionsRepo {
  active(now: number): ModelRestriction[]
  save(restriction: ModelRestriction): void
  removeRoute(route: string): void
}

// Only the trusted gateway observer may supply HTTP status, time and scope metadata.
export type ModelFailureEvidence = { source: 'unstructured' } | {
  source: 'gateway_http'
  status: number
  errorCode?: string
  retryAfter?: string
  quotaResetAt?: string
  scope?: { kind: 'route' | 'gateway' } | { kind: 'shared_quota'; routes: readonly Route[] }
}

const quotaCodes = ['insufficient_quota', 'quota_exceeded', 'billing_hard_limit_reached']
const isRoute = (route: string) => gatewayRouteSchema.safeParse(route).success

export function classifyModelFailure(evidence: ModelFailureEvidence): RestrictionReason | 'request_failed' {
  if (evidence.source !== 'gateway_http') return 'request_failed'
  const { status, errorCode } = evidence
  if (status === 401) return 'authentication_failed'
  if (status === 403) return 'permission_denied'
  if (status === 404) return 'model_unavailable'
  if (status === 402 || (status === 429 && errorCode && quotaCodes.includes(errorCode))) return 'quota_exhausted'
  if (status === 429) return 'rate_limited'
  return 'request_failed'
}

function verifiedDeadline(value: string | undefined, now: number, kind: 'retry' | 'quota') {
  if (!value) return null
  const timestamp = value.trim()
  let until: number
  if (kind === 'retry' && /^\d{1,10}$/.test(timestamp)) {
    until = now + Number(timestamp) * 1000
  } else {
    until = Date.parse(timestamp)
    if (!Number.isFinite(until)) return null
    const instant = new Date(until)
    if (kind === 'retry' && instant.toUTCString() !== timestamp) return null
    if (kind === 'quota' && instant.toISOString() !== timestamp &&
        instant.toISOString().replace('.000Z', 'Z') !== timestamp) return null
  }
  return Number.isSafeInteger(until) && until > now && until - now <= 366 * 86_400_000 ? until : null
}

export function restrictionFromFailure(route: Route, evidence: ModelFailureEvidence, now: number): ModelRestriction | null {
  const reason = classifyModelFailure(evidence)
  if (evidence.source !== 'gateway_http' || reason === 'request_failed' || !isRoute(route)) return null
  const until = reason === 'rate_limited' ? verifiedDeadline(evidence.retryAfter, now, 'retry') ?? now + 60_000
    : reason === 'quota_exhausted' ? verifiedDeadline(evidence.quotaResetAt, now, 'quota') : null
  const { scope } = evidence
  if (scope?.kind === 'shared_quota' && scope.routes.includes(route) && scope.routes.every(isRoute)) {
    return { reason, until, scope: 'shared_quota', target: JSON.stringify([...new Set(scope.routes)].sort()) }
  }
  if (scope?.kind === 'gateway' || (!scope && reason === 'rate_limited') ||
      (scope?.kind === 'shared_quota' && reason === 'rate_limited')) {
    return { reason, until, scope: 'gateway', target: '*' }
  }
  return { reason, until, scope: 'route', target: route }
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

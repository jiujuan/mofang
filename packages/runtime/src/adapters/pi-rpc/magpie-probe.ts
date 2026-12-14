import { stripVTControlCharacters } from 'node:util'
import { gatewayRouteSchema, type PiCatalogProbe } from '@mofang/contracts/internal'
import { discoverMagpie, getJson, magpieCommand } from './magpie-discovery.mjs'
import { findPi, routes, runPi } from './pi-probe-rpc.mjs'

const piVersion = '1.10.0'
const magpieVersion = '0.1.6378'
const flashRoutes = new Set<string>(routes)
const cliText = (value: string) => stripVTControlCharacters(value).trim()

async function probePi(find: typeof findPi, check: typeof runPi): Promise<PiCatalogProbe['runtime']> {
  const pi = await find()
  if (!pi) return { status: 'missing' }
  if (pi.version !== piVersion) return { status: 'incompatible' }
  await check(pi, {
    origin: 'http://127.0.0.1:1', route: routes[0], switchTo: routes[2], onRequest: undefined,
    localKey: 'mofang-loopback-probe', signal: AbortSignal.timeout(3000),
  })
  return { status: 'ready', version: pi.version }
}

async function probeGateway(run: typeof magpieCommand, get: typeof getJson): Promise<PiCatalogProbe['gateway']> {
  const found = await discoverMagpie({ run, get, signal: AbortSignal.timeout(3000), cliCatalog: false })
  if (found.status === 'not_installed') return { status: 'missing', reason: 'command_missing' }
  if (found.status === 'unsafe_gateway_address') return { status: 'unavailable', reason: 'unsafe_address' }
  if (found.status === 'unexpected_gateway_identity') return { status: 'incompatible', reason: 'identity_mismatch' }
  if (found.status !== 'ready' || !('routes' in found) || !found.routes || !found.origin) return {
    status: 'unavailable',
    reason: ['invalid_catalog', 'catalog_unavailable'].includes(found.status) || found.status?.startsWith('http_')
      ? 'catalog_unavailable' : 'status_unavailable',
  }
  if (found.version !== magpieVersion) return { status: 'incompatible', reason: 'unsupported_version' }
  const visible = [...new Set<string>(found.routes)].filter(route =>
    gatewayRouteSchema.safeParse(route).success && flashRoutes.has(route))
  const signal = AbortSignal.timeout(3000)
  const origin = found.origin
  const providers = new Set(visible.map(route => route.slice(0, route.indexOf('/'))))
  const providerChecks = new Map([...providers].map(provider => [provider, Promise.all([
    run(['provider', 'fallback', provider], signal).then(cliText).catch(() => ''),
    get(origin, '/v1/magpie/accounts?provider=' + provider, signal).catch(() => null),
  ])]))
  return { status: 'ready', routes: await Promise.all(visible.map(async route => {
    const separator = route.indexOf('/')
    const provider = route.slice(0, separator)
    const model = route.slice(separator + 1)
    const [configuration, wire] = await Promise.all([
      providerChecks.get(provider),
      run(['model', 'wire', route], signal).then(cliText).catch(() => ''),
    ])
    const [fallback, accounts] = configuration ?? ['', null]
    const wireName = wire.split(' · what ')[0]
    if (fallback?.includes(' falls back to ') || (wireName && wireName !== model && wire.includes(' · what '))) {
      return { route, routing: 'unsafe' as const }
    }
    const enabled = Array.isArray(accounts?.data) && accounts.data.filter(
      (item: { on?: boolean; provider?: string }) => item?.on === true && item.provider === provider,
    )
    if (enabled && enabled.length > 1) return { route, routing: 'unsafe' as const }
    const canPin = enabled && enabled.length === 1 && typeof enabled[0]?.pin === 'string' &&
      enabled[0].pin.startsWith(provider + '/') && enabled[0].pin.length > provider.length + 1
    const exact = fallback?.includes(' has no fallback · ') && wireName === model && wire.includes(' · what ') && canPin
    return { route, routing: exact ? 'exact' as const : 'unverified' as const }
  })) }
}

export async function probePiCatalog({
  run = magpieCommand, get = getJson, find = findPi, check = runPi,
} = {}): Promise<PiCatalogProbe> {
  const [runtime, gateway] = await Promise.all([
    probePi(find, check).catch(() => ({ status: 'unavailable' as const })),
    probeGateway(run, get).catch(() => ({ status: 'unavailable' as const, reason: 'status_unavailable' as const })),
  ])
  return { runtime, gateway }
}

import { stripVTControlCharacters } from 'node:util'
import { engineConfig, gatewayRouteSchema, runtimeMatrixByKind, type PiCatalogProbe, type RuntimeProbeContract } from '@mofang/contracts/internal'
import { asRecord } from '../contract.js'
import { probeCodexSummary } from '../codex/codex-app-server.js'
import { discoverMagpie, getJson, magpieCommand } from './magpie-discovery.js'
import { findPi, magpieVersionAllowed, minimumPiVersion, piVersionAllowed, routes, runPi } from './pi-probe-rpc.js'

const flashRoutes = new Set<string>(routes)
const cliText = (value: string) => stripVTControlCharacters(value).trim()
const piProbeMeta = {
  engine: engineConfig.pi.engine, adapter_version: engineConfig.pi.adapterVersion,
  protocol_version: engineConfig.pi.protocolVersion,
  capabilities: runtimeMatrixByKind.pi.capabilities,
}

async function probePi(find: typeof findPi, check: typeof runPi): Promise<PiCatalogProbe['runtime']> {
  const pi = await find()
  if (!pi) return {
    status: 'missing', ...piProbeMeta, engine_version: minimumPiVersion, health: 'unavailable', compatible: false,
  }
  if (!piVersionAllowed(pi.version)) return {
    status: 'incompatible', ...piProbeMeta, engine_version: pi.version, health: 'degraded', compatible: false,
  }
  await check(pi, {
    origin: 'http://127.0.0.1:1', route: routes[0], switchTo: routes[2], onRequest: undefined,
    localKey: 'mofang-loopback-probe', signal: AbortSignal.timeout(3000),
  })
  return {
    status: 'ready', version: pi.version, ...piProbeMeta, engine_version: pi.version,
    health: 'available', compatible: true,
  }
}

type Gateway = PiCatalogProbe['gateway']
type ReadyGateway = Extract<Gateway, { status: 'ready' }>
type GatewayDiscovery = Exclude<Gateway, { status: 'ready' }> | {
  status: 'ready'
  version?: string
  origin: string
  routes: (ReadyGateway['routes'][number] & { accountPin?: string })[]
}

function semverField(value: string | undefined): { version?: string } {
  return value !== undefined && /^\d+\.\d+\.\d+$/.test(value) ? { version: value } : {}
}

async function probeGateway(run: typeof magpieCommand, get: typeof getJson, cancel?: AbortSignal): Promise<GatewayDiscovery> {
  const budget = () => cancel ? AbortSignal.any([cancel, AbortSignal.timeout(3000)]) : AbortSignal.timeout(3000)
  const found = await discoverMagpie({ run, get, signal: budget(), cliCatalog: false })
  if (found.status === 'not_installed') return { status: 'missing', reason: 'command_missing' }
  if (found.status === 'unsafe_gateway_address') return { status: 'unavailable', reason: 'unsafe_address' }
  if (found.status === 'unexpected_gateway_identity') return { status: 'incompatible', reason: 'identity_mismatch' }
  if (found.status !== 'ready') return {
    status: 'unavailable',
    ...semverField(found.version),
    reason: ['invalid_catalog', 'catalog_unavailable'].includes(found.status) || found.status.startsWith('http_')
      ? 'catalog_unavailable' : 'status_unavailable',
  }
  // 契约制：版本只划下限并排除已知坏版本；身份、目录与命令格式已由 discoverMagpie 验证。
  if (!magpieVersionAllowed(found.version)) return { status: 'incompatible', reason: 'unsupported_version', version: found.version }
  const visible = [...new Set<string>(found.routes)].filter(route =>
    gatewayRouteSchema.safeParse(route).success && flashRoutes.has(route))
  const signal = budget()
  const origin = found.origin
  const providers = new Set(visible.map(route => route.slice(0, route.indexOf('/'))))
  const providerChecks = new Map([...providers].map(provider => [provider, Promise.all([
    run(['provider', 'fallback', provider], signal).then(cliText).catch(() => ''),
    get(origin, '/v1/magpie/accounts?provider=' + provider, signal).catch(() => null),
  ])]))
  return { status: 'ready', version: found.version, origin, routes: await Promise.all(visible.map(async route => {
    const separator = route.indexOf('/')
    const provider = route.slice(0, separator)
    const model = route.slice(separator + 1)
    const [configuration, wire] = await Promise.all([
      providerChecks.get(provider),
      run(['model', 'wire', route], signal).then(cliText).catch(() => ''),
    ])
    const [fallback, accounts] = configuration ?? (['', null] as const)
    const wireName = wire.split(' · what ')[0]
    if (fallback?.includes(' falls back to ') || (wireName && wireName !== model && wire.includes(' · what '))) {
      return { route, routing: 'unsafe' as const }
    }
    const accountData = asRecord(accounts)?.data
    const enabled = Array.isArray(accountData) ? accountData.filter(item => {
      const account = asRecord(item)
      return account?.on === true && account.provider === provider
    }) : null
    if (enabled && enabled.length > 1) return { route, routing: 'unsafe' as const }
    const pin = enabled && enabled.length === 1 ? asRecord(enabled[0])?.pin : undefined
    const exact = fallback?.includes(' has no fallback · ') && wireName === model && wire.includes(' · what ')
    if (exact && typeof pin === 'string' && pin.startsWith(provider + '/') &&
        pin.length > provider.length + 1 && !/[\r\n]/.test(pin)) {
      return { route, routing: 'exact' as const, accountPin: encodeURI(pin) }
    }
    return { route, routing: 'unverified' as const }
  })) }
}

export async function locatePiGateway(route: string, signal: AbortSignal) {
  const gateway = await probeGateway(magpieCommand, getJson, signal)
  if (gateway.status === 'ready') {
    const selected = gateway.routes.find(entry => entry.route === route && entry.routing === 'exact')
    if (selected?.accountPin) return { origin: gateway.origin, accountPin: selected.accountPin }
  }
}

export async function probePiCatalog({
  run = magpieCommand, get = getJson, find = findPi, check = runPi, codex = probeCodexSummary,
}: {
  run?: typeof magpieCommand
  get?: typeof getJson
  find?: typeof findPi
  check?: typeof runPi
  codex?: typeof probeCodexSummary
} = {}): Promise<PiCatalogProbe> {
  const [runtime, gateway, codexProbe] = await Promise.all([
    probePi(find, check).catch(() => ({
      status: 'unavailable' as const, ...piProbeMeta, engine_version: minimumPiVersion,
      health: 'unavailable' as const, compatible: true,
    })),
    probeGateway(run, get).catch(() => ({ status: 'unavailable' as const, reason: 'status_unavailable' as const })),
    codex().catch(() => ({
      status: 'unavailable' as const, engine: engineConfig.codex.engine,
      engine_version: engineConfig.codex.minimumEngineVersion,
      adapter_version: engineConfig.codex.adapterVersion, protocol_version: engineConfig.codex.protocolVersion,
      capabilities: runtimeMatrixByKind.codex.capabilities,
      health: 'unavailable' as const, compatible: true,
    })),
  ])
  const engines: NonNullable<PiCatalogProbe['engines']> = { pi: runtime, codex: codexProbe as RuntimeProbeContract }
  return {
    runtime,
    gateway: gateway.status === 'ready'
      ? {
          status: 'ready', ...(gateway.version ? { version: gateway.version } : {}),
          routes: gateway.routes.map(({ route, routing }) => ({ route, routing })),
        }
      : gateway,
    engines,
  }
}

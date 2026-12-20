// Magpie gateway discovery: CLI and loopback catalog probes for Pi routing.
import { execFile } from 'node:child_process'
import { realpath } from 'node:fs/promises'
import { request as requestHttp, type IncomingMessage } from 'node:http'
import { request as requestHttps } from 'node:https'
import { join } from 'node:path'
import process from 'node:process'
import { URL } from 'node:url'
import { asRecord } from '../contract.js'
import { absoluteSearchDirectories, errorCode, probeError, trustedPath } from '../engine-process.js'
import { loopbackOrigin, readBounded, routes } from './pi-probe-rpc.js'

const cli = process.platform === 'win32' ? 'magpie.com' : 'magpie'

function runFile(file: string, args: readonly string[], options: {
  windowsHide: boolean
  timeout: number
  maxBuffer: number
  signal?: AbortSignal | undefined
}): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolvePromise, reject) => {
    execFile(file, [...args], { ...options, encoding: 'utf8' }, (error, stdout, stderr) => {
      // Keep stdout on failures: some Magpie versions exit nonzero while still printing JSON status.
      if (error) reject(Object.assign(error, { stdout, stderr }))
      else resolvePromise({ stdout, stderr })
    })
  })
}

export async function magpieCommand(args: string[], signal?: AbortSignal): Promise<string> {
  const cwd = await realpath(process.cwd())
  for (const directory of absoluteSearchDirectories()) {
    signal?.throwIfAborted()
    const entry = await trustedPath(join(directory, cli), cwd).catch(() => null)
    if (entry) return (await runFile(entry, args, {
      windowsHide: true, timeout: 5000, maxBuffer: 2 * 1024 * 1024, signal,
    })).stdout
  }
  throw probeError('ENOENT')
}

export async function getJson(origin: string, path: string, signal?: AbortSignal): Promise<unknown> {
  const budget = AbortSignal.timeout(3000)
  const url = new URL(loopbackOrigin(origin) + path)
  const request = url.protocol === 'https:' ? requestHttps : requestHttp
  const body = await new Promise<IncomingMessage>((resolvePromise, reject) => {
    request(url, { method: 'GET', agent: false, signal: signal ? AbortSignal.any([budget, signal]) : budget },
      response => {
        if (response.statusCode !== 200) {
          response.destroy()
          reject(probeError('http_' + response.statusCode))
          return
        }
        resolvePromise(response)
      }).on('error', reject).end()
  })
  try {
    return JSON.parse(await readBounded(body))
  } catch {
    throw probeError('invalid_gateway_json')
  }
}

export type MagpieDiscoveryStatus = 'ready' | 'not_installed' | 'cli_unavailable' | 'invalid_cli_version'
  | 'invalid_status_json' | 'not_running' | 'invalid_status' | 'unsafe_gateway_address'
  | 'unexpected_gateway_identity' | 'invalid_catalog' | 'catalog_unavailable' | 'gateway_unavailable'
  | `http_${number}`

export interface MagpieDiscoveryReady {
  status: 'ready'
  version: string
  cliRoutes: string[] | null
  origin: string
  routes: string[]
}

export interface MagpieDiscoveryFailure {
  status: Exclude<MagpieDiscoveryStatus, 'ready'>
  version?: string
  cliRoutes?: string[] | null
  origin?: string
  routes?: string[]
}

export type MagpieDiscovery = MagpieDiscoveryReady | MagpieDiscoveryFailure

export interface DiscoverMagpieOptions {
  run?: ((args: string[], signal?: AbortSignal) => Promise<string>) | undefined
  get?: ((origin: string, path: string, signal?: AbortSignal) => Promise<unknown>) | undefined
  signal?: AbortSignal | undefined
  cliCatalog?: boolean | undefined
}

export async function discoverMagpie({
  run = magpieCommand, get = getJson, signal, cliCatalog = true,
}: DiscoverMagpieOptions = {}): Promise<MagpieDiscovery> {
  let version: string | undefined
  try {
    version = (await run(['--version'], signal)).trim().match(/^magpie (\d+\.\d+\.\d+)$/)?.[1]
  } catch (error) {
    return { status: errorCode(error) === 'ENOENT' ? 'not_installed' : 'cli_unavailable' }
  }
  if (!version) return { status: 'invalid_cli_version' }
  const [cliModels, statusOutput] = await Promise.allSettled([
    cliCatalog ? run(['models', 'pi'], signal) : Promise.resolve(null), run(['status', '--json'], signal),
  ])
  const cliRoutes = cliModels.status === 'fulfilled' && cliModels.value !== null ? new Set(cliModels.value.split(/\s+/)) : null
  const info = { version, cliRoutes: cliRoutes ? routes.filter(route => cliRoutes.has(route)) : null }
  // Some Magpie versions exit nonzero when no gateway answers, but still return a JSON status.
  const rawStatus: unknown = statusOutput.status === 'fulfilled'
    ? statusOutput.value : asRecord(statusOutput.reason)?.stdout
  let status: unknown
  try {
    if (typeof rawStatus !== 'string') throw probeError('invalid_status_output')
    status = JSON.parse(rawStatus)
  } catch {
    return { ...info, status: 'invalid_status_json' }
  }
  const statusRecord = asRecord(status)
  if (statusRecord?.running === false) return { ...info, status: 'not_running' }
  if (statusRecord?.running !== true || typeof statusRecord.url !== 'string') return { ...info, status: 'invalid_status' }
  let origin: string
  try {
    origin = loopbackOrigin(statusRecord.url)
  } catch {
    return { ...info, status: 'unsafe_gateway_address' }
  }
  let readingCatalog = false
  try {
    const hello = asRecord(await get(origin, '/api/hello', signal))
    if (hello?.name !== 'magpie' || hello.version !== version || statusRecord.version !== version) {
      return { ...info, status: 'unexpected_gateway_identity' }
    }
    readingCatalog = true
    const models = asRecord(await get(origin, '/v1/models', signal))
    const data = models?.data
    if (!Array.isArray(data) || !data.every(model => typeof asRecord(model)?.id === 'string')) {
      return { ...info, status: 'invalid_catalog' }
    }
    const catalog = new Set(data.map(model => asRecord(model)?.id as string))
    return { ...info, origin, status: 'ready', routes: cliCatalog ? routes.filter(route => catalog.has(route)) : [...catalog] }
  } catch (error) {
    const code = errorCode(error)
    return {
      ...info,
      status: code !== undefined && /^http_[45]\d\d$/.test(code) ? code as `http_${number}`
        : readingCatalog ? 'catalog_unavailable' : 'gateway_unavailable',
    }
  }
}

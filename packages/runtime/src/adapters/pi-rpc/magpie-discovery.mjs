import { execFile } from 'node:child_process'
import { realpath } from 'node:fs/promises'
import { request as requestHttp } from 'node:http'
import { request as requestHttps } from 'node:https'
import process from 'node:process'
import { join } from 'node:path'
import { URL } from 'node:url'
import { promisify } from 'node:util'
import { absoluteSearchDirectories, loopbackOrigin, probeError, readBounded, routes, trustedPath } from './pi-probe-rpc.mjs'

const cli = process.platform === 'win32' ? 'magpie.com' : 'magpie'
const { AbortSignal } = globalThis
const runFile = promisify(execFile)
export async function magpieCommand(args, signal) {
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

export async function getJson(origin, path, signal) {
  const budget = AbortSignal.timeout(3000)
  const url = new URL(loopbackOrigin(origin) + path)
  const request = url.protocol === 'https:' ? requestHttps : requestHttp
  const body = await new Promise((resolve, reject) => {
    request(url, { method: 'GET', agent: false, signal: signal ? AbortSignal.any([budget, signal]) : budget },
      response => {
        if (response.statusCode !== 200) {
          response.destroy()
          reject(probeError('http_' + response.statusCode))
          return
        }
        resolve(response)
      }).on('error', reject).end()
  })
  try {
    return JSON.parse(await readBounded(body))
  } catch {
    throw probeError('invalid_gateway_json')
  }
}

/** @param {{ run?: typeof magpieCommand, get?: typeof getJson, signal?: AbortSignal, cliCatalog?: boolean }} [options] */
export async function discoverMagpie({ run = magpieCommand, get = getJson, signal, cliCatalog = true } = {}) {
  let version
  try {
    version = (await run(['--version'], signal)).trim().match(/^magpie (\d+\.\d+\.\d+)$/)?.[1]
  } catch (error) {
    return { status: error.code === 'ENOENT' ? 'not_installed' : 'cli_unavailable' }
  }
  if (!version) return { status: 'invalid_cli_version' }
  const [cliModels, statusOutput] = await Promise.allSettled([
    cliCatalog ? run(['models', 'pi'], signal) : Promise.resolve(null), run(['status', '--json'], signal),
  ])
  const cliRoutes = cliModels.status === 'fulfilled' && cliModels.value !== null ? new Set(cliModels.value.split(/\s+/)) : null
  const info = { version, cliRoutes: cliRoutes ? routes.filter(route => cliRoutes.has(route)) : null }
  // Some Magpie versions exit nonzero when no gateway answers, but still return a JSON status.
  let status
  try {
    status = JSON.parse(statusOutput.status === 'fulfilled' ? statusOutput.value : statusOutput.reason?.stdout)
  } catch {
    return { ...info, status: 'invalid_status_json' }
  }
  if (status?.running === false) return { ...info, status: 'not_running' }
  if (status?.running !== true || typeof status.url !== 'string') return { ...info, status: 'invalid_status' }
  let origin
  try {
    origin = loopbackOrigin(status.url)
  } catch {
    return { ...info, status: 'unsafe_gateway_address' }
  }
  let readingCatalog = false
  try {
    const hello = await get(origin, '/api/hello', signal)
    if (hello?.name !== 'magpie' || hello.version !== version || status.version !== version) {
      return { ...info, status: 'unexpected_gateway_identity' }
    }
    readingCatalog = true
    const models = await get(origin, '/v1/models', signal)
    if (!Array.isArray(models?.data) || !models.data.every(model => typeof model?.id === 'string')) {
      return { ...info, status: 'invalid_catalog' }
    }
    const catalog = new Set(models.data.map(model => model.id))
    return { ...info, origin, status: 'ready', routes: cliCatalog ? routes.filter(route => catalog.has(route)) : [...catalog] }
  } catch (error) {
    return { ...info, status: /^http_[45]\d\d$/.test(error.code) ? error.code
      : readingCatalog ? 'catalog_unavailable' : 'gateway_unavailable' }
  }
}

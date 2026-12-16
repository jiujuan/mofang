import console from 'node:console'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import process from 'node:process'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { URL, pathToFileURL } from 'node:url'
import { findPi, listen, magpieVersionAllowed, probeError, readBounded, routes, runPi } from './pi-rpc.mjs'

import { discoverMagpie, getJson } from '../../packages/runtime/src/adapters/pi-rpc/magpie-discovery.mjs'

export { discoverMagpie, getJson }
const { AbortController, AbortSignal, fetch } = globalThis

export function accessStatus(status, errorCode) {
  if (status === 402 ||
      ['insufficient_quota', 'quota_exceeded', 'billing_hard_limit_reached'].includes(errorCode)) return 'quota_exhausted'
  if (status === 429) return 'rate_limited'
  if (status === 401) return 'authentication_failed'
  if (status === 403) return 'permission_denied'
  if (status === 404 || errorCode === 'model_not_found') return 'model_unavailable'
  return status >= 400 ? 'request_failed' : 'inference_unverified'
}

export function routeEvidence(trace, session, route, pin) {
  const matches = Array.isArray(trace?.routes) ? trace.routes.filter(item => item?.session === session) : []
  const item = matches.length === 1 ? matches[0] : null
  if (trace?.object !== 'trace' || !item?.done || !Array.isArray(item.tries)) return null
  const [provider, model] = route.split('/')
  const attempt = item.tries[0]
  const exact = item.tries.length === 1 && item.provider === provider && item.pinned === pin &&
    attempt?.model === model && item.model === route &&
    !item.moved && !item.swapped && !item.routed && !attempt.swapped && !attempt.routed
  const wireRewritten = Boolean(attempt?.wire && attempt.wire !== model)
  const servedModelMatched = Boolean(attempt?.served && [model, route].includes(attempt.served))
  return {
    attempts: item.tries.length,
    status: Number.isInteger(item.status) ? item.status : null,
    exactAttempt: Boolean(exact),
    actualRoute: exact && !wireRewritten && servedModelMatched && attempt.done &&
      attempt.status >= 200 && attempt.status < 300 ? route : null,
    wireRewritten,
    servedModelMatched,
  }
}

export async function liveProbe(pi, gateway, route, signal) {
  const evidence = { route, outboundRequests: 0, rejectedRequests: 0, actualRoute: null }
  let server
  try {
    if (!magpieVersionAllowed(gateway.version)) throw probeError('unsupported_magpie_live_version')
    if (!gateway.routes.includes(route)) throw probeError('route_not_catalogued')
    const [provider] = route.split('/')
    const accounts = await getJson(gateway.origin, '/v1/magpie/accounts?provider=' + provider, signal)
    const enabled = Array.isArray(accounts?.data) ?
      accounts.data.filter(account => account?.provider === provider && account.on === true) : []
    // The pin is a routing identifier from the local account listing, never an authentication secret.
    const pin = enabled.length === 1 ? enabled[0].pin : null
    if (typeof pin !== 'string' || !pin.startsWith(provider + '/') || /[\r\n]/.test(pin)) {
      throw probeError('unique_enabled_account_required')
    }
    const session = 'mofang-probe-' + randomUUID()
    const localKey = randomUUID()
    const tracePath = '/v1/magpie/trace?after='
    const before = await getJson(gateway.origin, tracePath + Number.MAX_SAFE_INTEGER, signal).catch(() => null)
    const controller = new AbortController()
    server = createServer(async (request, response) => {
      if (request.method !== 'POST' || request.url !== '/v1/chat/completions' ||
          request.headers.authorization !== 'Bearer ' + localKey) {
        response.writeHead(404).end()
        return
      }
      response.once('close', () => { if (!response.writableFinished) controller.abort() })
      try {
        const body = await readBounded(request, 64 * 1024)
        const input = JSON.parse(body)
        if (input?.model !== route || input.stream !== true || input.tools?.length || evidence.outboundRequests > 0) {
          evidence.rejectedRequests += 1
          response.writeHead(400).end()
          return
        }
        evidence.outboundRequests += 1
        const budget = [controller.signal, AbortSignal.timeout(105_000), ...(signal ? [signal] : [])]
        const upstream = await fetch(gateway.origin + '/v1/chat/completions', {
          method: 'POST', body, redirect: 'error', signal: AbortSignal.any(budget),
          headers: {
            'content-type': 'application/json', 'x-magpie-session': session,
            'x-magpie-account': encodeURI(pin), accept: 'text/event-stream',
          },
        })
        evidence.httpStatus = upstream.status
        const retryAfter = upstream.headers.get('retry-after')
        evidence.retryAfterSeconds = /^\d{1,8}$/.test(retryAfter ?? '') ? Number(retryAfter) : null
        if (evidence.retryAfterSeconds === null && /^[A-Z][a-z]{2}, .{24}$/.test(retryAfter ?? '')) {
          const at = Date.parse(retryAfter)
          if (Number.isFinite(at)) evidence.retryAfterSeconds = Math.max(0, Math.ceil((at - Date.now()) / 1000))
        }
        if (!upstream.ok) {
          const raw = await readBounded(Readable.fromWeb(upstream.body), 64 * 1024)
          let code
          try { code = JSON.parse(raw)?.error?.code } catch { /* Unstructured upstream error. */ }
          evidence.access = accessStatus(upstream.status, code)
          // Pi only sees a safe error summary. Never reflect headers or vendor error contents.
          response.writeHead(upstream.status, { 'content-type': 'application/json' })
            .end(JSON.stringify({ error: { message: evidence.access } }))
          return
        }
        const type = upstream.headers.get('content-type')?.split(';')[0]
        if (type !== 'text/event-stream') {
          await upstream.body?.cancel()
          response.writeHead(502).end()
          evidence.reason = 'expected_stream'
          return
        }
        response.writeHead(upstream.status, { 'content-type': type })
        let size = 0
        const limit = new Transform({
          transform(chunk, _encoding, callback) {
            size += chunk.length
            if (size > 2 * 1024 * 1024) callback(probeError('response_limit'))
            else callback(null, chunk)
          },
        })
        await pipeline(Readable.fromWeb(upstream.body), limit, response)
      } catch {
        evidence.reason ??= 'gateway_request_incomplete'
        if (!response.headersSent) response.writeHead(502).end()
        else response.destroy()
      }
    })
    const origin = await listen(server)
    evidence.rpc = await runPi(pi, { origin, route, localKey, onRequest: true, signal })
    if (evidence.outboundRequests && Number.isSafeInteger(before?.seq)) {
      for (let poll = 0; poll < 3 && !evidence.trace; poll += 1) {
        if (poll) await delay(200, undefined, { signal })
        const trace = await getJson(gateway.origin, tracePath + before.seq, signal).catch(() => null)
        evidence.trace = routeEvidence(trace, session, route, pin)
      }
    }
    evidence.actualRoute = evidence.trace?.actualRoute ?? null
    if (evidence.rpc.outcome === 'normal' && evidence.httpStatus >= 200 && evidence.httpStatus < 300) {
      evidence.access = 'inference_verified'
    }
  } catch (error) {
    evidence.reason = typeof error.code === 'string' ? error.code : 'live_probe_failed'
  } finally {
    if (server?.listening) {
      server.close()
      server.closeAllConnections()
    }
  }
  evidence.access ??= 'inference_unverified'
  return evidence
}

export function parseArguments(args) {
  if (!args.length) return { mode: 'discovery' }
  if (args.length === 3 && args[0] === '--live' && args[1] === '--route' && routes.includes(args[2])) {
    return { mode: 'live', route: args[2] }
  }
  if (args.length === 5 && args[0] === '--desktop-trace' && args[1] === '--route' && routes.includes(args[2]) &&
      args[3] === '--execution' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(args[4])) {
    return { mode: 'desktop-trace', route: args[2], execution: args[4] }
  }
  throw probeError('usage: node tooling/probes/pi-magpie.mjs [--live --route <provider/model> | --desktop-trace --route <provider/model> --execution <uuid>]')
}

async function desktopTrace({ route, execution }, signal) {
  const gateway = await discoverMagpie({ signal, cliCatalog: false })
  if (gateway.status !== 'ready' || !magpieVersionAllowed(gateway.version)) throw probeError('desktop_trace_gateway_unavailable')
  const [provider] = route.split('/')
  const { data } = await getJson(gateway.origin, '/v1/magpie/accounts?provider=' + provider, signal)
  const enabled = Array.isArray(data) ? data.filter(account => account?.provider === provider && account.on === true) : []
  if (enabled.length !== 1 || typeof enabled[0].pin !== 'string') throw probeError('unique_enabled_account_required')
  const trace = await getJson(gateway.origin, '/v1/magpie/trace?after=0', signal)
  const evidence = routeEvidence(trace, 'mofang-' + execution, route, enabled[0].pin)
  console.log(JSON.stringify({ route, trace: evidence, magpie: gateway.version }, null, 2))
  if (!evidence?.actualRoute) process.exitCode = 1
}

async function main(args, signal) {
  const options = parseArguments(args)
  if (options.mode === 'desktop-trace') return desktopTrace(options, signal)
  const [pi, gateway] = await Promise.all([findPi(), discoverMagpie({ signal })])
  const { origin, ...magpie } = gateway
  const result = { mode: options.mode, node: process.versions.node, pi: { version: pi?.version ?? null }, magpie }
  if (origin) result.magpie.loopbackPort = Number(new URL(origin).port)
  if (!pi) result.pi.status = 'not_installed'
  else {
    // No prompt, no Magpie origin. Even a broken Pi binary cannot reach the real gateway through this listener.
    const inert = createServer((_, response) => response.writeHead(404).end())
    try {
      result.pi.rpc = await runPi(pi, {
        origin: await listen(inert), route: routes[0], switchTo: routes[2], signal,
      })
      result.pi.status = 'rpc_compatible'
    } catch (error) {
      result.pi.status = error.code ?? 'rpc_unavailable'
    } finally {
      inert.close()
    }
  }
  if (options.mode === 'live') {
    result.inference = gateway.status === 'ready' && result.pi.status === 'rpc_compatible' ?
      await liveProbe(pi, gateway, options.route, signal) :
      { route: options.route, outboundRequests: 0, access: 'inference_unverified', reason: 'probe_prerequisite_failed' }
  }
  console.log(JSON.stringify(result, null, 2))
  if (result.inference && (result.inference.access !== 'inference_verified' || !result.inference.actualRoute ||
      result.inference.rejectedRequests)) process.exitCode = 1
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const signals = new AbortController()
  const abort = () => signals.abort()
  process.once('SIGINT', abort)
  process.once('SIGTERM', abort)
  await main(process.argv.slice(2), signals.signal).catch(error => {
    console.error(typeof error.code === 'string' ? error.code : 'probe_failed')
    process.exitCode = 1
  })
}

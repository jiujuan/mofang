import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { URL, fileURLToPath } from 'node:url'
import { discoverMagpie, parseArguments, routeEvidence } from '../../tooling/probes/pi-magpie.mjs'
import { findPi, loopbackOrigin, routes, rpcRecord, runPi } from '../../tooling/probes/pi-rpc.mjs'
import { mockGateway } from '../fixtures/runtime/pi/gateway.mjs'

const lifecycle = JSON.parse(await readFile(new URL('../fixtures/runtime/pi/lifecycle.json', import.meta.url)))
const pi = await findPi()
const installedPi = pi?.version === '1.10.0'

test('only an explicit supported route can enter live mode', () => {
  assert.deepEqual(parseArguments([]), { mode: 'discovery' })
  for (const route of routes) assert.deepEqual(parseArguments(['--live', '--route', route]), { mode: 'live', route })
  for (const route of ['auto/agnes-2.5-flash', 'agnes/agnes-2.5-flash', 'agnes-cn/agnes-2.5-flash,agnes/agnes-3.0-flash']) {
    assert.throws(() => parseArguments(['--live', '--route', route]), /usage/)
  }
  assert.throws(() => loopbackOrigin('https://example.com'), /unsafe/)
  assert.throws(() => loopbackOrigin('http://user@127.0.0.1/'), /unsafe/)
})

test('discovery reads only identity and models and reports unavailable gateways', async () => {
  const missing = async () => { throw Object.assign(new Error(), { code: 'ENOENT' }) }
  assert.equal((await discoverMagpie({ run: missing })).status, 'not_installed')
  const runFor = status => async ([cmd]) => ({
    '--version': 'magpie 0.1.6465', models: routes.join('\n'), status,
  })[cmd]
  const status = url => JSON.stringify({ running: true, version: '0.1.6465', url })
  const requests = []
  const get = async (_origin, path) => {
    requests.push(path)
    if (path === '/api/hello') return { name: 'magpie', version: '0.1.6465' }
    return { data: [...routes, 'auto/agnes-2.5-flash'].map(id => ({ id })) }
  }
  for (const [input, reason] of [
    ['{', 'invalid_status_json'], ['{"running":false}', 'not_running'],
    [status('http://example.com'), 'unsafe_gateway_address'],
  ]) assert.equal((await discoverMagpie({ run: runFor(input), get })).status, reason)
  const ready = await discoverMagpie({ run: runFor(status('http://127.0.0.1:56789')), get })
  assert.deepEqual(ready.routes, routes)
  assert.deepEqual(ready.cliRoutes, routes)
  assert.deepEqual(requests, ['/api/hello', '/v1/models'])
  const options = { run: runFor(status('http://127.0.0.1:56789')) }
  assert.equal((await discoverMagpie({ ...options, get: async () => ({ name: 'other' }) })).status,
    'unexpected_gateway_identity')
  assert.equal((await discoverMagpie({ ...options, get: async () => { throw new TypeError() } })).status,
    'gateway_unavailable')
})

test('JSONL rejects malformed known records and safely accepts a future event for diagnostics', () => {
  assert.equal(rpcRecord(JSON.stringify(lifecycle.unknown)).type, 'future.event')
  for (const line of ['{', 'null', '{"type":"response","success":true}', '{"type":"agent_settled"}']) {
    assert.throws(() => rpcRecord(line), /invalid_rpc_/)
  }
})

test('trace requires the unique correlated logical route and exposes retries or rewrites', () => {
  const model = 'agnes-3.0-flash'
  const route = 'agnes/' + model
  const attempt = { model, wire: model, served: model, status: 200, done: true }
  const trace = { object: 'trace', routes: [{
    session: 'test', provider: 'agnes', pinned: 'agnes/test', model: route, status: 200, done: true, tries: [attempt],
  }] }
  assert.equal(routeEvidence(trace, 'other', route, 'agnes/test'), null)
  assert.equal(routeEvidence(trace, 'test', route, 'agnes/test').actualRoute, route)
  assert.equal(routeEvidence(trace, 'test', route, 'agnes/other').actualRoute, null)
  trace.routes[0].tries.push(attempt)
  assert.equal(routeEvidence(trace, 'test', route, 'agnes/test').actualRoute, null)
})

test('RPC peer fixture exercises unknown events and mismatched responses without an installed Pi', async () => {
  const fixture = { version: '1.10.0', entry: fileURLToPath(new URL('../fixtures/runtime/pi/rpc-peer.mjs', import.meta.url)) }
  const origin = 'http://127.0.0.1:56789'
  const run = await runPi(fixture, { origin, route: routes[0], onRequest: true })
  assert.equal(run.outcome, 'normal')
  assert.equal(run.unknownEvents, 1)
  // The peer fixture only answers one mismatched response for this dedicated route.
  await assert.rejects(runPi(fixture, { origin, route: 'agnes-cn/agnes-3.0-flash' }), /rpc_correlation_mismatch/)
})

test('Pi contract gate accepts newer versions and rejects versions below the floor', async () => {
  const entry = fileURLToPath(new URL('../fixtures/runtime/pi/rpc-peer.mjs', import.meta.url))
  const origin = 'http://127.0.0.1:56789'
  const newer = await runPi({ version: '1.11.0', entry }, { origin, route: routes[0], onRequest: true })
  assert.equal(newer.outcome, 'normal')
  await assert.rejects(runPi({ version: '1.9.0', entry }, { origin, route: routes[0] }), /unsupported_pi_version/)
})

test('installed Pi accepts full IDs, never sends from read-only setup, and streams one fixed request',
  { skip: !installedPi && 'Pi 1.10.0 required for the real RPC fixture' }, async t => {
    const gateway = await mockGateway('normal')
    t.after(gateway.close)
    const readOnly = await runPi(pi, { origin: gateway.origin, route: routes[0], switchTo: routes[2] })
    assert.equal(readOnly.model, routes[2])
    assert.equal(readOnly.autoRetryDisabled, true)
    assert.equal(gateway.requests.length, 0)
    const result = await runPi(pi, { origin: gateway.origin, route: routes[0], switchTo: routes[2], onRequest: true })
    assert.deepEqual(gateway.requests, [{ model: routes[2], stream: true, hasTools: true, tools: ['read', 'write', 'bash'] }])
    assert.equal(result.outcome, 'normal')
    assert.equal(result.expectedAnswer, true)
    assert.deepEqual(result.events, lifecycle.normal)
  })

test('installed Pi settles on authorization, rate, quota, provider, stream and truncation errors',
  { skip: !installedPi && 'Pi 1.10.0 required for the real RPC fixture' }, async t => {
    for (const scenario of ['auth', 'denied', 'limited', 'quota', 'failed', 'disconnect', 'truncated']) {
      await t.test(scenario, async t => {
        const gateway = await mockGateway(scenario)
        t.after(gateway.close)
        const result = await runPi(pi, { origin: gateway.origin, route: routes[0], onRequest: true })
        assert.equal(gateway.requests.length, 1)
        assert.equal(result.outcome, 'failed')
        assert.equal(result.aborted, false)
        assert.equal(result.autoRetryEvents, 0)
        assert.deepEqual(result.events, lifecycle.normal)
        assert.equal(result.rpcError.statusField, false)
        assert.equal(result.rpcError.retryAfterField, false)
      })
    }
  })

test('installed Pi acknowledges abort, but a killed process yields no settled evidence',
  { skip: !installedPi && 'Pi 1.10.0 required for the real RPC fixture' }, async t => {
    for (const terminate of [false, true]) {
      const gateway = await mockGateway('hold')
      t.after(gateway.close)
      const result = await runPi(pi, { origin: gateway.origin, route: routes[0], onRequest: gateway.onRequest, terminate })
      assert.equal(gateway.requests.length, 1)
      assert.equal(result.outcome, terminate ? 'unconfirmed' : 'interrupted')
      if (terminate) {
        assert.equal(result.aborted, undefined)
        assert.equal(result.reason, 'pi_exited')
      } else {
        assert.deepEqual(result.events.filter(event => lifecycle.interrupt.includes(event)), lifecycle.interrupt)
        assert.equal(result.aborted, true)
      }
    }
  })

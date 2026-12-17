import assert from 'node:assert/strict'
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, URL } from 'node:url'
import { test } from 'node:test'
import { parseArguments, readOnlyProbe } from '../../tooling/probes/codex-app-server.mjs'
import {
  compatibilityMatrix, compareEngineVersions, parseCodexRecord, probeCodexSummary, runCodexProbe,
} from '../../tooling/probes/codex-rpc.mjs'

const codexPeer = fileURLToPath(new URL('../fixtures/runtime/codex/app-server-peer.mjs', import.meta.url))
const { AbortSignal } = globalThis

async function probeFixture(t, scenario) {
  const parent = await mkdtemp(join(await realpath(tmpdir()), 'mofang-codex-probe-'))
  await writeFile(join(parent, 'codex-scenario.txt'), scenario)
  t.after(() => rm(parent, { recursive: true, force: true }))
  const observed = async () => (await readFile(join(parent, 'codex-observed.jsonl'), 'utf8'))
    .trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
  return { parent, observed }
}

test('Codex probe CLI accepts only read-only discovery and matrix modes', () => {
  assert.deepEqual(parseArguments([]), { mode: 'discovery' })
  assert.deepEqual(parseArguments(['--matrix']), { mode: 'matrix' })
  for (const args of [['--live', '--route', 'deepseek/deepseek-flash'], ['--exec'], ['--matrix', '--extra']]) {
    assert.throws(() => parseArguments(args), /usage/)
  }
})

test('Codex compatibility matrix pins engine, adapter, protocol and capability states', () => {
  assert.equal(compatibilityMatrix.length, 1)
  const [codex] = compatibilityMatrix
  assert.equal(codex.runtime, 'codex')
  assert.equal(codex.engine, 'codex_app_server')
  assert.equal(codex.engine_version, '0.171.0')
  assert.equal(codex.adapter_version, '1.0.0')
  assert.equal(codex.protocol_version, '1')
  assert.equal(codex.compatible, true)
  assert.equal(codex.capabilities.input, 'native')
  assert.equal(codex.capabilities.events, 'native')
  assert.equal(codex.capabilities.interrupt, 'native')
  assert.equal(codex.capabilities.file_delivery, 'native')
  assert.equal(codex.capabilities.session_binding, 'native')
  assert.equal(codex.capabilities.approval, 'unsupported')
  assert.equal(codex.capabilities.tools, 'unsupported')
})

test('Codex versions compare numerically across multiple trusted installs', () => {
  assert.equal(compareEngineVersions('0.92.0', '0.171.0'), -79)
  assert.equal(compareEngineVersions('0.171.0', '0.171.0'), 0)
  assert.equal(compareEngineVersions('1.10.0', '0.171.0'), 1)
  const found = [
    { entry: 'a', version: '0.92.0' },
    { entry: 'b', version: '0.171.0' },
    { entry: 'c', version: '0.100.0' },
  ]
  const newest = found.reduce((best, item) =>
    !best || compareEngineVersions(item.version, best.version) > 0 ? item : best, null)
  assert.equal(newest.version, '0.171.0')
})

test('Codex JSON-RPC records are strict about correlation fields', () => {
  assert.deepEqual(parseCodexRecord('{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"a":1}}'),
    { type: 'request', id: 1, method: 'initialize', params: { a: 1 } })
  assert.deepEqual(parseCodexRecord('{"jsonrpc":"2.0","method":"initialized"}'),
    { type: 'notification', method: 'initialized', params: {} })
  assert.deepEqual(parseCodexRecord('{"jsonrpc":"2.0","id":"x","result":{"ok":true}}'),
    { type: 'response', id: 'x', result: { ok: true } })
  assert.deepEqual(parseCodexRecord('{"jsonrpc":"2.0","id":"x","error":{"code":-32601,"message":"nope"}}'),
    { type: 'response', id: 'x', error: { code: -32601, message: 'nope' } })
  for (const line of ['{', 'null', '[]', '{"jsonrpc":"1.0","method":"x"}', '{"jsonrpc":"2.0","method":""}',
    '{"jsonrpc":"2.0","id":1,"method":"x","params":[]}', '{"jsonrpc":"2.0","id":1}',
    '{"jsonrpc":"2.0","id":1,"result":{},"error":{"code":1,"message":"x"}}',
    '{"jsonrpc":"2.0","id":1,"error":{"code":"bad","message":"x"}}']) {
    assert.throws(() => parseCodexRecord(line), /invalid_rpc_/)
  }
})

test('Codex probe handshakes read-only without creating threads or turns', async t => {
  const f = await probeFixture(t, 'normal')
  const result = await readOnlyProbe({
    find: async () => ({ entry: codexPeer, version: '0.171.0' }),
    check: codex => runCodexProbe(codex, { parent: f.parent, signal: AbortSignal.timeout(3000) }),
  })
  assert.equal(result.codex.status, 'ready')
  assert.equal(result.codex.engine, 'codex_app_server')
  assert.equal(result.codex.engine_version, '0.171.0')
  assert.equal(result.codex.adapter_version, '1.0.0')
  assert.equal(result.codex.protocol_version, '1')
  assert.equal(result.codex.health, 'available')
  assert.equal(result.codex.compatible, true)
  assert.deepEqual(result.codex.capabilities, compatibilityMatrix[0].capabilities)
  assert.doesNotMatch(JSON.stringify(result), /codex-peer|mofang-codex-probe|127\.0\.0\.1/)
  const observed = await f.observed()
  assert.deepEqual(observed.filter(item => item.type === 'request').map(item => item.method), ['initialize'])
  assert.deepEqual(observed.filter(item => item.type === 'notification').map(item => item.method), ['initialized'])
  assert.equal(observed.some(item => ['thread/start', 'turn/start'].includes(item.method)), false)
  const [launch] = observed.filter(item => item.type === 'launch')
  assert.equal(launch.privateEnvironment, true)
  assert.deepEqual(launch.argv, ['app-server'])
  assert.equal(launch.codexHome, join(launch.cwd, 'codex-home'))
})

test('Codex contract gate accepts newer engine versions while keeping protocol strict', async t => {
  const f = await probeFixture(t, 'normal')
  const newer = await probeCodexSummary({
    find: async () => ({ entry: codexPeer, version: '0.172.0' }),
    check: codex => runCodexProbe(codex, { parent: f.parent, signal: AbortSignal.timeout(3000) }),
  })
  assert.equal(newer.status, 'ready')
  assert.equal(newer.engine_version, '0.172.0')
  assert.equal(newer.compatible, true)
})

test('Codex probe reports missing, incompatible and failed handshakes without inference', async t => {
  const missing = await probeCodexSummary({ find: async () => null })
  assert.deepEqual({
    status: missing.status, compatible: missing.compatible, health: missing.health,
    engine: missing.engine, adapter_version: missing.adapter_version, protocol_version: missing.protocol_version,
  }, {
    status: 'missing', compatible: false, health: 'unavailable',
    engine: 'codex_app_server', adapter_version: '1.0.0', protocol_version: '1',
  })
  const f = await probeFixture(t, 'bad_protocol')
  const incompatible = await probeCodexSummary({
    find: async () => ({ entry: codexPeer, version: '0.51.0' }),
    check: () => { throw new Error('must not launch') },
  })
  assert.equal(incompatible.status, 'incompatible')
  assert.equal(incompatible.engine_version, '0.51.0')
  assert.equal(incompatible.compatible, false)
  assert.equal(incompatible.health, 'degraded')
  await assert.rejects(
    runCodexProbe({ entry: codexPeer, version: '0.171.0' }, { parent: f.parent, signal: AbortSignal.timeout(3000) }),
    { code: 'unsupported_protocol_version' },
  )
  const observed = await f.observed()
  assert.deepEqual(observed.filter(item => item.type === 'request').map(item => item.method), ['initialize'])
  assert.equal(observed.some(item => ['thread/start', 'turn/start'].includes(item.method)), false)
  const failed = await probeCodexSummary({
    find: async () => ({ entry: codexPeer, version: '0.171.0' }),
    check: codex => runCodexProbe(codex, { parent: f.parent, signal: AbortSignal.timeout(3000) }),
  })
  assert.equal(failed.status, 'unavailable')
  assert.equal(failed.health, 'unavailable')
})

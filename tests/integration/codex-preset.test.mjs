import assert from 'node:assert/strict'
import { test } from 'node:test'
import { runtimeMatrixByKind } from '@mofang/contracts/internal'
import { initializeCodexPreset, initializePiPreset } from '@mofang/platform-core'
import { createHostFixture } from '../support/host-fixture.mjs'

const routes = [
  'deepseek/deepseek-flash', 'deepseek/deepseek-v4-flash', 'deepseek/deepseek-v4-pro', 'deepseek/deepseek-v4-pro[1M]',
  'agnes-cn/agnes-2.5-flash', 'agnes-cn/agnes-3.0-flash', 'agnes/agnes-3.0-flash',
]

function engineProbe(runtime) {
  const version = runtime === 'pi' ? '1.10.0' : '0.171.0'
  return {
    status: 'ready', version, engine: runtime === 'pi' ? 'pi_rpc' : 'codex_app_server',
    engine_version: version, adapter_version: '1.0.0', protocol_version: '1',
    capabilities: { ...runtimeMatrixByKind[runtime].capabilities }, health: 'available', compatible: true,
  }
}

async function fixture(t) {
  const env = await createHostFixture(t, {
    prefix: 'mofang-codex-preset-',
    start: Date.UTC(2026, 11, 18),
    presets: ['pi', 'codex'],
    probe: {
      runtime: engineProbe('pi'),
      gateway: { status: 'ready', routes: routes.map(route => ({ route, routing: 'exact' })) },
      engines: { pi: engineProbe('pi'), codex: engineProbe('codex') },
    },
  })
  const host = env.open()
  return {
    deps: host.services,
    session: host.session,
    catalog: host.catalog,
    piVersion: host.piVersion,
    codexVersion: host.codexVersion,
  }
}

test('built-in Codex preset publishes a selectable agent with the shared model policy', async t => {
  const f = await fixture(t)
  const list = f.catalog.listAgents(f.session, {})
  assert.equal(list.items.length, 2)
  const byId = Object.fromEntries(list.items.map(item => [item.agent_id, item]))
  assert.equal(byId.pi?.label, 'Pi')
  assert.equal(byId.codex?.label, 'Codex')
  assert.equal(byId.codex?.agent_version_id, f.codexVersion)

  const summary = await f.catalog.getAgentRunSummary(f.session, { agent_id: 'codex', refresh: true })
  assert.equal(summary.agent_id, 'codex')
  assert.equal(summary.runtime, 'codex')
  assert.equal(summary.label, 'Codex')
  assert.equal(summary.agent_version_id, f.codexVersion)
  assert.equal(summary.capabilities.execution_timeout_ms, 300_000)
  assert.deepEqual(summary.capabilities.allowed_tools, [])
  assert.deepEqual(summary.required_deliveries, [{ key: 'result', name: 'result.md' }])
  assert.deepEqual(summary.model_candidates.map(candidate => candidate.selection.route), routes)
  assert.equal(summary.model_candidates[0].model_binding_id, summary.default_model_binding_id)
  assert.ok(summary.model_candidates.every(candidate => candidate.access.state === 'available'))
  assert.equal(summary.environment.runtime, 'ready')

  // Re-running initialization with the same configuration keeps the published version stable.
  assert.equal(initializeCodexPreset(f.deps, f.session), f.codexVersion)
  assert.equal(initializePiPreset(f.deps, f.session), f.piVersion)
})

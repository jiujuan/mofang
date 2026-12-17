import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compareEngineVersions, engineConfig, engineVersionAllowed } from '../../packages/contracts/dist/internal/index.js'
import { engineConfig as runtimeEngineConfig } from '../../packages/runtime/src/engines.generated.mjs'
import { parseEnginesToml, validateEngines } from '../../tooling/config/generate-engines.mjs'

test('engine version policy applies a numeric floor, explicit exclusions and format checks', () => {
  assert.equal(engineVersionAllowed('pi', '1.9.0'), false)
  assert.equal(engineVersionAllowed('pi', '1.10.0'), true)
  assert.equal(engineVersionAllowed('pi', '1.11.0'), true)
  assert.equal(engineVersionAllowed('codex', '0.51.0'), false)
  assert.equal(engineVersionAllowed('codex', '0.171.0'), true)
  assert.equal(engineVersionAllowed('codex', '0.172.0'), true)
  assert.equal(engineVersionAllowed('pi', 'not-a-version'), false)
  assert.equal(engineVersionAllowed('pi', undefined), false)
  // 数值逐段比较，避免字符串比较把 1.10.0 错判为低于 1.9.0。
  assert.equal(compareEngineVersions('1.10.0', '1.9.0') > 0, true)
  assert.equal(engineVersionAllowed('pi', '1.10.0', {
    minimumEngineVersion: '1.9.0', excludedEngineVersions: [],
  }), true)
  assert.equal(engineVersionAllowed('pi', '1.10.0', {
    minimumEngineVersion: '1.10.0', excludedEngineVersions: ['1.10.0'],
  }), false)
})

test('generated TypeScript and runtime MJS engine configs stay identical', () => {
  assert.deepEqual(runtimeEngineConfig, engineConfig)
  assert.equal(engineConfig.pi.minimumEngineVersion, '1.10.0')
  assert.equal(engineConfig.codex.minimumEngineVersion, '0.171.0')
  assert.deepEqual(engineConfig.pi.excludedEngineVersions, [])
  assert.deepEqual(engineConfig.codex.excludedEngineVersions, [])
})

test('engine config generator rejects unknown keys and malformed version policies', () => {
  const base = `
    [codex]
    engine = "codex_app_server"
    minimum_version = "0.171.0"
    excluded_versions = []
    adapter_version = "1.0.0"
    protocol_version = "1"
    [codex.capabilities]
    input = "native"
    events = "native"
    interrupt = "native"
    file_delivery = "native"
    session_binding = "native"
    approval = "unsupported"
    tools = "unsupported"
    [pi]
    engine = "pi_rpc"
    minimum_version = "1.10.0"
    excluded_versions = []
    adapter_version = "1.0.0"
    protocol_version = "1"
    minimum_magpie_version = "0.1.6378"
    excluded_magpie_versions = []
    routes = ["agnes/agnes-3.0-flash"]
    [pi.capabilities]
    input = "native"
    events = "native"
    interrupt = "native"
    file_delivery = "native"
    session_binding = "degraded"
    approval = "unsupported"
    tools = "unsupported"
  `
  assert.equal(validateEngines(parseEnginesToml(base)).pi.minimum_version, '1.10.0')
  assert.throws(
    () => validateEngines(parseEnginesToml(base.replace('minimum_version = "1.10.0"', 'minimum_version = "1.10"'))),
    /three-part version/,
  )
  assert.throws(
    () => validateEngines(parseEnginesToml(base.replace('engine = "pi_rpc"', 'engine = "pi_rpc"\nunknown = "x"'))),
    /unknown key/,
  )
  assert.throws(
    () => parseEnginesToml(base.replace('protocol_version = "1"', 'protocol_version = "1"\nprotocol_version = "2"')),
    /duplicate key/,
  )
})

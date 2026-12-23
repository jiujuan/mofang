import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { createHostFixture } from '../support/host-fixture.mjs'

const route = 'agnes-cn/agnes-2.5-flash'
const metadata = idempotency_key => ({ idempotency_key, request_id: randomUUID() })
const catalogReady = {
  runtime: { status: 'ready', version: '1.10.0' },
  gateway: { status: 'ready', routes: [{ route, routing: 'exact' }] },
}
const deliverySpec = [{ key: 'result', name: 'result.md', required: true }]

async function fixture(t) {
  const env = await createHostFixture(t, {
    prefix: 'mofang-agent-runtime-catalog-', start: Date.UTC(2026, 11, 15, 2, 0, 0), probe: catalogReady,
    presets: ['pi', 'tools'], role: 'Builder',
  })
  return {
    ...env,
    counts: () => env.sql(db => ['agents', 'catalog_entries', 'catalog_versions', 'agent_versions',
      'agent_bindings', 'agent_drafts', 'requests']
      .map(table => db.prepare('SELECT count(*) AS n FROM ' + table).get().n)),
  }
}

test('agent runtime options list enabled catalog profiles and model policies with labels', async t => {
  const env = await fixture(t)
  const host = env.open()
  const options = await host.call('agents.runtimeOptions', {})
  assert.equal(options.ok, true, JSON.stringify(options.error))
  assert.equal(options.data.profiles.length, 1)
  const profile = options.data.profiles[0]
  assert.equal(profile.label, 'Pi RPC')
  assert.equal(profile.version_no, 1)
  assert.equal(profile.status, 'enabled')
  assert.equal(profile.config.profile_version_id, profile.profile_version_id)
  assert.deepEqual(profile.config, {
    profile_version_id: profile.profile_version_id,
    schema_version: 1,
    runtime: 'pi',
    gateway: 'magpie',
    supports_interrupt: true,
    approval_mode: 'required',
    allowed_tools: ['fs.read', 'fs.write'],
    network: 'gateway_only',
    execution_timeout_ms: 300_000,
  })

  assert.equal(options.data.model_policies.length, 1)
  const policy = options.data.model_policies[0]
  assert.equal(policy.label, 'Pi Model Selection')
  assert.equal(policy.version_no, 1)
  assert.equal(policy.status, 'enabled')
  assert.equal(policy.default_binding_id, 'deepseek-v4-1-flash')
  assert.equal(policy.candidates.length, 7)
  assert.deepEqual(policy.candidates[0], {
    id: 'deepseek-v4-1-flash',
    selection: {
      provider: 'deepseek',
      provider_label: 'DeepSeek',
      model: 'deepseek-flash',
      model_label: 'DeepSeek-V4.1-Flash',
      route: 'deepseek/deepseek-flash',
    },
  })
  assert.ok(policy.candidates.some(candidate => candidate.id === policy.default_binding_id))

  assert.equal((await host.call('agents.runtimeOptions', { extra: true })).error.code, 'MALFORMED_REQUEST')
})

test('custom runtime profiles are versioned, deduplicated and idempotent without extra writes', async t => {
  const env = await fixture(t)
  const host = env.open()
  const valid = {
    runtime: 'pi',
    approval_mode: 'none',
    allowed_tools: [],
    network: 'gateway_only',
    execution_timeout_ms: 120_000,
  }

  const beforeFirst = env.counts()
  const first = await host.call('agents.saveRuntimeProfile', valid, metadata('profile-pi-v1'))
  assert.equal(first.ok, true, JSON.stringify(first.error))
  assert.match(first.data.profile_version_id, /\S/)
  const firstId = first.data.profile_version_id
  const afterFirst = env.counts()
  assert.equal(afterFirst[1] - beforeFirst[1], 1)
  assert.equal(afterFirst[2] - beforeFirst[2], 1)
  assert.equal(afterFirst[6] - beforeFirst[6], 1)

  const listed = await host.call('agents.runtimeOptions', {})
  assert.equal(listed.ok, true, JSON.stringify(listed.error))
  const custom = listed.data.profiles.find(option => option.profile_version_id === firstId)
  assert.deepEqual(custom, {
    profile_version_id: firstId,
    label: '自定义 Pi 运行配置',
    version_no: 1,
    status: 'enabled',
    config: {
      profile_version_id: firstId,
      schema_version: 1,
      runtime: 'pi',
      gateway: 'magpie',
      supports_interrupt: true,
      approval_mode: 'none',
      allowed_tools: [],
      network: 'gateway_only',
      execution_timeout_ms: 120_000,
    },
  })

  // Replaying the same key and input returns the stored receipt without any write.
  const replay = await host.call('agents.saveRuntimeProfile', valid, metadata('profile-pi-v1'))
  assert.deepEqual(replay.data, first.data)
  assert.deepEqual(env.counts(), afterFirst)
  // Reusing the key for different input is a definite conflict.
  const conflict = await host.call('agents.saveRuntimeProfile', {
    ...valid, execution_timeout_ms: 90_000,
  }, metadata('profile-pi-v1'))
  assert.equal(conflict.ok, false)
  assert.equal(conflict.error.code, 'KEY_CONFLICT')
  assert.deepEqual(env.counts(), afterFirst)

  // A fresh key with an identical profile digest reuses the latest version and records only the new request.
  const deduped = await host.call('agents.saveRuntimeProfile', valid, metadata('profile-pi-dedupe'))
  assert.equal(deduped.ok, true, JSON.stringify(deduped.error))
  assert.equal(deduped.data.profile_version_id, firstId)
  const afterDedup = env.counts()
  assert.equal(afterDedup[1], afterFirst[1])
  assert.equal(afterDedup[2], afterFirst[2])
  assert.equal(afterDedup[6] - afterFirst[6], 1)

  // Changing the config creates a new immutable version under the same custom entry.
  const second = await host.call('agents.saveRuntimeProfile', {
    ...valid, execution_timeout_ms: 180_000,
  }, metadata('profile-pi-v2'))
  assert.equal(second.ok, true, JSON.stringify(second.error))
  assert.notEqual(second.data.profile_version_id, firstId)
  const afterSecond = env.counts()
  assert.equal(afterSecond[1], afterDedup[1])
  assert.equal(afterSecond[2] - afterDedup[2], 1)
  assert.equal(afterSecond[6] - afterDedup[6], 1)

  const versions = await host.call('agents.runtimeOptions', {})
  const piProfiles = versions.data.profiles.filter(option => option.label === '自定义 Pi 运行配置')
  assert.deepEqual(piProfiles.map(option => option.version_no), [1, 2])
  assert.deepEqual(piProfiles.map(option => option.config.execution_timeout_ms), [120_000, 180_000])
  assert.deepEqual(piProfiles.map(option => option.profile_version_id), [
    firstId, second.data.profile_version_id,
  ])

  // A different engine creates its own custom entry and label.
  const codex = await host.call('agents.saveRuntimeProfile', {
    runtime: 'codex', approval_mode: 'required', allowed_tools: ['fs.read'],
    network: 'gateway_only', execution_timeout_ms: 45_000,
  }, metadata('profile-codex-v1'))
  assert.equal(codex.ok, true, JSON.stringify(codex.error))
  const afterCodex = env.counts()
  assert.equal(afterCodex[1] - afterSecond[1], 1)
  assert.equal(afterCodex[2] - afterSecond[2], 1)
  const codexListed = (await host.call('agents.runtimeOptions', {})).data.profiles
    .find(option => option.profile_version_id === codex.data.profile_version_id)
  assert.equal(codexListed.label, '自定义 Codex 运行配置')
  assert.equal(codexListed.config.runtime, 'codex')
  assert.equal(codexListed.config.approval_mode, 'required')
  assert.deepEqual(codexListed.config.allowed_tools, ['fs.read'])
  assert.equal(codexListed.config.execution_timeout_ms, 45_000)

  // Invalid commands fail contract validation before any transaction writes.
  const beforeInvalid = env.counts()
  for (const bad of [
    { ...valid, runtime: 'claude' },
    { ...valid, approval_mode: 'ask' },
    { ...valid, allowed_tools: ['fs.read', 'fs.read'] },
    { ...valid, network: 'disabled' },
    { ...valid, execution_timeout_ms: 0 },
    { ...valid, execution_timeout_ms: 86_400_001 },
    { ...valid, supports_interrupt: true },
  ]) {
    const result = await host.call('agents.saveRuntimeProfile', bad, metadata('profile-invalid-' + randomUUID()))
    assert.equal(result.ok, false, JSON.stringify(bad))
    assert.equal(result.error.code, 'MALFORMED_REQUEST')
  }
  assert.deepEqual(env.counts(), beforeInvalid)
})

test('saved custom runtime profiles are publishable and reflected on released agent versions', async t => {
  const env = await fixture(t)
  const host = env.open()
  const options = await host.call('agents.runtimeOptions', {})
  const policy = options.data.model_policies[0]
  assert.equal((await host.call('agents.runtimeOptions', {})).ok, true)

  const profile = await host.call('agents.saveRuntimeProfile', {
    runtime: 'pi', approval_mode: 'none', allowed_tools: [], network: 'gateway_only',
    execution_timeout_ms: 120_000,
  }, metadata('publish-custom-profile'))
  assert.equal(profile.ok, true, JSON.stringify(profile.error))

  const saved = await host.call('agents.saveDraft', {
    name: '自定义运行助手',
    responsibility: '使用自定义运行配置执行资料整理',
    instructions: '先整理资料，再输出结论。',
    profile_version_id: profile.data.profile_version_id,
    model_policy_version_id: policy.model_policy_version_id,
    delivery_spec: deliverySpec,
    expected_revision: 0,
  }, metadata('publish-custom-draft'))
  assert.equal(saved.ok, true, JSON.stringify(saved.error))
  const draft = saved.data
  assert.deepEqual(draft.missing_fields, [])

  const published = await host.call('agents.publish', {
    draft_id: draft.draft_id, expected_revision: draft.revision,
  }, metadata('publish-custom-agent'))
  assert.equal(published.ok, true, JSON.stringify(published.error))
  const release = published.data
  assert.equal(release.version_no, 1)
  assert.equal(release.runtime, 'pi')
  assert.equal(release.profile.profile_version_id, profile.data.profile_version_id)
  assert.equal(release.profile.approval_mode, 'none')
  assert.deepEqual(release.profile.allowed_tools, [])
  assert.equal(release.profile.network, 'gateway_only')
  assert.equal(release.profile.execution_timeout_ms, 120_000)
  assert.equal(release.profile.supports_interrupt, true)
  assert.equal(release.model_policy.model_policy_version_id, policy.model_policy_version_id)
  assert.equal(release.model_policy.candidates.length, policy.candidates.length)

  const detail = await host.call('agents.get', { agent_id: draft.agent_id })
  assert.equal(detail.ok, true, JSON.stringify(detail.error))
  assert.equal(detail.data.status, 'active')
  assert.deepEqual(detail.data.current_version, release)
  assert.equal(detail.data.draft, null)

  const summary = await host.call('agents.runSummary', { agent_id: draft.agent_id })
  assert.equal(summary.ok, true, JSON.stringify(summary.error))
  assert.equal(summary.data.agent_version_id, release.agent_version_id)
  assert.equal(summary.data.runtime, 'pi')
  assert.equal(summary.data.capabilities.approval_mode, 'none')
  assert.deepEqual(summary.data.capabilities.allowed_tools, [])
  assert.equal(summary.data.capabilities.execution_timeout_ms, 120_000)
})

test('runtime options require agents.read while saving profiles requires agents.manage', async t => {
  const env = await fixture(t)
  const host = env.open()
  const current = await host.call('identity.current', {})
  assert.equal(current.ok, true, JSON.stringify(current.error))
  assert.equal(current.data.active_role, 'Builder')
  const toMember = await host.call('identity.switchRole', {
    role: 'Member', expected_revision: current.data.revision,
  }, metadata('runtime-role-member'))
  assert.equal(toMember.ok, true, JSON.stringify(toMember.error))

  const options = await host.call('agents.runtimeOptions', {})
  assert.equal(options.ok, true, JSON.stringify(options.error))
  assert.equal(options.data.profiles.length, 1)

  const before = env.counts()
  const denied = await host.call('agents.saveRuntimeProfile', {
    runtime: 'pi', approval_mode: 'none', allowed_tools: [], network: 'gateway_only',
    execution_timeout_ms: 60_000,
  }, metadata('runtime-role-denied'))
  assert.equal(denied.ok, false)
  assert.equal(denied.error.code, 'ROLE_FORBIDDEN')
  assert.deepEqual(env.counts(), before)
})

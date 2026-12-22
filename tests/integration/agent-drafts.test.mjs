import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { createHostFixture } from '../support/host-fixture.mjs'

const route = 'agnes-cn/agnes-2.5-flash'
const hash = content => createHash('sha256').update(content).digest('hex')
const metadata = idempotency_key => ({ idempotency_key, request_id: randomUUID() })
const catalogReady = {
  runtime: { status: 'ready', version: '1.10.0' },
  gateway: { status: 'ready', routes: [{ route, routing: 'exact' }] },
}
const profileSpec = JSON.stringify({
  schema_version: 1, runtime: 'pi', gateway: 'magpie', supports_interrupt: true,
  approval_mode: 'none', allowed_tools: [], network: 'gateway_only', execution_timeout_ms: 120_000,
})
const policySpec = JSON.stringify({
  schema_version: 1, default_binding_id: 'candidate-1',
  candidates: [{ id: 'candidate-1', provider: 'agnes-cn', model: 'agnes-2.5-flash', route }],
})
const deliverySpec = [{ key: 'result', name: 'result.md', required: true }]

async function fixture(t) {
  const env = await createHostFixture(t, {
    prefix: 'mofang-agent-drafts-', start: Date.UTC(2026, 11, 15, 1, 0, 0), probe: catalogReady,
    presets: ['pi', 'tools'], role: 'Builder',
  })
  return {
    ...env,
    counts: () => env.sql(db => ['agents', 'catalog_entries', 'catalog_versions', 'agent_versions',
      'agent_bindings', 'agent_drafts', 'requests', 'tasks']
      .map(table => db.prepare('SELECT count(*) AS n FROM ' + table).get().n)),
  }
}

function seedCatalog(host, { entryId, versionId, kind, spec, createdBy }) {
  host.sql(db => {
    db.prepare(`INSERT INTO catalog_entries (id, kind, name, status, revision, created_at)
      VALUES (?, ?, ?, 'enabled', 1, ?)`).run(entryId, kind, entryId, host.now())
    db.prepare(`INSERT INTO catalog_versions (id, entry_id, kind, version_no, spec_json, digest, created_by, created_at)
      VALUES (?, ?, ?, 1, ?, ?, ?, ?)`).run(versionId, entryId, kind, spec, hash(spec), createdBy, host.now())
  })
}

function seedAgentCatalog(host) {
  const actor = host.session.actorId
  seedCatalog(host, { entryId: 'profile-custom', versionId: 'profile-v1', kind: 'profile', spec: profileSpec, createdBy: actor })
  seedCatalog(host, { entryId: 'model-custom', versionId: 'model-v1', kind: 'model', spec: policySpec, createdBy: actor })
  return { profileId: 'profile-v1', modelPolicyId: 'model-v1' }
}

function publishInput(profileVersionId, modelPolicyVersionId, overrides = {}) {
  return {
    agent_id: 'researcher',
    name: '研究助手',
    profile_version_id: profileVersionId,
    model_policy_version_id: modelPolicyVersionId,
    delivery_spec: deliverySpec,
    ...overrides,
  }
}

function draftBody(profileVersionId, modelPolicyVersionId, overrides = {}) {
  return {
    name: '草稿助手',
    responsibility: '研究资料并输出可验证摘要',
    instructions: '先列出资料要点，再给出结论。',
    profile_version_id: profileVersionId,
    model_policy_version_id: modelPolicyVersionId,
    delivery_spec: deliverySpec,
    expected_revision: 0,
    ...overrides,
  }
}

function fakeFinish(sql, receipt) {
  sql(db => db.transaction(() => {
    const lease = db.prepare('SELECT id, claimed_at FROM leases WHERE execution_id = ? AND released_at IS NULL').get(receipt.execution_id)
    if (lease) {
      db.prepare('UPDATE leases SET released_at = claimed_at WHERE id = ?').run(lease.id)
      db.prepare('UPDATE slot_holds SET released_at = ? WHERE lease_id = ?').run(lease.claimed_at, lease.id)
    }
    db.prepare("UPDATE executions SET state = 'Failed', failure_phase = 'execution' WHERE id = ?").run(receipt.execution_id)
    db.prepare("UPDATE tasks SET result = 'execution_failed' WHERE id = ?").run(receipt.task_id)
    db.prepare("UPDATE turns SET status = 'execution_failed' WHERE id = ?").run(receipt.turn_id)
    db.prepare("UPDATE commands SET phase = 'settled' WHERE execution_id = ?").run(receipt.execution_id)
  })())
}

test('draft saves keep incomplete agents revisable with revision CAS, idempotent replay and discard', async t => {
  const env = await fixture(t)
  const host = env.open()
  const secondHost = env.open()
  const ids = seedAgentCatalog(host)
  const baseline = env.counts()

  const empty = draftBody(ids.profileId, ids.modelPolicyId, {
    name: '', responsibility: '', instructions: '',
    profile_version_id: null, model_policy_version_id: null, delivery_spec: [], expected_revision: 0,
  })
  const created = await host.call('agents.saveDraft', empty, metadata('draft-create'))
  assert.equal(created.ok, true, JSON.stringify(created.error))
  const draft = created.data
  assert.equal(draft.revision, 1)
  assert.deepEqual(draft.missing_fields, [
    'name', 'responsibility', 'instructions', 'profile_version_id', 'model_policy_version_id', 'delivery_spec',
  ])
  const afterCreate = env.counts()
  assert.equal(afterCreate[0] - baseline[0], 1)
  assert.equal(afterCreate[5] - baseline[5], 1)
  assert.equal(afterCreate[6] - baseline[6], 1)

  const replay = await host.call('agents.saveDraft', empty, metadata('draft-create'))
  assert.deepEqual(replay.data, draft)
  assert.deepEqual(env.counts(), afterCreate)
  const keyConflict = await host.call('agents.saveDraft', { ...empty, name: '另一个草稿' }, metadata('draft-create'))
  assert.equal(keyConflict.error.code, 'KEY_CONFLICT')
  assert.deepEqual(env.counts(), afterCreate)

  const wrongCreate = await host.call('agents.saveDraft', draftBody(ids.profileId, ids.modelPolicyId, {
    name: '错误修订', expected_revision: 1,
  }), metadata('draft-create-wrong'))
  assert.equal(wrongCreate.error.code, 'REVISION_CONFLICT')
  assert.deepEqual(env.counts(), afterCreate)

  const filled = {
    ...draftBody(ids.profileId, ids.modelPolicyId), draft_id: draft.draft_id, expected_revision: 1,
  }
  const updated = await host.call('agents.saveDraft', filled, metadata('draft-fill'))
  assert.equal(updated.ok, true, JSON.stringify(updated.error))
  assert.equal(updated.data.revision, 2)
  assert.deepEqual(updated.data.missing_fields, [])
  assert.equal(updated.data.profile_version_id, ids.profileId)

  const afterUpdate = env.counts()
  const stale = await host.call('agents.saveDraft', {
    ...filled, expected_revision: 1, name: '过期写入',
  }, metadata('draft-stale'))
  assert.equal(stale.error.code, 'REVISION_CONFLICT')
  assert.deepEqual(env.counts(), afterUpdate)

  const [left, right] = await Promise.all([
    host.call('agents.saveDraft', { ...filled, expected_revision: 2, name: '并发甲' }, metadata('draft-race-a')),
    secondHost.call('agents.saveDraft', { ...filled, expected_revision: 2, name: '并发乙' }, metadata('draft-race-b')),
  ])
  const raceResults = [left, right]
  assert.equal(raceResults.filter(result => result.ok).length, 1, JSON.stringify(raceResults))
  assert.equal(raceResults.find(result => !result.ok).error.code, 'REVISION_CONFLICT')
  const winner = raceResults.find(result => result.ok)
  assert.equal(winner.data.revision, 3)

  const detail = await host.call('agents.get', { agent_id: draft.agent_id })
  assert.equal(detail.ok, true, JSON.stringify(detail.error))
  assert.equal(detail.data.status, 'draft')
  assert.equal(detail.data.current_version, null)
  assert.equal(detail.data.draft.draft_id, draft.draft_id)
  assert.equal(detail.data.draft.revision, 3)
  assert.equal(detail.data.draft.name, winner.data.name)

  const staleDiscard = await host.call('agents.discardDraft', {
    draft_id: draft.draft_id, expected_revision: 2,
  }, metadata('draft-discard-stale'))
  assert.equal(staleDiscard.error.code, 'REVISION_CONFLICT')
  const beforeDiscard = env.counts()

  const discarded = await host.call('agents.discardDraft', {
    draft_id: draft.draft_id, expected_revision: 3,
  }, metadata('draft-discard'))
  assert.equal(discarded.ok, true, JSON.stringify(discarded.error))
  assert.equal(discarded.data.discarded, true)
  assert.equal(discarded.data.agent_id, draft.agent_id)
  const afterDiscard = env.counts()
  assert.equal(afterDiscard[5], beforeDiscard[5] - 1)
  assert.equal(afterDiscard[6], beforeDiscard[6] + 1)
  const discardReplay = await host.call('agents.discardDraft', {
    draft_id: draft.draft_id, expected_revision: 3,
  }, metadata('draft-discard'))
  assert.deepEqual(discardReplay.data, discarded.data)
  assert.deepEqual(env.counts(), afterDiscard)
  const discardConflict = await host.call('agents.discardDraft', {
    draft_id: draft.draft_id, expected_revision: 2,
  }, metadata('draft-discard'))
  assert.equal(discardConflict.error.code, 'KEY_CONFLICT')

  const emptyDetail = await host.call('agents.get', { agent_id: draft.agent_id })
  assert.equal(emptyDetail.ok, true)
  assert.equal(emptyDetail.data.status, 'draft')
  assert.equal(emptyDetail.data.current_version, null)
  assert.equal(emptyDetail.data.draft, null)
  assert.equal(emptyDetail.data.label, '')
  const afterDelete = await host.call('agents.saveDraft', {
    ...filled, draft_id: draft.draft_id, expected_revision: 3,
  }, metadata('draft-after-delete'))
  assert.equal(afterDelete.error.code, 'RESOURCE_NOT_FOUND')
})

test('draft publication rejects incomplete drafts and invalid tool bindings without writes', async t => {
  const env = await fixture(t)
  const host = env.open()
  const ids = seedAgentCatalog(host)
  const actor = host.session.actorId

  const saved = await host.call('agents.saveDraft', draftBody(ids.profileId, ids.modelPolicyId, {
    responsibility: '', instructions: '',
  }), metadata('publish-draft-save'))
  assert.equal(saved.ok, true, JSON.stringify(saved.error))
  const draft = saved.data
  assert.deepEqual(draft.missing_fields, ['responsibility', 'instructions'])

  const beforeMissing = env.counts()
  const missing = await host.call('agents.publish', {
    draft_id: draft.draft_id, expected_revision: 1,
  }, metadata('publish-draft-missing'))
  assert.equal(missing.ok, false)
  assert.equal(missing.error.code, 'INVALID_AGENT_RELEASE')
  for (const field of ['responsibility', 'instructions']) {
    assert.ok(missing.error.field_errors.some(error => error.field === field && error.code === 'required'),
      JSON.stringify(missing.error.field_errors))
  }
  assert.deepEqual(env.counts(), beforeMissing)
  const stillDraft = await host.call('agents.get', { agent_id: draft.agent_id })
  assert.equal(stillDraft.data.status, 'draft')
  assert.equal(stillDraft.data.current_version, null)
  assert.equal(stillDraft.data.draft.revision, 1)

  host.sql(db => {
    const profile = JSON.stringify({
      schema_version: 1, runtime: 'pi', gateway: 'magpie', supports_interrupt: true,
      approval_mode: 'none', allowed_tools: ['missing.tool'], network: 'gateway_only', execution_timeout_ms: 120_000,
    })
    db.prepare(`INSERT INTO catalog_entries (id, kind, name, status, revision, created_at)
      VALUES ('profile-bad', 'profile', '坏工具 Profile', 'enabled', 1, ?)`).run(host.now())
    db.prepare(`INSERT INTO catalog_versions (id, entry_id, kind, version_no, spec_json, digest, created_by, created_at)
      VALUES ('profile-bad-v1', 'profile-bad', 'profile', 1, ?, ?, ?, ?)`)
      .run(profile, hash(profile), actor, host.now())
  })
  const badUpdate = await host.call('agents.saveDraft', {
    ...draftBody('profile-bad-v1', ids.modelPolicyId, { responsibility: '研究资料', instructions: '先列要点' }),
    draft_id: draft.draft_id, expected_revision: 1,
  }, metadata('publish-draft-bad-update'))
  assert.equal(badUpdate.ok, true, JSON.stringify(badUpdate.error))
  assert.equal(badUpdate.data.revision, 2)

  const beforeInvalid = env.counts()
  const invalid = await host.call('agents.publish', {
    draft_id: draft.draft_id, expected_revision: 2,
  }, metadata('publish-draft-invalid'))
  assert.equal(invalid.ok, false)
  assert.equal(invalid.error.code, 'INVALID_AGENT_RELEASE')
  assert.ok(invalid.error.field_errors.some(error =>
    error.field === 'profile.allowed_tools.0' && error.code === 'tool_not_registered'),
  JSON.stringify(invalid.error.field_errors))
  assert.deepEqual(env.counts(), beforeInvalid)

  const stalePublish = await host.call('agents.publish', {
    draft_id: draft.draft_id, expected_revision: 1,
  }, metadata('publish-draft-stale'))
  assert.equal(stalePublish.error.code, 'REVISION_CONFLICT')
  assert.deepEqual(env.counts(), beforeInvalid)

  const fixed = await host.call('agents.saveDraft', {
    ...draftBody(ids.profileId, ids.modelPolicyId, {
      name: '资料研究员', responsibility: '资料研究', instructions: '先列要点再给结论',
    }),
    draft_id: draft.draft_id, expected_revision: 2,
  }, metadata('publish-draft-fix'))
  assert.equal(fixed.ok, true, JSON.stringify(fixed.error))
  assert.equal(fixed.data.revision, 3)

  const beforePublish = env.counts()
  const published = await host.call('agents.publish', {
    draft_id: draft.draft_id, expected_revision: 3,
  }, metadata('publish-draft'))
  assert.equal(published.ok, true, JSON.stringify(published.error))
  const release = published.data
  assert.equal(release.agent_id, draft.agent_id)
  assert.equal(release.version_no, 1)
  assert.equal(release.label, '资料研究员')
  assert.equal(release.responsibility, '资料研究')
  assert.equal(release.instructions, '先列要点再给结论')
  assert.equal(release.published_by, actor)
  assert.equal(release.published_at, new Date(env.now()).toISOString())
  assert.equal(release.profile.profile_version_id, ids.profileId)
  assert.equal(release.model_policy.model_policy_version_id, ids.modelPolicyId)
  assert.equal(release.digest.length, 64)
  const afterPublish = env.counts()
  assert.equal(afterPublish[3] - beforePublish[3], 1)
  assert.equal(afterPublish[4] - beforePublish[4], 2)
  assert.equal(afterPublish[5] - beforePublish[5], -1)
  assert.equal(afterPublish[6] - beforePublish[6], 1)

  const replay = await host.call('agents.publish', {
    draft_id: draft.draft_id, expected_revision: 3,
  }, metadata('publish-draft'))
  assert.deepEqual(replay.data, release)
  assert.deepEqual(env.counts(), afterPublish)
  const conflict = await host.call('agents.publish', {
    draft_id: draft.draft_id, expected_revision: 2,
  }, metadata('publish-draft'))
  assert.equal(conflict.error.code, 'KEY_CONFLICT')
  assert.deepEqual(env.counts(), afterPublish)

  const detail = await host.call('agents.get', { agent_id: draft.agent_id })
  assert.equal(detail.ok, true)
  assert.equal(detail.data.status, 'active')
  assert.equal(detail.data.draft, null)
  assert.deepEqual(detail.data.current_version, release)
  const versions = await host.call('agents.versions', { agent_id: draft.agent_id })
  assert.equal(versions.data.items.length, 1)
  assert.equal(versions.data.items[0].current, true)
  assert.equal(versions.data.items[0].digest, release.digest)
  assert.equal(versions.data.items[0].published_by, actor)

  const republish = await host.call('agents.publish', {
    draft_id: draft.draft_id, expected_revision: 3,
  }, metadata('publish-draft-again'))
  assert.equal(republish.error.code, 'RESOURCE_NOT_FOUND')
})

test('editing a published agent creates a separate draft and publishes an immutable new version', async t => {
  const env = await fixture(t)
  const host = env.open()
  const ids = seedAgentCatalog(host)

  const v1 = await host.call('agents.publish', publishInput(ids.profileId, ids.modelPolicyId, {
    responsibility: '初版职责', instructions: '初版指令',
  }), metadata('edit-publish-v1'))
  assert.equal(v1.ok, true, JSON.stringify(v1.error))
  assert.equal(v1.data.responsibility, '初版职责')
  const active = await host.call('agents.get', { agent_id: 'researcher' })
  assert.equal(active.data.revision, 2)
  assert.equal(active.data.status, 'active')
  assert.equal(active.data.draft, null)

  const draft = await host.call('agents.saveDraft', {
    ...draftBody(ids.profileId, ids.modelPolicyId, {
      name: '研究助手 v2', responsibility: '新版职责', instructions: '新版指令',
    }),
    agent_id: 'researcher', expected_revision: 2,
  }, metadata('edit-draft'))
  assert.equal(draft.ok, true, JSON.stringify(draft.error))
  assert.equal(draft.data.agent_id, 'researcher')
  assert.equal(draft.data.revision, 1)
  assert.deepEqual(draft.data.missing_fields, [])

  const duplicate = await host.call('agents.saveDraft', {
    ...draftBody(ids.profileId, ids.modelPolicyId), agent_id: 'researcher', expected_revision: 2,
  }, metadata('edit-draft-duplicate'))
  assert.equal(duplicate.error.code, 'AGENT_DRAFT_CONFLICT')

  const during = await host.call('agents.get', { agent_id: 'researcher' })
  assert.equal(during.data.status, 'active')
  assert.equal(during.data.current_version.agent_version_id, v1.data.agent_version_id)
  assert.equal(during.data.draft.draft_id, draft.data.draft_id)
  assert.equal(during.data.revision, 2)

  const listed = await host.call('agents.list', { status: 'active' })
  const draftItem = listed.data.items.find(item => item.agent_id === 'researcher')
  assert.equal(draftItem.has_draft, true)
  assert.equal(draftItem.responsibility, '新版职责')
  assert.equal(draftItem.version_no, 1)
  assert.equal(draftItem.label, '研究助手')

  const v2 = await host.call('agents.publish', {
    draft_id: draft.data.draft_id, expected_revision: 1,
  }, metadata('edit-publish-v2'))
  assert.equal(v2.ok, true, JSON.stringify(v2.error))
  assert.equal(v2.data.version_no, 2)
  assert.equal(v2.data.label, '研究助手 v2')
  assert.equal(v2.data.responsibility, '新版职责')
  assert.equal(v2.data.instructions, '新版指令')
  assert.notEqual(v2.data.agent_version_id, v1.data.agent_version_id)

  const old = await host.call('agents.get', {
    agent_id: 'researcher', agent_version_id: v1.data.agent_version_id,
  })
  assert.deepEqual(old.data.requested_version, v1.data)
  assert.deepEqual(old.data.current_version, v2.data)
  assert.equal(old.data.draft, null)
  const versions = await host.call('agents.versions', { agent_id: 'researcher' })
  assert.deepEqual(versions.data.items.map(item => item.version_no), [2, 1])
  assert.equal(versions.data.items[0].current, true)
  assert.equal(versions.data.items[1].current, false)
  assert.equal(versions.data.items[0].digest, v2.data.digest)
  assert.equal(versions.data.items[1].digest, v1.data.digest)
})

test('disabling an agent blocks new submissions while accepted and continued work stays pinned', async t => {
  const env = await fixture(t)
  const host = env.open()
  const ids = seedAgentCatalog(host)

  const published = await host.call('agents.publish', publishInput(ids.profileId, ids.modelPolicyId, {
    responsibility: '研究职责', instructions: '研究指令',
  }), metadata('lifecycle-publish'))
  assert.equal(published.ok, true, JSON.stringify(published.error))
  const v1 = published.data
  const summary = await host.call('agents.runSummary', { agent_id: 'researcher' })
  assert.equal(summary.ok, true, JSON.stringify(summary.error))
  const submit = {
    workspace_id: host.workspace, agent_id: 'researcher', expected_agent_version_id: v1.agent_version_id,
    model_binding_id: summary.data.model_candidates[0].model_binding_id, goal: '停用前受理任务', input_refs: [],
  }
  const accepted = await host.call('tasks.submit', submit, metadata('lifecycle-submit-1'))
  assert.equal(accepted.ok, true, JSON.stringify(accepted.error))
  const accepted2 = await host.call('tasks.submit', { ...submit, goal: '停用前受理任务二' }, metadata('lifecycle-submit-2'))
  assert.equal(accepted2.ok, true, JSON.stringify(accepted2.error))

  const beforeStale = env.counts()
  const staleDisable = await host.call('agents.disable', {
    agent_id: 'researcher', expected_revision: 1,
  }, metadata('lifecycle-disable-stale'))
  assert.equal(staleDisable.error.code, 'REVISION_CONFLICT')
  assert.deepEqual(env.counts(), beforeStale)

  const disabled = await host.call('agents.disable', {
    agent_id: 'researcher', expected_revision: 2,
  }, metadata('lifecycle-disable'))
  assert.equal(disabled.ok, true, JSON.stringify(disabled.error))
  assert.equal(disabled.data.status, 'disabled')
  assert.equal(disabled.data.revision, 3)
  assert.equal(disabled.data.disabled_at, new Date(env.now()).toISOString())
  const disableReplay = await host.call('agents.disable', {
    agent_id: 'researcher', expected_revision: 2,
  }, metadata('lifecycle-disable'))
  assert.deepEqual(disableReplay.data, disabled.data)
  const disableConflict = await host.call('agents.disable', {
    agent_id: 'researcher', expected_revision: 3,
  }, metadata('lifecycle-disable'))
  assert.equal(disableConflict.error.code, 'KEY_CONFLICT')

  const detail = await host.call('agents.get', { agent_id: 'researcher' })
  assert.equal(detail.data.status, 'disabled')
  assert.equal(detail.data.disabled_at, disabled.data.disabled_at)
  assert.equal(detail.data.current_version.agent_version_id, v1.agent_version_id)
  assert.equal(detail.data.draft, null)
  const summaryAfter = await host.call('agents.runSummary', { agent_id: 'researcher' })
  assert.equal(summaryAfter.ok, false)
  assert.equal(summaryAfter.error.code, 'AGENT_DISABLED')
  const disabledList = await host.call('agents.list', { status: 'disabled' })
  assert.deepEqual(disabledList.data.items.map(item => item.agent_id), ['researcher'])
  assert.equal(disabledList.data.items[0].builtin, false)
  assert.equal(disabledList.data.items[0].responsibility, '研究职责')
  const activeList = await host.call('agents.list', { status: 'active' })
  assert.equal(activeList.data.items.some(item => item.agent_id === 'researcher'), false)

  const beforeSubmit = env.counts()
  const rejected = await host.call('tasks.submit', { ...submit, goal: '停用后新任务' }, metadata('lifecycle-submit-disabled'))
  assert.equal(rejected.ok, false)
  assert.equal(rejected.error.code, 'AGENT_DISABLED')
  assert.deepEqual(env.counts(), beforeSubmit)

  fakeFinish(env.sql, accepted.data)
  env.advance(10)
  const continued = await host.call('tasks.continue', {
    task_id: accepted.data.task_id, session_id: accepted.data.session_id,
    expected_turn_id: accepted.data.turn_id, message: '停用后继续在途任务', input_refs: [],
  }, metadata('lifecycle-continue-disabled'))
  assert.equal(continued.ok, true, JSON.stringify(continued.error))
  assert.equal(continued.data.agent_version_id, v1.agent_version_id)

  fakeFinish(env.sql, accepted2.data)
  env.advance(10)
  const retried = await host.call('tasks.retry', {
    task_id: accepted2.data.task_id, turn_id: accepted2.data.turn_id,
    execution_id: accepted2.data.execution_id, expected_revision: accepted2.data.revision,
  }, metadata('lifecycle-retry-disabled'))
  assert.equal(retried.ok, true, JSON.stringify(retried.error))
  assert.equal(retried.data.agent_version_id, v1.agent_version_id)

  const staleEnable = await host.call('agents.enable', {
    agent_id: 'researcher', expected_revision: 2,
  }, metadata('lifecycle-enable-stale'))
  assert.equal(staleEnable.error.code, 'REVISION_CONFLICT')
  const enabled = await host.call('agents.enable', {
    agent_id: 'researcher', expected_revision: 3,
  }, metadata('lifecycle-enable'))
  assert.equal(enabled.ok, true, JSON.stringify(enabled.error))
  assert.equal(enabled.data.status, 'active')
  assert.equal(enabled.data.revision, 4)
  assert.equal(enabled.data.disabled_at, null)
  const enabledDetail = await host.call('agents.get', { agent_id: 'researcher' })
  assert.equal(enabledDetail.data.status, 'active')
  assert.equal(enabledDetail.data.disabled_at, null)
  const restoredSubmit = await host.call('tasks.submit', { ...submit, goal: '恢复后新任务' }, metadata('lifecycle-submit-enabled'))
  assert.equal(restoredSubmit.ok, true, JSON.stringify(restoredSubmit.error))
  assert.equal(restoredSubmit.data.agent_version_id, v1.agent_version_id)

  const draft = await host.call('agents.saveDraft', draftBody(ids.profileId, ids.modelPolicyId), metadata('lifecycle-draft'))
  assert.equal(draft.ok, true, JSON.stringify(draft.error))
  const draftDisable = await host.call('agents.disable', {
    agent_id: draft.data.agent_id, expected_revision: 1,
  }, metadata('lifecycle-draft-disable'))
  assert.equal(draftDisable.error.code, 'AGENT_NOT_PUBLISHED')
  const draftEnable = await host.call('agents.enable', {
    agent_id: draft.data.agent_id, expected_revision: 1,
  }, metadata('lifecycle-draft-enable'))
  assert.equal(draftEnable.error.code, 'AGENT_NOT_PUBLISHED')
})

test('agent management requires Builder or Admin while built-in presets stay read-only', async t => {
  const env = await fixture(t)
  const host = env.open()
  const ids = seedAgentCatalog(host)

  const published = await host.call('agents.publish', publishInput(ids.profileId, ids.modelPolicyId), metadata('role-publish'))
  assert.equal(published.ok, true, JSON.stringify(published.error))
  const draft = await host.call('agents.saveDraft', {
    ...draftBody(ids.profileId, ids.modelPolicyId), agent_id: 'researcher', expected_revision: 2,
  }, metadata('role-draft'))
  assert.equal(draft.ok, true, JSON.stringify(draft.error))

  const current = await host.call('identity.current', {})
  assert.equal(current.ok, true, JSON.stringify(current.error))
  assert.equal(current.data.active_role, 'Builder')
  const toMember = await host.call('identity.switchRole', {
    role: 'Member', expected_revision: current.data.revision,
  }, metadata('role-to-member'))
  assert.equal(toMember.ok, true, JSON.stringify(toMember.error))
  const beforeDenied = env.counts()
  const denied = [
    await host.call('agents.saveDraft', {
      ...draftBody(ids.profileId, ids.modelPolicyId, { name: '越权修改' }),
      draft_id: draft.data.draft_id, expected_revision: 1,
    }, metadata('role-deny-save')),
    await host.call('agents.discardDraft', {
      draft_id: draft.data.draft_id, expected_revision: 1,
    }, metadata('role-deny-discard')),
    await host.call('agents.publish', {
      draft_id: draft.data.draft_id, expected_revision: 1,
    }, metadata('role-deny-publish')),
    await host.call('agents.disable', {
      agent_id: 'researcher', expected_revision: 2,
    }, metadata('role-deny-disable')),
    await host.call('agents.enable', {
      agent_id: 'researcher', expected_revision: 2,
    }, metadata('role-deny-enable')),
  ]
  for (const result of denied) {
    assert.equal(result.ok, false)
    assert.equal(result.error.code, 'ROLE_FORBIDDEN')
  }
  assert.deepEqual(env.counts(), beforeDenied)

  const builderAgain = await host.call('identity.current', {})
  const toBuilder = await host.call('identity.switchRole', {
    role: 'Builder', expected_revision: builderAgain.data.revision,
  }, metadata('role-to-builder'))
  assert.equal(toBuilder.ok, true, JSON.stringify(toBuilder.error))
  const draftStillThere = await host.call('agents.get', { agent_id: 'researcher' })
  assert.equal(draftStillThere.data.draft.revision, 1)
  const publishedAgain = await host.call('agents.publish', {
    draft_id: draft.data.draft_id, expected_revision: 1,
  }, metadata('role-publish-draft'))
  assert.equal(publishedAgain.ok, true, JSON.stringify(publishedAgain.error))
  assert.equal(publishedAgain.data.version_no, 2)

  const pi = await host.call('agents.get', { agent_id: 'pi' })
  assert.equal(pi.ok, true, JSON.stringify(pi.error))
  assert.equal(pi.data.builtin, true)
  assert.equal(pi.data.status, 'active')
  assert.equal(pi.data.current_version.agent_version_id, host.piVersion)
  const piItem = (await host.call('agents.list', {})).data.items.find(item => item.agent_id === 'pi')
  assert.equal(piItem.builtin, true)
  assert.equal(piItem.status, 'active')
  assert.equal(piItem.version_no, 1)
  assert.equal(piItem.has_draft, false)
  assert.equal(piItem.runtime, 'pi')

  const beforeReadonly = env.counts()
  const readonly = [
    await host.call('agents.disable', { agent_id: 'pi', expected_revision: pi.data.revision }, metadata('pi-disable')),
    await host.call('agents.enable', { agent_id: 'pi', expected_revision: pi.data.revision }, metadata('pi-enable')),
    await host.call('agents.publish', publishInput(ids.profileId, ids.modelPolicyId, {
      agent_id: 'pi', name: '篡改 Pi',
    }), metadata('pi-publish')),
    await host.call('agents.saveDraft', {
      ...draftBody(ids.profileId, ids.modelPolicyId), agent_id: 'pi', expected_revision: pi.data.revision,
    }, metadata('pi-draft')),
  ]
  for (const result of readonly) {
    assert.equal(result.ok, false)
    assert.equal(result.error.code, 'AGENT_READONLY')
  }
  assert.deepEqual(env.counts(), beforeReadonly)

  const piIds = env.sql(db => ({
    profile: db.prepare("SELECT catalog_version_id FROM agent_bindings WHERE agent_version_id = ? AND kind = 'profile'")
      .get(host.piVersion).catalog_version_id,
    model: db.prepare("SELECT catalog_version_id FROM agent_bindings WHERE agent_version_id = ? AND kind = 'model'")
      .get(host.piVersion).catalog_version_id,
  }))
  const inspired = await host.call('agents.saveDraft', draftBody(piIds.profile, piIds.model, {
    name: '我的 Pi 助手',
  }), metadata('pi-inspired-draft'))
  assert.equal(inspired.ok, true, JSON.stringify(inspired.error))
  assert.notEqual(inspired.data.agent_id, 'pi')
  const inspiredPublish = await host.call('agents.publish', {
    draft_id: inspired.data.draft_id, expected_revision: 1,
  }, metadata('pi-inspired-publish'))
  assert.equal(inspiredPublish.ok, true, JSON.stringify(inspiredPublish.error))
  assert.equal(inspiredPublish.data.label, '我的 Pi 助手')
  assert.equal(inspiredPublish.data.runtime, 'pi')
  assert.equal(inspiredPublish.data.profile.profile_version_id, piIds.profile)
  assert.equal(inspiredPublish.data.model_policy.model_policy_version_id, piIds.model)
  const inspiredDetail = await host.call('agents.get', { agent_id: inspired.data.agent_id })
  assert.equal(inspiredDetail.data.builtin, false)
  assert.equal(inspiredDetail.data.status, 'active')
  const piAfter = await host.call('agents.get', { agent_id: 'pi' })
  assert.equal(piAfter.data.status, 'active')
  assert.equal(piAfter.data.current_version.agent_version_id, host.piVersion)
})

test('agent list projects draft, active and disabled summaries with status filters and cursor paging', async t => {
  const env = await fixture(t)
  const host = env.open()
  const ids = seedAgentCatalog(host)
  env.advance(1000)
  const draft = await host.call('agents.saveDraft', draftBody(ids.profileId, ids.modelPolicyId, {
    name: '草稿助手', responsibility: '草稿职责',
  }), metadata('list-draft'))
  assert.equal(draft.ok, true, JSON.stringify(draft.error))
  env.advance(1000)
  const writer = await host.call('agents.publish', publishInput(ids.profileId, ids.modelPolicyId, {
    agent_id: 'writer', name: '写作助手', responsibility: '写作职责',
  }), metadata('list-writer'))
  assert.equal(writer.ok, true, JSON.stringify(writer.error))
  env.advance(1000)
  const reviewer = await host.call('agents.publish', publishInput(ids.profileId, ids.modelPolicyId, {
    agent_id: 'reviewer', name: '审核助手', responsibility: '审核职责',
  }), metadata('list-reviewer'))
  assert.equal(reviewer.ok, true, JSON.stringify(reviewer.error))
  env.advance(1000)
  const disabled = await host.call('agents.disable', {
    agent_id: 'reviewer', expected_revision: 2,
  }, metadata('list-disable-reviewer'))
  assert.equal(disabled.ok, true, JSON.stringify(disabled.error))

  const all = await host.call('agents.list', {})
  assert.equal(all.ok, true, JSON.stringify(all.error))
  assert.deepEqual(all.data.items.map(item => item.agent_id), ['pi', draft.data.agent_id, 'writer', 'reviewer'])
  assert.equal(all.data.next_cursor, null)

  const piItem = all.data.items[0]
  assert.equal(piItem.label, 'Pi')
  assert.equal(piItem.status, 'active')
  assert.equal(piItem.builtin, true)
  assert.equal(piItem.version_no, 1)
  assert.equal(piItem.has_draft, false)
  assert.equal(piItem.runtime, 'pi')
  assert.equal(piItem.agent_version_id, host.piVersion)
  assert.equal(piItem.responsibility, '')

  const draftItem = all.data.items[1]
  assert.equal(draftItem.agent_version_id, null)
  assert.equal(draftItem.status, 'draft')
  assert.equal(draftItem.builtin, false)
  assert.equal(draftItem.version_no, null)
  assert.equal(draftItem.has_draft, true)
  assert.equal(draftItem.label, '草稿助手')
  assert.equal(draftItem.responsibility, '草稿职责')
  assert.equal(draftItem.runtime, 'pi')
  assert.equal(draftItem.revision, 1)
  assert.equal(draftItem.updated_at, new Date(env.now() - 3000).toISOString())

  const writerItem = all.data.items[2]
  assert.equal(writerItem.status, 'active')
  assert.equal(writerItem.agent_version_id, writer.data.agent_version_id)
  assert.equal(writerItem.version_no, 1)
  assert.equal(writerItem.has_draft, false)
  assert.equal(writerItem.label, '写作助手')
  assert.equal(writerItem.responsibility, '写作职责')
  assert.equal(writerItem.runtime, 'pi')
  assert.equal(writerItem.revision, 2)
  assert.equal(writerItem.updated_at, new Date(env.now() - 2000).toISOString())

  const reviewerItem = all.data.items[3]
  assert.equal(reviewerItem.status, 'disabled')
  assert.equal(reviewerItem.agent_version_id, reviewer.data.agent_version_id)
  assert.equal(reviewerItem.version_no, 1)
  assert.equal(reviewerItem.has_draft, false)
  assert.equal(reviewerItem.label, '审核助手')
  assert.equal(reviewerItem.responsibility, '审核职责')
  assert.equal(reviewerItem.revision, 3)
  assert.equal(reviewerItem.updated_at, new Date(env.now() - 1000).toISOString())

  const drafts = await host.call('agents.list', { status: 'draft' })
  assert.deepEqual(drafts.data.items.map(item => item.agent_id), [draft.data.agent_id])
  const actives = await host.call('agents.list', { status: 'active' })
  assert.deepEqual(actives.data.items.map(item => item.agent_id), ['pi', 'writer'])
  const disabledItems = await host.call('agents.list', { status: 'disabled' })
  assert.deepEqual(disabledItems.data.items.map(item => item.agent_id), ['reviewer'])

  const firstPage = await host.call('agents.list', { limit: 2 })
  assert.deepEqual(firstPage.data.items.map(item => item.agent_id), ['pi', draft.data.agent_id])
  assert.equal(firstPage.data.next_cursor, draft.data.agent_id)
  const secondPage = await host.call('agents.list', { limit: 2, cursor: firstPage.data.next_cursor })
  assert.deepEqual(secondPage.data.items.map(item => item.agent_id), ['writer', 'reviewer'])
  assert.equal(secondPage.data.next_cursor, null)

  const activeFirst = await host.call('agents.list', { status: 'active', limit: 1 })
  assert.deepEqual(activeFirst.data.items.map(item => item.agent_id), ['pi'])
  assert.equal(activeFirst.data.next_cursor, 'pi')
  const activeSecond = await host.call('agents.list', {
    status: 'active', limit: 1, cursor: activeFirst.data.next_cursor,
  })
  assert.deepEqual(activeSecond.data.items.map(item => item.agent_id), ['writer'])
  assert.equal(activeSecond.data.next_cursor, null)
  const invalidCursor = await host.call('agents.list', { cursor: 'missing' })
  assert.equal(invalidCursor.ok, false)
  assert.equal(invalidCursor.error.code, 'INVALID_CURSOR')
})

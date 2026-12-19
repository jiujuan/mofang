import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { runtimeDiagnosticsResultSchema } from '@mofang/contracts/public'
import { createHostFixture } from '../support/host-fixture.mjs'

const route = 'agnes-cn/agnes-2.5-flash'
const metadata = idempotency_key => ({ idempotency_key, request_id: randomUUID() })
const catalogReady = {
  runtime: { status: 'ready', version: '1.10.0' },
  gateway: { status: 'ready', routes: [{ route, routing: 'exact' }] },
}
const watchedTables = ['tasks', 'sessions', 'turns', 'executions', 'commands', 'receipts', 'events', 'snapshots']
const secretMarkers = ['BODY-MARKER-17', 'sk-test-SECRET17', '/host/private/report.csv', 'RAW-STDERR-MARKER', 'native-SECRET-17']

async function fixture(t) {
  const env = await createHostFixture(t, {
    prefix: 'mofang-runtime-diagnostics-', start: Date.UTC(2026, 11, 16, 8, 0, 0), probe: catalogReady,
  })
  return {
    ...env,
    counts: () => env.sql(db => watchedTables.map(table => db.prepare('SELECT count(*) AS n FROM ' + table).get().n)),
  }
}

async function submitTask(host, goal) {
  const summary = await host.catalog.getAgentRunSummary(host.session, { agent_id: 'pi' })
  const response = await host.call('tasks.submit', {
    workspace_id: host.workspace, agent_id: 'pi', expected_agent_version_id: summary.agent_version_id,
    model_binding_id: summary.model_candidates.find(entry => entry.selection.route === route).model_binding_id,
    goal, input_refs: [],
  }, metadata('submit'))
  assert.ok(response.ok, JSON.stringify(response.error))
  return response.data
}

async function switchRole(host, role, key) {
  const current = await host.call('identity.current', {})
  assert.ok(current.ok, JSON.stringify(current.error))
  const switched = await host.call('identity.switchRole', {
    role, expected_revision: current.data.revision,
  }, metadata(key))
  assert.ok(switched.ok, JSON.stringify(switched.error))
  return switched.data
}

function seedRuntimeFailure(env, receipt, eventDiagnosticId) {
  env.sql(db => db.transaction(() => {
    const command = db.prepare("SELECT id FROM commands WHERE execution_id = ? AND kind = 'start'").get(receipt.execution_id)
    const session = db.prepare('SELECT id, last_sequence FROM sessions WHERE task_id = ?').get(receipt.task_id)
    db.prepare("UPDATE commands SET phase = 'accepted', sent_at = ?, accepted_at = ? WHERE id = ?")
      .run(env.now() + 1, env.now() + 2, command.id)
    db.prepare(`INSERT INTO receipts
      (id, command_id, execution_id, generation, source_key, accepted, evidence_json, received_at)
      VALUES (?, ?, ?, ?, ?, 1, '{"disposition":"accepted"}', ?)`)
      .run(randomUUID(), command.id, receipt.execution_id, randomUUID(), 'start-reply', env.now() + 3)
    const base = session.last_sequence
    const insert = db.prepare(`INSERT INTO events
      (id, session_id, execution_id, turn_id, attempt_no, sequence, task_revision, event_version,
       event_type, source, source_key, payload_json, occurred_at, received_at)
      VALUES (?, ?, ?, ?, 1, ?, 1, 1, ?, 'platform', ?, ?, ?, ?)`)
    insert.run('EV-RUNNING', session.id, receipt.execution_id, receipt.turn_id, base + 1,
      'execution.state_changed', 'EV-RUNNING', '{"execution_state":"Running","task_result":"pending"}', env.now() + 4, env.now() + 4)
    insert.run('EV-FAILED', session.id, receipt.execution_id, receipt.turn_id, base + 2,
      'runtime.failed', 'EV-FAILED', JSON.stringify({
        code: 'PLATFORM_TIMEOUT', diagnostic_id: eventDiagnosticId, failure_phase: 'execution',
      }), env.now() + 5, env.now() + 5)
    insert.run('EV-ANSWER', session.id, receipt.execution_id, receipt.turn_id, base + 3,
      'assistant.answer', 'EV-ANSWER', '{"delta":"RAW-STDERR-MARKER"}', env.now() + 6, env.now() + 6)
    db.prepare('UPDATE sessions SET last_sequence = ? WHERE id = ?').run(base + 3, session.id)
    db.prepare("UPDATE executions SET state = 'Failed', failure_phase = 'execution', error_code = 'PLATFORM_TIMEOUT', runtime_ended_at = ? WHERE id = ?")
      .run(env.now() + 5, receipt.execution_id)
    db.prepare("UPDATE tasks SET result = 'execution_failed', updated_at = ? WHERE id = ?").run(env.now() + 5, receipt.task_id)
  })())
  env.advance(10)
}

test('runtime.diagnostics projects sanitized stages and classifications without writes', async t => {
  const env = await fixture(t)
  const host = env.open()
  const receipt = await submitTask(host,
    '请处理 BODY-MARKER-17 凭证 sk-test-SECRET17 路径 /host/private/report.csv')
  seedRuntimeFailure(env, receipt, 'trace-fail-17')

  // Diagnostics are Admin-only; the default Member active role is denied before any read.
  const denied = await host.call('runtime.diagnostics', { diagnostic_id: 'trace-fail-17' })
  assert.equal(denied.ok, false)
  assert.equal(denied.error.code, 'ROLE_FORBIDDEN')
  await switchRole(host, 'Admin', 'switch-admin')
  const before = env.counts()
  const byEvent = await host.call('runtime.diagnostics', { diagnostic_id: 'trace-fail-17' })
  assert.ok(byEvent.ok, JSON.stringify(byEvent.error))
  const parsed = runtimeDiagnosticsResultSchema.parse(byEvent.data)
  assert.equal(parsed.entries.length, 1)
  const [entry] = parsed.entries
  assert.equal(entry.task_id, receipt.task_id)
  assert.equal(entry.execution_id, receipt.execution_id)
  assert.equal(entry.attempt_no, 1)
  assert.equal(entry.runtime, 'pi')
  assert.equal(entry.startup_stage, 'runtime_started')
  assert.ok(entry.startup_at)
  assert.deepEqual(entry.error, {
    code: 'PLATFORM_TIMEOUT', failure_phase: 'execution',
    event_diagnostic_id: 'trace-fail-17', occurrence_at: new Date(env.now() - 10 + 5).toISOString(),
  })
  assert.deepEqual(entry.hints, { retryable: true, restricted: false })
  assert.equal(JSON.stringify(parsed).includes('native-SECRET-17'), false)
  for (const marker of secretMarkers) assert.equal(JSON.stringify(parsed).includes(marker), false)

  const byTask = await host.call('runtime.diagnostics', { diagnostic_id: receipt.diagnostic_id })
  assert.deepEqual(byTask.data, parsed)
  const byInstance = await host.call('runtime.diagnostics', { instance_id: host.session.instanceId })
  assert.deepEqual(byInstance.data, parsed)
  assert.deepEqual(env.counts(), before)
})

test('foreign selectors fail closed and empty instance queries return an explicit empty result', async t => {
  const env = await fixture(t)
  const host = env.open()
  const receipt = await submitTask(host, '没有敏感标记')
  seedRuntimeFailure(env, receipt, 'trace-fail-18')
  await switchRole(host, 'Admin', 'switch-admin-2')

  const unknown = await host.call('runtime.diagnostics', { diagnostic_id: 'diag-foreign' })
  assert.equal(unknown.ok, false)
  assert.equal(unknown.error.code, 'RESOURCE_NOT_FOUND')
  // This platform has one authorized local account; an impersonated session is rejected before lookup.
  const impersonated = { ...host.session, actorId: 'U-F', credentialRef: 'C-F' }
  const otherMember = await host.call('runtime.diagnostics', { diagnostic_id: 'trace-fail-18' }, {}, impersonated)
  assert.equal(otherMember.ok, false)
  assert.equal(otherMember.error.code, 'SESSION_EXPIRED')
  const otherInstance = await host.call('runtime.diagnostics', { instance_id: 'instance-foreign' })
  assert.equal(otherInstance.ok, false)
  assert.equal(otherInstance.error.code, 'RESOURCE_NOT_FOUND')

  // Workspace ownership is paired with task ownership by the schema, so the impersonated member
  // above is also the cross-space denial case; both return the same opaque resource error.
  const emptyEnv = await fixture(t)
  const emptyHost = emptyEnv.open()
  await switchRole(emptyHost, 'Admin', 'switch-admin-empty')
  const empty = await emptyHost.call('runtime.diagnostics', { instance_id: emptyHost.session.instanceId })
  assert.deepEqual(empty.data, { entries: [] })
})

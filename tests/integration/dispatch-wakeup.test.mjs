// Event-driven dispatch wakeup: committed scheduling writes wake the coalescer immediately,
// while streamed progress and rolled-back transactions do not.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setTimeout } from 'node:timers'
import { test } from 'node:test'
import { createHostFixture } from '../support/host-fixture.mjs'

const route = 'agnes-cn/agnes-2.5-flash'
const catalogReady = {
  runtime: { status: 'ready', version: '1.10.0' },
  gateway: { status: 'ready', routes: [{ route, routing: 'exact' }] },
}
const metadata = idempotency_key => ({ idempotency_key, request_id: randomUUID() })

async function waitFor(predicate, timeoutMs = 1000) {
  const deadline = Date.now() + timeoutMs
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error('Timed out waiting for dispatch wakeup')
    await new Promise(resolve => setTimeout(resolve, 5))
  }
}

async function fixture(t, options = {}) {
  const env = await createHostFixture(t, {
    prefix: 'mofang-dispatch-wakeup-',
    start: Date.UTC(2026, 11, 15),
    probe: catalogReady,
    ...options,
  })
  return env
}

// Mimics the lifecycle binding: the fixture itself drives no timer, so any dispatch comes only
// from the committed-transaction wake signal.
function bindWakeup(host) {
  let calls = 0
  host.wakeup.bind(() => {
    calls += 1
    return host.execution.tick(host.session)
  })
  return { get calls() { return calls }, reset() { calls = 0 } }
}

async function submitTask(host, goal) {
  const summary = await host.catalog.getAgentRunSummary(host.session, { agent_id: 'pi' })
  const binding = summary.model_candidates.find(entry => entry.selection.route === route)
  const response = await host.call('tasks.submit', {
    workspace_id: host.workspace, agent_id: 'pi', expected_agent_version_id: summary.agent_version_id,
    model_binding_id: binding.model_binding_id, goal, input_refs: [],
  }, metadata(`submit-${randomUUID()}`))
  assert.equal(response.ok, true, JSON.stringify(response.error))
  return response.data
}

function finishExecution(host, env, start) {
  host.execution.receive({
    kind: 'worker.response', version: 1, generation: start.generation, command_id: start.command_id,
    command: 'start', execution_id: start.execution_id, revision: start.revision, ok: true,
  })
  host.execution.receive({
    kind: 'worker.report', version: 1, generation: start.generation, command_id: start.command_id,
    execution_id: start.execution_id, revision: start.revision, source_key: `finished-${randomUUID()}`,
    occurred_at: new Date(env.now()).toISOString(),
    run: { state: 'finished', evidence: {
      outcome: 'failed', evidence: 'owned_process_exited', exit_code: 1, signal: null,
    } },
  })
}

test('a committed submission wakes dispatch without polling', async t => {
  const env = await fixture(t)
  const host = env.open()
  const wake = bindWakeup(host)
  const task = await submitTask(host, '立即派发')
  await waitFor(() => env.outgoing.some(command => command.command === 'start'))
  assert.equal(env.outgoing.length, 1)
  assert.equal(env.outgoing[0].execution_id, task.execution_id)
  assert.ok(wake.calls >= 1)
})

test('progress batches and rolled-back transactions do not wake dispatch', async t => {
  const env = await fixture(t)
  const host = env.open()
  const wake = bindWakeup(host)
  const task = await submitTask(host, '检查假唤醒')
  await waitFor(() => env.outgoing.some(command => command.command === 'start'))
  const start = env.outgoing.find(command => command.command === 'start')
  assert.ok(start)
  wake.reset()

  for (let index = 0; index < 16; index += 1) {
    host.execution.receive({
      kind: 'worker.progress', version: 1, generation: start.generation, command_id: start.command_id,
      execution_id: start.execution_id, revision: start.revision, channel: 'answer', delta: 'x',
      source_key: `progress-${index}`, occurred_at: new Date(env.now()).toISOString(),
    })
  }
  assert.equal(wake.calls, 0)

  // Releasing a lease marks the dispatch wake inside the transaction; rolling back must not emit it.
  assert.throws(() => host.services.transaction(tx => {
    assert.equal(tx.leases.release(task.execution_id, env.now()), true)
    throw new Error('rollback')
  }), /rollback/)
  assert.equal(wake.calls, 0)
})

test('released execution slots wake the queued next task without polling', async t => {
  const env = await fixture(t)
  const host = env.open({ limits: { system: 1, workspace: 1, engine: 1 } })
  const wake = bindWakeup(host)
  const first = await submitTask(host, '第一个任务')
  const second = await submitTask(host, '第二个任务')
  await waitFor(() => env.outgoing.some(command => command.command === 'start'))
  const start = env.outgoing.find(command => command.command === 'start')
  assert.equal(start.execution_id, first.execution_id)
  assert.equal(env.outgoing.filter(command => command.command === 'start').length, 1)
  wake.reset()

  finishExecution(host, env, start)
  await waitFor(() => env.outgoing.some(command => command.command === 'start' && command.execution_id === second.execution_id))
  assert.ok(wake.calls >= 1)
})

test('released directory holds wake the coalescer after commit', async t => {
  const env = await fixture(t)
  const host = env.open()
  const wake = bindWakeup(host)
  const task = await submitTask(host, '目录锁唤醒')
  await waitFor(() => env.outgoing.some(command => command.command === 'start'))
  finishExecution(host, env, env.outgoing.find(command => command.command === 'start'))
  const hold = host.services.transaction(tx => tx.leases.acquireDirectoryHold({
    id: `apply-lease:${randomUUID()}`, executionId: task.execution_id,
    workerId: `workspace-apply:${randomUUID()}`, scopeId: 'local:directory-identity',
    now: env.now(), expiresAt: env.now() + 60_000,
  }))
  assert.ok(hold)
  wake.reset()
  assert.equal(host.services.transaction(tx => tx.leases.releaseDirectoryHold(hold.id, env.now())), true)
  await waitFor(() => wake.calls > 0)
  assert.equal(env.sql(db => db.prepare(
    "SELECT count(*) AS n FROM slot_holds WHERE lease_id = ? AND released_at IS NULL").get(hold.id).n), 0)
})

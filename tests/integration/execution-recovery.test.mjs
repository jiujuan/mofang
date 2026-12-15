import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { clearTimeout, setTimeout } from 'node:timers'
import { fileURLToPath, URL } from 'node:url'
import { createDesktopClient } from '../../apps/desktop/src/renderer/desktop-client.ts'
import { stageCandidate } from '../../apps/platform-host/src/stage-candidate.ts'
import {
  createExecutionControl, createLocalIdentity, createPiCatalog, createTaskOperations, createTaskQueue, initializePiPreset,
} from '../../packages/platform-core/dist/index.js'
import { openStorage } from '../../packages/storage/dist/sqlite/index.js'

const migrations = fileURLToPath(new URL('../../packages/storage/src/sqlite/migrations/', import.meta.url))
const route = 'agnes-cn/agnes-2.5-flash'
const metadata = (idempotency_key = randomUUID()) => ({ request_id: randomUUID(), idempotency_key })

async function setup(t) {
  const dir = await mkdtemp(join(tmpdir(), 'mofang-execution-recovery-'))
  const filename = join(dir, 'test.sqlite')
  let now = Date.UTC(2026, 11, 15)
  const stores = []
  const outgoing = []
  let proof
  let peer
  let inspection
  let stageAvailable = true
  let reportNumber = 0
  const hash = content => createHash('sha256').update(content).digest('hex')
  t.after(async () => {
    for (const close of stores) close()
    await rm(dir, { recursive: true, force: true })
  })
  function connect() {
    const connection = {
      generation: randomUUID(), isCurrent: () => peer === connection,
      send: message => outgoing.push(message),
      inspect: async command => {
        outgoing.push(command)
        return inspection && { kind: 'worker.response', version: 1, generation: command.generation,
          command_id: command.command_id, command: 'inspect', execution_id: command.execution_id,
          revision: command.revision, ok: true, run: inspection }
      },
    }
    peer = connection
  }
  connect()

  function open(hooks, limits) {
    const storage = openStorage(filename, migrations, hooks)
    stores.push(storage.close)
    const deps = { transaction: storage.transaction, clock: () => now, newId: randomUUID, hash }
    const identity = createLocalIdentity({ ...deps, read: storage.identity, verify: () => true })
    proof ??= { instanceId: identity.prepare().instanceId, credentialRef: randomUUID(),
      publicKey: 'P'.repeat(60), signature: '', pending: true }
    const session = identity.authenticate(randomUUID(), proof)
    assert.ok(session)
    initializePiPreset(deps, session)
    const catalog = createPiCatalog({ ...deps, probe: async () => ({
      runtime: { status: 'ready', version: '1.10.0' },
      gateway: { status: 'ready', routes: [{ route, routing: 'exact' }] },
    }) })
    const execution = createExecutionControl({
      ...deps, queue: createTaskQueue({ ...deps, catalog, ...(limits ? { limits } : {}) }), connection: () => peer,
      stage(id, text, digest) {
        if (!stageAvailable) throw new Error('Fixture storage unavailable')
        stageCandidate(dir, id, text, digest)
      },
    })
    const api = createTaskOperations({ ...deps, catalog, execution })
    return {
      storage, execution, api, session,
      async submit(goal = '合成测试问题', workspaceId) {
        const summary = await catalog.getAgentRunSummary(session, { agent_id: 'pi' })
        return api.submitTask(session, {
          workspace_id: workspaceId ?? storage.workspaces.findDefault(session.actorId).id,
          agent_id: 'pi', expected_agent_version_id: summary.agent_version_id,
          model_binding_id: summary.model_candidates.find(candidate => candidate.selection.route === route).model_binding_id,
          input_refs: [], goal,
        }, metadata())
      },
      createWorkspace(name) {
        return storage.transaction(tx => tx.workspaces.add({
          id: randomUUID(), ownerId: session.actorId, name, createdAt: now,
        }))
      },
      advance: () => execution.tick(session),
      get: task => api.getTask(session, { task_id: task.task_id }),
      stop: (task, intent) => api.cancelTask(session, { task_id: task.task_id, expected_revision: task.revision }, intent),
      events: (task, options = {}) => api.listSessionEvents(session, { session_id: task.session_id, ...options }),
      report(command, run, sourceKey = 'fixture-' + ++reportNumber) {
        const report = {
          kind: 'worker.report', version: 1, generation: command.generation, command_id: command.command_id,
          execution_id: command.execution_id, revision: command.revision, source_key: sourceKey,
          occurred_at: new Date(now).toISOString(), run,
        }
        execution.receive(report)
        return report
      },
    }
  }
  return { open, connect, outgoing, hash, dir, elapse: ms => { now += ms },
    disconnect() { peer = undefined },
    failStaging() { stageAvailable = false },
    inspection: state => { inspection = state } }
}

test('single-slot limits, durable stop before dispatch, duplicate evidence and cursor replay', async t => {
  const env = await setup(t)
  const host = env.open(undefined, { system: 1, workspace: 1, engine: 1 })
  const first = await host.submit()
  await Promise.all([host.advance(), host.advance()])
  const [start] = env.outgoing
  assert.equal(start.command, 'start')
  const running = host.report(start, { state: 'running' })
  host.execution.receive(running)
  const second = await host.submit('第二项')
  await host.advance()
  assert.equal(host.get(second).execution_state, 'Queued')
  assert.equal(env.outgoing.length, 1)
  const stopIntent = metadata()
  const active = host.get(first)
  const stopping = host.stop(active, stopIntent)
  assert.equal(stopping.execution_state, 'Interrupting')
  assert.equal(stopping.confirmed_stopped, null)
  assert.deepEqual(host.stop(active, stopIntent), stopping)
  assert.equal(env.outgoing.length, 1)
  await host.advance()
  await host.advance()
  const interrupt = env.outgoing[1]
  assert.equal(interrupt.command_id, stopping.command_id)
  assert.equal(env.outgoing.length, 2)
  host.report(interrupt, { state: 'finished', evidence: {
    evidence: 'settled_aborted', outcome: 'interrupted', interrupt_command_id: interrupt.command_id,
  } })
  assert.equal(host.get(first).execution_state, 'Interrupted')
  assert.equal(host.stop(active, stopIntent).confirmed_stopped, true)
  await host.advance()
  assert.equal(env.outgoing[2].execution_id, second.execution_id)
  const firstPage = host.events(first, { limit: 2 })
  const secondPage = host.events(first, { after_event_id: firstPage.next_cursor.event_id })
  assert.deepEqual([...firstPage.frames, ...secondPage.frames].map(frame => frame.event.sequence), [1, 2, 3, 4, 5, 6])
  assert.equal(host.events(first, { after_event_id: second.event_cursor.event_id }).frames[0].kind, 'gap')
  assert.throws(() => host.api.listSessionEvents({ ...host.session, actorId: randomUUID() }, { session_id: first.session_id }),
    { code: 'SESSION_EXPIRED' })
})

test('two tasks in default and custom workspaces overlap and stopping one leaves the others running', async t => {
  const env = await setup(t)
  const host = env.open()
  const first = await host.submit('并行一')
  env.elapse(10)
  const second = await host.submit('并行二')
  const custom = host.createWorkspace('并发空间')
  env.elapse(10)
  const third = await host.submit('并行三', custom.id)
  env.elapse(10)
  const fourth = await host.submit('并行四', custom.id)
  await host.advance()
  const starts = env.outgoing.filter(command => command.command === 'start')
  assert.equal(starts.length, 4)
  const startOf = task => starts.find(command => command.execution_id === task.execution_id)
  const firstStart = startOf(first)
  const secondStart = startOf(second)
  const thirdStart = startOf(third)
  const fourthStart = startOf(fourth)
  assert.ok(firstStart && secondStart && thirdStart && fourthStart)
  for (const command of [firstStart, secondStart, thirdStart, fourthStart]) {
    host.report(command, { state: 'running' })
    env.elapse(10)
  }
  for (const task of [first, second, third, fourth]) {
    assert.equal(host.get(task).execution_state, 'Running')
  }
  const active = host.get(first)
  const stopping = host.stop(active, metadata())
  assert.equal(stopping.execution_state, 'Interrupting')
  await host.advance()
  const interrupt = env.outgoing.find(command => command.command === 'interrupt' && command.execution_id === first.execution_id)
  assert.ok(interrupt)
  assert.equal(env.outgoing.filter(command => command.command === 'interrupt' &&
    command.execution_id !== first.execution_id).length, 0)
  host.report(interrupt, { state: 'finished', evidence: {
    evidence: 'settled_aborted', outcome: 'interrupted', interrupt_command_id: interrupt.command_id,
  } })
  assert.equal(host.get(first).execution_state, 'Interrupted')
  for (const task of [second, third, fourth]) {
    assert.equal(host.get(task).execution_state, 'Running')
  }
  host.execution.receive({
    kind: 'worker.progress', version: 1, generation: secondStart.generation, command_id: secondStart.command_id,
    execution_id: second.execution_id, revision: secondStart.revision, source_key: 'second-progress',
    occurred_at: new Date(Date.UTC(2026, 11, 15)).toISOString(), channel: 'answer', delta: '仍继续',
  })
  assert.equal(host.get(second).execution_state, 'Running')
  host.report(secondStart, { state: 'finished', evidence: {
    outcome: 'normal', evidence: 'settled_with_final_answer', actual_route: route, candidate_text: '第二项完成',
  } })
  assert.equal(host.get(second).execution_state, 'Finalizing')
  assert.equal(host.get(third).execution_state, 'Running')
  assert.equal(host.get(fourth).execution_state, 'Running')
  assert.equal(host.get(first).execution_state, 'Interrupted')
})

test('Unknown retains its slot until terminal evidence releases it for queued work', async t => {
  const env = await setup(t)
  const host = env.open()
  const first = await host.submit('保留名额一')
  const second = await host.submit('并行二')
  env.elapse(10)
  const third = await host.submit('等待名额三')
  await host.advance()
  const starts = () => env.outgoing.filter(command => command.command === 'start')
  assert.equal(starts().length, 2)
  assert.equal(host.get(third).execution_state, 'Queued')
  const firstStart = starts().find(command => command.execution_id === first.execution_id)
  const secondStart = starts().find(command => command.execution_id === second.execution_id)
  host.report(firstStart, { state: 'running' })
  host.report(secondStart, { state: 'running' })
  host.report(firstStart, {
    state: 'unknown', last_trusted_at: new Date(Date.UTC(2026, 11, 15)).toISOString(),
    evidence: { outcome: 'unknown', evidence: 'unconfirmed', reason: 'connection_lost' },
  })
  assert.equal(host.get(first).execution_state, 'Unknown')
  await host.advance()
  assert.equal(host.get(third).execution_state, 'Queued')
  assert.equal(starts().length, 2)
  host.report(firstStart, { state: 'finished', evidence: {
    outcome: 'failed', evidence: 'owned_process_exited', exit_code: 1, signal: null,
  } })
  assert.equal(host.get(first).execution_state, 'Failed')
  await host.advance()
  assert.equal(starts().length, 3)
  assert.equal(starts()[2].execution_id, third.execution_id)
})

test('a natural finish during a stop stages one verified candidate and preserves the source after reopening', async t => {
  const env = await setup(t)
  let host = env.open()
  const task = await host.submit()
  await host.advance()
  const [start] = env.outgoing
  host.report(start, { state: 'running' })
  const active = host.get(task)
  const intent = metadata()
  host.stop(active, intent)
  await host.advance()
  const text = '可信回答 🧪'
  const done = host.report(start, { state: 'finished', evidence: {
    evidence: 'settled_with_final_answer', outcome: 'normal', actual_route: route, candidate_text: text,
  } })
  host.execution.receive(done)
  const view = host.get(task)
  assert.equal(view.execution_state, 'Finalizing')
  assert.equal(view.runtime_outcome, 'normal')
  assert.equal(view.task_result, 'pending')
  assert.equal(host.stop(active, intent).confirmed_stopped, false)
  assert.equal(await readFile(join(env.dir, 'candidates', task.execution_id + '-' + env.hash(text) + '.candidate'), 'utf8'), text)
  assert.equal(host.events(task).frames.filter(frame => frame.event.event_type === 'runtime.finished').length, 1)
  assert.ok(!JSON.stringify(host.events(task)).includes(text))
  host.storage.close()
  env.connect()
  host = env.open()
  await host.advance()
  assert.equal(host.get(task).event_cursor.event_id, view.event_cursor.event_id)
  assert.deepEqual(env.outgoing.map(command => command.command), ['start', 'interrupt'])
})

test('timeout requires correlated cessation and missing stop evidence retains the slot', async t => {
  for (const confirmed of [true, false]) {
    await t.test(confirmed ? 'confirmed timeout' : 'unconfirmed timeout', async t => {
      const env = await setup(t)
      const host = env.open(undefined, { system: 1, workspace: 1, engine: 1 })
      const first = await host.submit()
      await host.advance()
      host.report(env.outgoing[0], { state: 'running' })
      const second = await host.submit()
      env.elapse(120_001)
      await host.advance()
      await host.advance()
      const interrupt = env.outgoing[1]
      assert.equal(interrupt.reason, 'timeout')
      if (confirmed) {
        host.report(interrupt, { state: 'finished', evidence: {
          evidence: 'settled_aborted', outcome: 'interrupted', interrupt_command_id: randomUUID(),
        } })
        assert.equal(host.get(first).execution_state, 'Interrupting')
        host.report(interrupt, { state: 'finished', evidence: {
          evidence: 'settled_aborted', outcome: 'interrupted', interrupt_command_id: interrupt.command_id,
        } })
        assert.equal(host.get(first).execution_state, 'TimedOut')
      } else {
        env.inspection({ state: 'interrupting' })
        env.elapse(8001)
        await host.advance()
        assert.equal(host.get(first).execution_state, 'Unknown')
        assert.equal(host.get(second).execution_state, 'Queued')
      }
      await host.advance()
      assert.equal(env.outgoing.filter(command => command.command === 'start').length, confirmed ? 2 : 1)
    })
  }
})

test('restart recovers an unsent claim and only inspects a possibly sent command', async t => {
  const env = await setup(t)
  let host = env.open()
  const task = await host.submit()
  host.storage.transaction(({ tasks }) => {
    const row = tasks.findOwned(host.session.actorId, task.task_id)
    tasks.change(row, { state: 'Preparing', now: Date.UTC(2026, 11, 15), eventId: randomUUID() })
  })
  host.storage.close()
  host = env.open()
  await host.advance()
  const [start] = env.outgoing
  assert.equal(start.command, 'start')
  host.storage.close()
  env.connect()
  host = env.open()
  env.inspection({ state: 'finished', evidence: { outcome: 'failed', evidence: 'owned_process_exited', exit_code: 0, signal: null } })
  await host.advance()
  host.report(start, { state: 'running' })
  assert.equal(host.get(task).execution_state, 'Unknown')
  assert.equal(host.get(task).task_result, 'pending')
  assert.deepEqual(env.outgoing.map(command => command.command), ['start', 'inspect'])
  assert.equal(env.outgoing[1].previous_generation, start.generation)
})

test('same-generation inspection can settle a lost report after disconnection', async t => {
  const env = await setup(t)
  const host = env.open()
  const task = await host.submit()
  await host.advance()
  host.report(env.outgoing[0], { state: 'running' })
  host.execution.disconnect()
  assert.equal(host.get(task).execution_state, 'Unknown')
  env.inspection({ state: 'finished', evidence: { outcome: 'failed', evidence: 'owned_process_exited', exit_code: 1, signal: null } })
  const view = await host.api.inspectTask(host.session, { task_id: task.task_id })
  assert.equal(view.execution_state, 'Failed')
  assert.equal(view.failure_phase, 'execution')
  assert.deepEqual(env.outgoing.map(command => command.command), ['start', 'inspect'])
})

test('normal runtime with a staged write failure does not become a delivery', async t => {
  const env = await setup(t)
  const host = env.open()
  const task = await host.submit()
  await host.advance()
  env.failStaging()
  host.report(env.outgoing[0], { state: 'finished', evidence: {
    outcome: 'normal', evidence: 'settled_with_final_answer', actual_route: null, candidate_text: '合成内容',
  } })
  const view = host.get(task)
  assert.equal(view.task_result, 'delivery_failed')
  assert.equal(view.runtime_outcome, 'normal')
  assert.equal(view.failure_phase, 'delivery')
  assert.equal(host.events(task).frames.at(-1).event.payload.execution_state, 'Failed')
})

test('watch resumes from its last committed cursor and stops following when access is revoked', async t => {
  const env = await setup(t)
  const host = env.open()
  const task = await host.submit()
  const received = []
  const cursors = []
  const completed = Promise.withResolvers()
  const failure = code => ({ ok: false, error: {
    code, phase: 'platform', message: 'Fixture', diagnostic_id: randomUUID(),
  } })
  const client = createDesktopClient({
    async listSessionEvents(input) {
      cursors.push(input.after_event_id)
      if (cursors.length === 2) return failure('PLATFORM_UNAVAILABLE')
      if (cursors.length === 3) {
        await host.advance()
        host.report(env.outgoing[0], { state: 'running' })
      }
      if (cursors.length === 4) return failure('SESSION_EXPIRED')
      return { ok: true, data: host.events(task, input) }
    },
  })
  const unwatch = client.watchSession({ session_id: task.session_id }, frame => {
    received.push(frame)
    if (frame.kind === 'access_revoked') completed.resolve()
  })
  t.after(unwatch)
  const timeout = setTimeout(() => completed.reject(new Error('Watch did not finish')), 4000)
  try {
    await completed.promise
    assert.deepEqual(cursors.slice(0, 3), [undefined, task.event_cursor.event_id, task.event_cursor.event_id])
    assert.deepEqual(received.map(frame => frame.kind), ['event', 'error', 'heartbeat', 'event', 'event', 'event', 'access_revoked'])
    assert.deepEqual(received.filter(frame => frame.kind === 'event').map(frame => frame.event.sequence), [1, 2, 3, 4])
  } finally {
    clearTimeout(timeout)
  }
})

test('assistant preview events advance the session cursor without changing the task revision', async t => {
  const env = await setup(t)
  const host = env.open()
  const task = await host.submit()
  await host.advance()
  const [start] = env.outgoing
  host.report(start, { state: 'running' })
  const running = host.get(task)
  const progress = (channel, delta, source_key, overrides = {}) => ({
    kind: 'worker.progress', version: 1, generation: start.generation, command_id: start.command_id,
    execution_id: start.execution_id, revision: start.revision, source_key,
    occurred_at: '2026-12-15T00:00:00.000Z', channel, delta, ...overrides,
  })
  host.execution.receive(progress('thinking', '先分析', 'preview-1'))
  host.execution.receive(progress('answer', '## 标题\n\n', 'preview-2'))
  host.execution.receive(progress('answer', '重复内容', 'preview-2'))
  host.execution.receive(progress('answer', '旧代际', 'preview-3', { generation: randomUUID() }))
  host.execution.receive(progress('answer', '旧修订', 'preview-4', { revision: start.revision - 1 }))
  const view = host.get(task)
  assert.equal(view.revision, running.revision)
  assert.equal(view.execution_state, 'Running')
  assert.equal(view.event_cursor.sequence, running.event_cursor.sequence + 2)
  const frames = host.events(task).frames
  const preview = frames.filter(frame => frame.event.event_type.startsWith('assistant.'))
  assert.deepEqual(preview.map(frame => [frame.event.event_type, frame.event.payload.delta, frame.task_revision]), [
    ['assistant.thinking', '先分析', running.revision],
    ['assistant.answer', '## 标题\n\n', running.revision],
  ])
  assert.equal(view.event_cursor.event_id, preview.at(-1).event.event_id)
  const page = host.events(task, { limit: 3 })
  const rest = host.events(task, { after_event_id: page.next_cursor.event_id })
  assert.deepEqual([...page.frames, ...rest.frames].map(frame => frame.event.sequence), frames.map(frame => frame.event.sequence))

  host.report(start, { state: 'finished', evidence: {
    evidence: 'settled_with_final_answer', outcome: 'normal', actual_route: null, candidate_text: '## 标题\n\n正文',
  } })
  const finalizing = host.get(task)
  host.execution.receive(progress('answer', '结束后', 'preview-5'))
  assert.equal(host.get(task).event_cursor.sequence, finalizing.event_cursor.sequence)
  assert.equal(host.events(task).frames.filter(frame => frame.event.event_type.startsWith('assistant.')).length, 2)
})

test('session change hints fire once per committed transaction and never for rollbacks or duplicates', async t => {
  const hints = []
  const env = await setup(t)
  const host = env.open({ onSessionChanged: sessionId => hints.push(sessionId) })
  const task = await host.submit()
  assert.deepEqual(hints, [task.session_id])
  await host.advance()
  const afterStart = hints.length
  assert.ok(afterStart > 1 && hints.every(id => id === task.session_id))
  assert.equal(host.get(task).execution_state, 'Starting')
  assert.throws(() => host.storage.transaction(tx => {
    const row = tx.tasks.findOwned(host.session.actorId, task.task_id)
    tx.tasks.change(row, { state: 'Running', now: Date.UTC(2026, 11, 15), eventId: randomUUID() })
    throw new Error('rollback')
  }), /rollback/)
  assert.equal(hints.length, afterStart)
  assert.equal(host.get(task).execution_state, 'Starting')
  const [start] = env.outgoing
  host.report(start, { state: 'running' })
  assert.equal(hints.length, afterStart + 1)
  const progress = {
    kind: 'worker.progress', version: 1, generation: start.generation, command_id: start.command_id,
    execution_id: start.execution_id, revision: start.revision, source_key: 'hint-progress-1',
    occurred_at: '2026-12-15T00:00:00.000Z', channel: 'answer', delta: '正文',
  }
  host.execution.receive(progress)
  assert.equal(hints.length, afterStart + 2)
  host.execution.receive(progress)
  assert.equal(hints.length, afterStart + 2)
})

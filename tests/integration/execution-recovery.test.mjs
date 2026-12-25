import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { clearTimeout, setTimeout } from 'node:timers'
import { createDesktopClient } from '@mofang/desktop/renderer/desktop-client'
import { stageCandidate } from '@mofang/storage/files'
import { transitionExecution } from '@mofang/platform-core'
import { createHostFixture } from '../support/host-fixture.mjs'

const route = 'agnes-cn/agnes-2.5-flash'
const metadata = (idempotency_key = randomUUID()) => ({ request_id: randomUUID(), idempotency_key })

async function setup(t) {
  const env = await createHostFixture(t, {
    prefix: 'mofang-execution-recovery-',
    start: Date.UTC(2026, 11, 15),
    probe: {
      runtime: { status: 'ready', version: '1.10.0' },
      gateway: { status: 'ready', routes: [{ route, routing: 'exact' }] },
    },
  })
  let stageAvailable = true
  let reportNumber = 0
  const failStaging = () => { stageAvailable = false }
  function open(hooks, limits) {
    const host = env.open({
      ...(hooks ?? {}),
      ...(limits ? { limits } : {}),
      recordInspect: true,
      stage(id, text, digest) {
        if (!stageAvailable) throw new Error('Fixture storage unavailable')
        stageCandidate(env.dataRoot, id, text, digest)
      },
    })
    return {
      api: host.tasks,
      session: host.session,
      storage: host.storage,
      execution: host.execution,
      async submit(goal = '合成测试问题', workspaceId) {
        const summary = await host.catalog.getAgentRunSummary(host.session, { agent_id: 'pi' })
        return host.tasks.submitTask(host.session, {
          workspace_id: workspaceId ?? host.workspace,
          agent_id: 'pi', expected_agent_version_id: summary.agent_version_id,
          model_binding_id: summary.model_candidates.find(candidate => candidate.selection.route === route).model_binding_id,
          input_refs: [], goal,
        }, metadata())
      },
      createWorkspace(name) {
        return host.storage.transaction(tx => tx.workspaces.add({
          id: randomUUID(), ownerId: host.session.actorId, name, createdAt: env.now(),
        }))
      },
      advance: () => host.execution.tick(host.session),
      get: task => host.tasks.getTask(host.session, { task_id: task.task_id }),
      stop: (task, intent) => host.tasks.cancelTask(host.session, {
        task_id: task.task_id, execution_id: task.execution_id, expected_revision: task.revision,
      }, intent),
      review: (input, intent) => host.tasks.createReview(host.session, input, intent),
      events: (task, options = {}) => host.tasks.listSessionEvents(host.session, { session_id: task.session_id, ...options }),
      messages: (task, options = {}) => host.tasks.listSessionMessages(host.session, { session_id: task.session_id, ...options }),
      timeline: (task, options = {}) => host.tasks.taskTimeline(host.session, { task_id: task.task_id, ...options }),
      continueTask: (task, message) => host.tasks.continueTask(host.session, {
        task_id: task.task_id, session_id: task.session_id, expected_turn_id: task.turn_id,
        message, input_refs: [],
      }, metadata()),
      report(command, run, sourceKey = 'fixture-' + ++reportNumber, extra = {}) {
        const report = {
          kind: 'worker.report', version: 1, generation: command.generation, command_id: command.command_id,
          execution_id: command.execution_id, revision: command.revision, source_key: sourceKey,
          occurred_at: new Date(env.now()).toISOString(), run, ...extra,
        }
        host.execution.receive(report)
        return report
      },
    }
  }
  return {
    open, connect: env.connect, outgoing: env.outgoing, hash: env.hash, dir: env.dataRoot, sql: env.sql,
    now: env.now, elapse: env.elapse, disconnect: env.disconnect,
    failStaging, inspection: env.inspection,
  }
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
  assert.equal(view.review_summary, '执行已自然结束，本次停止未生效。')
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
      env.elapse(300_001)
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
  host.storage.transaction(tx => {
    const row = tx.tasks.findOwned(host.session.actorId, task.task_id)
    transitionExecution(tx, row, { state: 'Preparing', now: Date.UTC(2026, 11, 15), eventId: randomUUID() })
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
  host.execution.flushProgress()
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
  host.execution.flushProgress()
  assert.equal(host.get(task).event_cursor.sequence, finalizing.event_cursor.sequence)
  assert.equal(host.events(task).frames.filter(frame => frame.event.event_type.startsWith('assistant.')).length, 2)
})

test('message boundaries persist in order and replay without changing task revision', async t => {
  const env = await setup(t)
  const host = env.open()
  const task = await host.submit()
  await host.advance()
  const [start] = env.outgoing
  host.report(start, { state: 'running' })
  const running = host.get(task)
  const progress = (sourceKey, phase, delta, messageId) => ({
    kind: 'worker.progress', version: 1, generation: start.generation, command_id: start.command_id,
    execution_id: start.execution_id, revision: start.revision, source_key: sourceKey,
    occurred_at: '2026-12-15T00:00:00.000Z', phase, channel: 'answer', delta,
    ...(messageId ? { message_id: messageId } : {}),
  })
  host.execution.receive(progress('boundary-1', 'start', '', 'E-1-m1'))
  host.execution.receive(progress('boundary-2', 'delta', '前半段', 'E-1-m1'))
  host.execution.receive(progress('boundary-3', 'end', '', 'E-1-m1'))
  host.execution.flushProgress()
  const view = host.get(task)
  assert.equal(view.revision, running.revision)
  assert.equal(view.event_cursor.sequence, running.event_cursor.sequence + 3)
  const frames = host.events(task).frames
  const preview = frames.filter(frame => frame.kind === 'event' && frame.event.event_type.startsWith('assistant.'))
  assert.deepEqual(preview.map(frame => [frame.event.event_type, frame.event.payload]), [
    ['assistant.message.start', { message_id: 'E-1-m1', channel: 'answer' }],
    ['assistant.answer', { delta: '前半段', message_id: 'E-1-m1' }],
    ['assistant.message.end', { message_id: 'E-1-m1', channel: 'answer' }],
  ])
  assert.ok(preview.every(frame => frame.task_revision === running.revision))
  const page = host.events(task, { limit: 3 })
  const rest = host.events(task, { after_event_id: page.next_cursor.event_id })
  assert.deepEqual([...page.frames, ...rest.frames].map(frame => frame.event.sequence), frames.map(frame => frame.event.sequence))
  host.report(start, { state: 'finished', evidence: {
    evidence: 'settled_with_final_answer', outcome: 'normal', actual_route: null, candidate_text: '前半段',
  } })
  const finalizing = host.get(task)
  host.execution.receive(progress('boundary-4', 'end', '', 'E-1-m1'))
  host.execution.flushProgress()
  assert.equal(host.get(task).event_cursor.sequence, finalizing.event_cursor.sequence)
  assert.equal(host.events(task).frames.filter(frame => frame.kind === 'event' && frame.event.event_type.startsWith('assistant.')).length, 3)
})

test('progress deltas inside one window commit in a single transaction and keep arrival order', async t => {
  const hints = []
  const env = await setup(t)
  const host = env.open({ onSessionChanged: sessionId => hints.push(sessionId) })
  const task = await host.submit()
  await host.advance()
  const [start] = env.outgoing
  host.report(start, { state: 'running' })
  const running = host.get(task)
  const before = hints.length
  const progress = (index, sourceKey = 'batch-' + index) => ({
    kind: 'worker.progress', version: 1, generation: start.generation, command_id: start.command_id,
    execution_id: start.execution_id, revision: start.revision, source_key: sourceKey,
    occurred_at: '2026-12-15T00:00:00.000Z', channel: index % 2 ? 'thinking' : 'answer',
    delta: '段' + index,
  })
  for (let index = 0; index < 12; index += 1) host.execution.receive(progress(index))
  host.execution.receive(progress(3, 'batch-2'))
  assert.equal(hints.length, before, 'progress is buffered until the window flushes')
  assert.equal(host.get(task).event_cursor.sequence, running.event_cursor.sequence)
  host.execution.flushProgress()
  assert.equal(hints.length, before + 1, 'the buffered window commits once')
  const view = host.get(task)
  assert.equal(view.event_cursor.sequence, running.event_cursor.sequence + 12)
  const previews = host.events(task).frames
    .filter(frame => frame.kind === 'event' && frame.event.event_type.startsWith('assistant.'))
    .map(frame => [frame.event.event_type, frame.event.payload.delta])
  assert.deepEqual(previews, Array.from({ length: 12 }, (_, index) => [
    index % 2 ? 'assistant.thinking' : 'assistant.answer', '段' + index,
  ]))

  // The next delta starts a new window; one arriving after the window flushes the first one.
  host.execution.receive(progress(12))
  env.elapse(150)
  host.execution.receive(progress(13))
  assert.equal(hints.length, before + 2)
  host.execution.flushProgress()
  assert.equal(hints.length, before + 3)
  assert.equal(host.get(task).event_cursor.sequence, running.event_cursor.sequence + 14)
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
    transitionExecution(tx, row, { state: 'Running', now: Date.UTC(2026, 11, 15), eventId: randomUUID() })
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
  host.execution.flushProgress()
  assert.equal(hints.length, afterStart + 2)
  host.execution.receive(progress)
  host.execution.flushProgress()
  assert.equal(hints.length, afterStart + 2)
})

test('multi-turn events replay by turn, gaps report trusted state, and per-turn projections stay scoped', async t => {
  const env = await setup(t)
  const host = env.open()
  const first = await host.submit('第一轮目标')
  await host.advance()
  const start1 = env.outgoing.find(command => command.command === 'start' && command.execution_id === first.execution_id)
  assert.ok(start1)
  host.report(start1, { state: 'running' })
  host.report(start1, { state: 'finished', evidence: {
    outcome: 'failed', evidence: 'settled_with_failure', code: 'invalid_answer',
  } })
  assert.equal(host.get(first).execution_state, 'Failed')
  env.elapse(10)
  const second = await host.continueTask(host.get(first), '第二轮目标')
  assert.equal(second.turn_no, 2)
  await host.advance()
  const start2 = env.outgoing.find(command => command.command === 'start' && command.execution_id === second.execution_id)
  assert.ok(start2)
  host.report(start2, { state: 'running' })
  host.report(start2, { state: 'finished', evidence: {
    outcome: 'failed', evidence: 'settled_with_failure', code: 'invalid_answer',
  } })

  const all = host.events(first)
  assert.equal(all.next_cursor, null)
  assert.ok(all.frames.every(frame => frame.kind === 'event'))
  const events = all.frames.map(frame => frame.event)
  assert.deepEqual(events.map(event => event.sequence), Array.from({ length: events.length }, (_, index) => index + 1))
  assert.ok(events.every(event => event.turn_id && event.task_id === first.task_id && event.session_id === first.session_id))
  assert.deepEqual([...new Set(events.map(event => event.turn_id))], [first.turn_id, second.turn_id])
  const firstTurnEvents = events.filter(event => event.turn_id === first.turn_id)
  const secondTurnEvents = events.filter(event => event.turn_id === second.turn_id)
  assert.ok(firstTurnEvents.length > 0 && secondTurnEvents.length > 0)
  assert.ok(Math.max(...firstTurnEvents.map(event => event.sequence)) <
    Math.min(...secondTurnEvents.map(event => event.sequence)))

  const paged = []
  let after
  do {
    const page = host.events(first, { limit: 2, ...(after ? { after_event_id: after } : {}) })
    paged.push(...page.frames)
    after = page.next_cursor?.event_id
  } while (after)
  assert.deepEqual(paged.map(frame => frame.event.sequence), events.map(event => event.sequence))

  const messages = host.messages(first)
  assert.deepEqual(messages.items.map(message => [message.turn_id, message.turn_no, message.role, message.kind]), [
    [first.turn_id, 1, 'user', 'answer'], [first.turn_id, 1, 'assistant', 'outcome_notice'],
    [second.turn_id, 2, 'user', 'answer'], [second.turn_id, 2, 'assistant', 'outcome_notice'],
  ])
  assert.equal(messages.items[0].content, '第一轮目标')
  assert.equal(messages.items[2].content, '第二轮目标')
  assert.match(messages.items[1].content, /invalid_answer/)
  assert.equal(messages.next_cursor, null)
  const firstPage = host.messages(first, { limit: 1 })
  assert.equal(firstPage.items.length, 1)
  assert.equal(firstPage.next_cursor, firstPage.items[0].message_id)
  const secondPage = host.messages(first, { cursor: firstPage.next_cursor })
  assert.deepEqual(secondPage.items.map(message => [message.role, message.kind]),
    [['assistant', 'outcome_notice'], ['user', 'answer'], ['assistant', 'outcome_notice']])
  assert.equal(secondPage.items[1].content, '第二轮目标')
  assert.equal(secondPage.next_cursor, null)
  assert.throws(() => host.messages(first, { cursor: randomUUID() }), { code: 'INVALID_CURSOR' })
  const secondTurnMessages = host.messages(first, { turn_id: second.turn_id }).items
  assert.deepEqual(secondTurnMessages.map(message => [message.role, message.kind]), [['user', 'answer'], ['assistant', 'outcome_notice']])
  assert.equal(secondTurnMessages[0].content, '第二轮目标')
  assert.throws(() => host.messages(first, { turn_id: randomUUID() }), { code: 'RESOURCE_NOT_FOUND' })

  const projection = host.timeline(first)
  assert.deepEqual(projection.turns.map(turn => [turn.turn_id, turn.turn_no, turn.status, turn.execution_state]), [
    [first.turn_id, 1, 'execution_failed', 'Failed'], [second.turn_id, 2, 'execution_failed', 'Failed'],
  ])
  for (const [index, turn] of projection.turns.entries()) {
    const turnId = index === 0 ? first.turn_id : second.turn_id
    assert.deepEqual(turn.messages.map(message => [message.role, message.kind]),
      [['user', 'answer'], ['assistant', 'outcome_notice']])
    assert.equal(turn.messages[0].text, index === 0 ? '第一轮目标' : '第二轮目标')
    assert.equal(turn.clarification, null)
    assert.ok(turn.progress.length > 0)
    assert.ok(turn.progress.every(event => event.turn_id === turnId && !event.event_type.startsWith('assistant.')))
    assert.deepEqual(turn.files, [])
    assert.deepEqual(turn.errors, [])
  }
  const onlySecond = host.timeline(first, { turn_id: second.turn_id })
  assert.deepEqual(onlySecond.turns.map(turn => turn.turn_id), [second.turn_id])
  assert.throws(() => host.timeline(first, { turn_id: randomUUID() }), { code: 'RESOURCE_NOT_FOUND' })

  // Missing retained events produce an explicit gap with the latest trusted snapshot.
  const seq1 = events.find(event => event.sequence === 1)
  const seq2 = events.find(event => event.sequence === 2)
  const seq3 = events.find(event => event.sequence === 3)
  env.sql(db => db.prepare('DELETE FROM events WHERE id = ?').run(seq2.event_id))
  const afterDeletion = host.events(first, { after_event_id: seq1.event_id })
  assert.equal(afterDeletion.frames[0].kind, 'gap')
  assert.deepEqual([afterDeletion.frames[0].from_sequence, afterDeletion.frames[0].to_sequence], [2, 2])
  assert.equal(afterDeletion.frames[0].snapshot.task_id, first.task_id)
  assert.equal(afterDeletion.frames[0].snapshot.execution_state, 'Failed')
  assert.equal(afterDeletion.frames.find(frame => frame.kind === 'event').event.sequence, 3)

  // Extra persisted payload fields are trimmed from public event projections.
  env.sql(db => db.prepare(`UPDATE events SET payload_json = json_set(payload_json, '$.private_field', 'PRIVATE-MARKER-17')
    WHERE id = ?`).run(seq3.event_id))
  const trimmed = host.events(first)
  assert.equal(JSON.stringify(trimmed).includes('PRIVATE-MARKER-17'), false)

  // Unknown event types surface a gap and never change the recorded outcome.
  const current = host.get(first)
  const unknownSequence = current.event_cursor.sequence + 1
  env.sql(db => db.transaction(() => {
    db.prepare(`INSERT INTO events
      (id, session_id, execution_id, turn_id, sequence, task_revision, event_version, event_type, source, source_key,
       payload_json, occurred_at, received_at)
      VALUES ('EV-UNKNOWN', ?, ?, ?, ?, ?, 1, 'future.kind', 'adapter', 'future-key', '{"private_field":"PRIVATE-MARKER-17"}', 1, 1)`)
      .run(first.session_id, current.execution_id, second.turn_id, unknownSequence, current.revision)
    db.prepare('UPDATE sessions SET last_sequence = ? WHERE id = ?').run(unknownSequence, first.session_id)
  })())
  const unknownReplay = host.events(first)
  assert.equal(unknownReplay.high_watermark.sequence, unknownSequence)
  const unknownTail = unknownReplay.frames.at(-1)
  assert.equal(unknownTail.kind, 'gap')
  assert.deepEqual([unknownTail.from_sequence, unknownTail.to_sequence], [unknownSequence, unknownSequence])
  assert.equal(JSON.stringify(unknownReplay).includes('future.kind'), false)
  assert.equal(JSON.stringify(unknownReplay).includes('PRIVATE-MARKER-17'), false)
  const unchanged = host.get(first)
  assert.equal(unchanged.execution_state, 'Failed')
  assert.equal(unchanged.task_result, 'execution_failed')
  assert.ok(host.timeline(first).turns.every(turn => turn.progress.every(event => event.event_type !== 'future.kind')))

  // Retention floor reports the lost range with a trusted snapshot and keeps replaying retained events.
  env.sql(db => db.prepare('UPDATE sessions SET replay_floor = 3 WHERE id = ?').run(first.session_id))
  const retained = host.events(first)
  assert.equal(retained.replay_floor, 3)
  assert.equal(retained.frames[0].kind, 'gap')
  assert.deepEqual([retained.frames[0].from_sequence, retained.frames[0].to_sequence], [1, 2])
  assert.equal(retained.frames[0].snapshot.task_id, first.task_id)
  assert.equal(retained.frames.find(frame => frame.kind === 'event').event.sequence, 3)
  const oldCursor = host.events(first, { after_event_id: seq1.event_id })
  assert.equal(oldCursor.frames[0].kind, 'gap')
  assert.deepEqual([oldCursor.frames[0].from_sequence, oldCursor.frames[0].to_sequence], [2, 2])
  assert.equal(oldCursor.frames.find(frame => frame.kind === 'event').event.sequence, 3)
})

test('multi-turn stop requests bind the current execution and old replays stay isolated', async t => {
  const env = await setup(t)
  const host = env.open()
  const first = await host.submit('第一轮目标')
  await host.advance()
  const firstStart = env.outgoing.find(command => command.command === 'start' && command.execution_id === first.execution_id)
  assert.ok(firstStart)
  host.report(firstStart, { state: 'running' })
  const active1 = host.get(first)
  const turn1StopKey = metadata('stop-turn-1')
  const stopping1 = host.stop(active1, turn1StopKey)
  assert.equal(stopping1.execution_id, first.execution_id)
  assert.equal(stopping1.execution_state, 'Interrupting')
  assert.equal(stopping1.confirmed_stopped, null)
  await host.advance()
  const interrupt1 = env.outgoing.find(command => command.command === 'interrupt' && command.execution_id === first.execution_id)
  assert.ok(interrupt1)
  assert.equal(interrupt1.command_id, stopping1.command_id)
  host.report(interrupt1, { state: 'finished', evidence: {
    evidence: 'settled_aborted', outcome: 'interrupted', interrupt_command_id: interrupt1.command_id,
  } })
  assert.equal(host.get(first).execution_state, 'Interrupted')

  const second = await host.continueTask(host.get(first), '第二轮目标')
  assert.equal(second.turn_no, 2)
  await host.advance()
  const secondStart = env.outgoing.filter(command => command.command === 'start').at(-1)
  assert.equal(secondStart.execution_id, second.execution_id)
  assert.equal(host.get(first).execution_state, 'Starting')

  const before = env.sql(db => ({
    events: db.prepare('SELECT count(*) AS n FROM events').get().n,
    commands: db.prepare('SELECT count(*) AS n FROM commands').get().n,
    requests: db.prepare('SELECT count(*) AS n FROM requests').get().n,
  }))
  const current = host.get(first)
  for (const [input, expected] of [
    [{ task_id: first.task_id, execution_id: first.execution_id, revision: current.revision }, 'EXECUTION_MISMATCH'],
    [{ task_id: first.task_id, execution_id: first.execution_id, revision: active1.revision }, 'EXECUTION_MISMATCH'],
    [{ task_id: first.task_id, execution_id: randomUUID(), revision: current.revision }, 'RESOURCE_NOT_FOUND'],
  ]) {
    assert.throws(() => host.stop(input, metadata('stop-old-or-forged')), { code: expected })
  }
  assert.deepEqual(env.sql(db => ({
    events: db.prepare('SELECT count(*) AS n FROM events').get().n,
    commands: db.prepare('SELECT count(*) AS n FROM commands').get().n,
    requests: db.prepare('SELECT count(*) AS n FROM requests').get().n,
  })), before)
  assert.equal(host.get(first).execution_state, 'Starting')
  const replayed = host.stop(active1, turn1StopKey)
  assert.equal(replayed.execution_id, first.execution_id)
  assert.equal(replayed.execution_state, 'Interrupted')
  assert.equal(replayed.confirmed_stopped, true)
  assert.notEqual(replayed.execution_id, second.execution_id)
  assert.equal(host.get(first).execution_state, 'Starting')
  assert.equal(env.sql(db => db.prepare(
    "SELECT count(*) AS n FROM commands WHERE execution_id = ? AND kind = 'interrupt'").get(second.execution_id).n), 0)

  host.report(secondStart, { state: 'running' })
  const active2 = host.get(first)
  const stop2 = host.stop(active2, metadata('stop-turn-2'))
  assert.equal(stop2.execution_id, second.execution_id)
  assert.equal(stop2.execution_state, 'Interrupting')
  await host.advance()
  const interrupt2 = env.outgoing.find(command => command.command === 'interrupt' && command.execution_id === second.execution_id)
  assert.ok(interrupt2)
  host.report(interrupt2, { state: 'finished', evidence: {
    evidence: 'settled_aborted', outcome: 'interrupted', interrupt_command_id: interrupt2.command_id,
  } })
  assert.equal(host.get(first).execution_state, 'Interrupted')
  assert.equal(host.get(first).execution_id, second.execution_id)
})

test('manual review requires valid evidence, respects revisions and blocks direct success', async t => {
  const env = await setup(t)
  const host = env.open(undefined, { system: 4, workspace: 4, engine: 4 })
  const task = await host.submit('待核查任务')
  await host.advance()
  const start = env.outgoing.find(command => command.command === 'start' && command.execution_id === task.execution_id)
  host.report(start, { state: 'running' })
  host.report(start, { state: 'unknown', last_trusted_at: new Date(Date.UTC(2026, 11, 15)).toISOString(),
    evidence: { outcome: 'unknown', evidence: 'unconfirmed', reason: 'connection_lost' } })
  const view = host.get(task)
  assert.equal(view.execution_state, 'Unknown')
  assert.deepEqual(view.allowed_actions, ['inspect', 'review'])
  const refs = env.sql(db => db.prepare('SELECT id FROM events WHERE execution_id = ? ORDER BY sequence')
    .all(task.execution_id).map(row => row.id))
  assert.ok(refs.length >= 2)
  const evidenceRef = refs.at(-1)
  const base = {
    execution_id: task.execution_id, expected_revision: view.revision, conclusion: 'unresolved',
    reason: '需要继续核对中断回执。', evidence_refs: [evidenceRef],
  }
  const reviewCount = () => env.sql(db => db.prepare('SELECT count(*) AS n FROM reviews').get().n)
  assert.throws(() => host.review({ ...base, evidence_refs: [randomUUID()] }, metadata('review-bad-evidence')),
    { code: 'REVIEW_EVIDENCE_INVALID' })
  assert.throws(() => host.review({ ...base, expected_revision: view.revision - 1 }, metadata('review-stale')),
    { code: 'REVISION_CONFLICT' })
  assert.throws(() => host.review({ ...base, conclusion: 'normal' }, metadata('review-normal-missing-candidate')),
    { code: 'REVIEW_EVIDENCE_INSUFFICIENT' })
  assert.throws(() => host.review({ ...base, conclusion: 'succeeded' }, metadata('review-bad-conclusion')),
    { code: 'REVIEW_NOT_ALLOWED' })
  assert.equal(reviewCount(), 0)
  assert.equal(host.get(task).execution_state, 'Unknown')

  const other = await host.submit('另一任务')
  await host.advance()
  const otherStart = env.outgoing.find(command => command.command === 'start' && command.execution_id === other.execution_id)
  host.report(otherStart, { state: 'running' })
  const otherEvent = env.sql(db => db.prepare(
    'SELECT id FROM events WHERE execution_id = ? ORDER BY sequence DESC LIMIT 1').get(other.execution_id).id)
  assert.throws(() => host.review({ ...base, evidence_refs: [otherEvent] }, metadata('review-foreign-evidence')),
    { code: 'REVIEW_EVIDENCE_INVALID' })
  assert.throws(() => host.review({
    execution_id: other.execution_id, expected_revision: host.get(other).revision, conclusion: 'failed',
    reason: '尝试核查仍在运行的任务。', evidence_refs: [otherEvent],
  }, metadata('review-running')), { code: 'REVIEW_NOT_ALLOWED' })
  assert.equal(reviewCount(), 0)

  const key = metadata('review-unresolved')
  const reviewed = host.review(base, key)
  assert.deepEqual({
    execution_id: reviewed.execution_id, task_id: reviewed.task_id, reviewer_id: reviewed.reviewer_id,
    expected_revision: reviewed.expected_revision, conclusion: reviewed.conclusion, reason: reviewed.reason,
    evidence_refs: reviewed.evidence_refs, created_at: reviewed.created_at, execution_state: reviewed.execution_state,
    task_result: reviewed.task_result, revision: reviewed.revision,
  }, {
    execution_id: task.execution_id, task_id: task.task_id, reviewer_id: host.session.actorId,
    expected_revision: view.revision, conclusion: 'unresolved', reason: base.reason,
    evidence_refs: [evidenceRef], created_at: new Date(env.now()).toISOString(), execution_state: 'Unknown',
    task_result: 'pending', revision: view.revision,
  })
  const stored = env.sql(db => db.prepare('SELECT * FROM reviews WHERE id = ?').get(reviewed.review_id))
  assert.equal(stored.reviewer_id, host.session.actorId)
  assert.equal(stored.execution_id, task.execution_id)
  assert.equal(stored.expected_revision, view.revision)
  assert.equal(stored.conclusion, 'unresolved')
  assert.equal(stored.reason, base.reason)
  assert.equal(stored.created_at, env.now())
  const evidence = JSON.parse(stored.evidence_json)
  assert.deepEqual(evidence.refs, [{ id: evidenceRef, kind: 'event' }])
  assert.equal(evidence.facts.state, 'Unknown')
  assert.equal(evidence.facts.candidate_sha256, null)
  assert.equal(JSON.stringify(stored).includes('待核查任务'), false)
  assert.deepEqual(host.review(base, key), reviewed)
  assert.throws(() => host.review({ ...base, conclusion: 'failed' }, key), { code: 'KEY_CONFLICT' })
  assert.equal(reviewCount(), 1)
  assert.equal(host.get(task).revision, view.revision)
})

test('review conclusions drive evidence-backed transitions without bypassing delivery', async t => {
  const env = await setup(t)
  const host = env.open(undefined, { system: 4, workspace: 4, engine: 4 })
  async function unknownTask(goal, { beforeRunning = false } = {}) {
    const task = await host.submit(goal)
    await host.advance()
    const start = env.outgoing.find(command => command.command === 'start' && command.execution_id === task.execution_id)
    if (!beforeRunning) host.report(start, { state: 'running' })
    host.report(start, { state: 'unknown', last_trusted_at: new Date(Date.UTC(2026, 11, 15)).toISOString(),
      evidence: { outcome: 'unknown', evidence: 'unconfirmed', reason: 'connection_lost' } })
    const view = host.get(task)
    assert.equal(view.execution_state, 'Unknown')
    const ref = env.sql(db => db.prepare(
      'SELECT id FROM events WHERE execution_id = ? ORDER BY sequence DESC LIMIT 1').get(task.execution_id).id)
    return { task, view, ref, start }
  }
  const review = (target, conclusion, overrides = {}, intent = metadata()) => host.review({
    execution_id: target.task.execution_id, expected_revision: host.get(target.task).revision,
    conclusion, reason: '依据已核验事件。', evidence_refs: [target.ref], ...overrides,
  }, intent)

  const normalTask = await unknownTask('恢复完整回复')
  const text = '# 恢复的完整回复 🧪'
  const normal = review(normalTask, 'normal', { candidate_text: text })
  assert.equal(normal.execution_state, 'Finalizing')
  assert.equal(normal.task_result, 'pending')
  assert.notEqual(normal.execution_state, 'Succeeded')
  const normalView = host.get(normalTask.task)
  assert.equal(normalView.execution_state, 'Finalizing')
  assert.equal(normalView.runtime_outcome, 'normal')
  assert.equal(normalView.task_result, 'pending')
  assert.equal(normalView.review_summary, null)
  const digest = env.hash(text)
  assert.equal(await readFile(join(env.dir, 'candidates', normalTask.task.execution_id + '-' + digest + '.candidate'), 'utf8'), text)
  const candidateReceipt = env.sql(db => db.prepare(`SELECT evidence_json, source_key FROM receipts
    WHERE execution_id = ? AND json_extract(evidence_json, '$.candidate_sha256') = ?`).get(normalTask.task.execution_id, digest))
  const candidateEvidence = JSON.parse(candidateReceipt.evidence_json)
  assert.equal(candidateEvidence.outcome, 'normal')
  assert.equal(candidateEvidence.source_event_id, normalView.event_cursor.event_id)
  assert.equal(candidateReceipt.source_key, normalView.event_cursor.event_id)
  assert.equal(env.sql(db => db.prepare('SELECT count(*) AS n FROM artifacts').get().n), 0)

  const runningTask = await unknownTask('仍在运行')
  const running = review(runningTask, 'running')
  assert.equal(running.execution_state, 'Running')
  assert.equal(host.get(runningTask.task).execution_state, 'Running')
  assert.throws(() => review(runningTask, 'failed'), { code: 'REVIEW_NOT_ALLOWED' })

  const stoppedTask = await unknownTask('确认已停止')
  const stopped = review(stoppedTask, 'stopped')
  assert.equal(stopped.execution_state, 'Interrupted')
  assert.equal(stopped.task_result, 'interrupted')

  const startedTask = await unknownTask('已经开始')
  assert.throws(() => review(startedTask, 'not_sent'), { code: 'REVIEW_NOT_ALLOWED' })

  const queuedTask = await unknownTask('未开始即失联', { beforeRunning: true })
  const notSent = review(queuedTask, 'not_sent')
  assert.equal(notSent.execution_state, 'Cancelled')
  assert.equal(notSent.task_result, 'cancelled')
  const startCommandAfterNotSent = env.sql(db => db.prepare(
    "SELECT phase, generation, sent_at AS sentAt FROM commands WHERE execution_id = ? AND kind = 'start'",
  ).get(queuedTask.task.execution_id))
  // 锁定等价重构基线；C 类疑似缺陷见文档 01 EX-3，本测试不代表最终产品策略
  assert.deepEqual(startCommandAfterNotSent, { phase: 'voided', generation: null, sentAt: null })

  const failedTask = await unknownTask('确认失败')
  const failInput = {
    execution_id: failedTask.task.execution_id, expected_revision: failedTask.view.revision,
    conclusion: 'failed', reason: '进程已退出。', evidence_refs: [failedTask.ref],
  }
  const failKey = metadata('review-failed')
  const failed = host.review(failInput, failKey)
  assert.equal(failed.execution_state, 'Failed')
  assert.equal(failed.task_result, 'execution_failed')
  assert.equal(host.get(failedTask.task).failure_phase, 'execution')
  assert.equal(host.get(failedTask.task).review_summary, 'review_confirmed_failure')
  const next = await host.continueTask(host.get(failedTask.task), '失败后继续')
  assert.equal(next.turn_no, 2)
  assert.deepEqual(host.review(failInput, failKey), failed)
})

test('multi-turn timeout stops only its own execution and review resolves pending confirmation', async t => {
  const env = await setup(t)
  const host = env.open(undefined, { system: 1, workspace: 1, engine: 1 })
  const first = await host.submit('第一轮完成')
  await host.advance()
  const start1 = env.outgoing.find(command => command.command === 'start' && command.execution_id === first.execution_id)
  host.report(start1, { state: 'running' })
  host.report(start1, { state: 'finished', evidence: {
    outcome: 'failed', evidence: 'owned_process_exited', exit_code: 1, signal: null,
  } })
  assert.equal(host.get(first).execution_state, 'Failed')

  const second = await host.continueTask(host.get(first), '第二轮超时')
  await host.advance()
  const start2 = env.outgoing.find(command => command.command === 'start' && command.execution_id === second.execution_id)
  assert.ok(start2)
  host.report(start2, { state: 'running' })
  const third = await host.submit('等待名额')
  await host.advance()
  assert.equal(host.get(third).execution_state, 'Queued')
  env.elapse(300_001)
  await host.advance()
  await host.advance()
  const interrupt = env.outgoing.find(command => command.command === 'interrupt' && command.execution_id === second.execution_id)
  assert.ok(interrupt)
  assert.equal(interrupt.reason, 'timeout')
  assert.equal(host.get(first).execution_state, 'Interrupting')
  env.inspection({ state: 'interrupting' })
  env.elapse(8001)
  await host.advance()
  const pending = host.get(first)
  assert.equal(pending.execution_state, 'Unknown')
  assert.equal(pending.task_result, 'pending')
  assert.equal(host.get(third).execution_state, 'Queued')
  await assert.rejects(host.continueTask(pending, '再一轮'), { code: 'TURN_AWAITING_CONFIRMATION' })
  assert.equal(env.outgoing.filter(command => command.command === 'start').length, 2)

  const evidenceRef = env.sql(db => db.prepare(
    'SELECT id FROM events WHERE execution_id = ? ORDER BY sequence DESC LIMIT 1').get(second.execution_id).id)
  assert.throws(() => host.review({
    execution_id: second.execution_id, expected_revision: pending.revision, conclusion: 'running',
    reason: '仍可运行。', evidence_refs: [evidenceRef],
  }, metadata('review-still-running')), { code: 'REVIEW_NOT_ALLOWED' })
  const resolved = host.review({
    execution_id: second.execution_id, expected_revision: pending.revision, conclusion: 'timed_out',
    reason: '中断回执确认已终止。', evidence_refs: [evidenceRef],
  }, metadata('review-timed-out'))
  assert.equal(resolved.execution_state, 'TimedOut')
  assert.equal(resolved.task_result, 'timed_out')
  assert.equal(host.get(first).execution_state, 'TimedOut')
  await host.advance()
  assert.equal(host.get(third).execution_state, 'Starting')
  assert.equal(env.outgoing.filter(command => command.command === 'start').length, 3)
})

test('restart recovery and inspect stay scoped to the current turn execution', async t => {
  const env = await setup(t)
  let host = env.open()
  const first = await host.submit('第一轮完成')
  await host.advance()
  const start1 = env.outgoing.find(command => command.command === 'start' && command.execution_id === first.execution_id)
  host.report(start1, { state: 'running' })
  host.report(start1, { state: 'finished', evidence: {
    outcome: 'failed', evidence: 'owned_process_exited', exit_code: 1, signal: null,
  } })
  assert.equal(host.get(first).execution_state, 'Failed')
  const second = await host.continueTask(host.get(first), '第二轮恢复')
  await host.advance()
  const start2 = env.outgoing.filter(command => command.command === 'start').at(-1)
  assert.equal(start2.execution_id, second.execution_id)
  host.report(start2, { state: 'running' })
  host.execution.disconnect()
  assert.equal(host.get(first).execution_state, 'Unknown')
  const oldEvents = env.sql(db => db.prepare('SELECT count(*) AS n FROM events WHERE execution_id = ?').get(first.execution_id).n)
  host.storage.close()
  host = env.open()
  env.inspection({ state: 'finished', evidence: {
    outcome: 'failed', evidence: 'owned_process_exited', exit_code: 2, signal: null,
  } })
  const inspected = await host.api.inspectTask(host.session, { task_id: first.task_id })
  assert.equal(inspected.execution_state, 'Failed')
  assert.equal(inspected.failure_phase, 'execution')
  assert.equal(inspected.task_result, 'execution_failed')
  assert.equal(inspected.turn_no, 2)
  assert.equal(inspected.execution_id, second.execution_id)
  assert.equal(env.outgoing.filter(command => command.command === 'start').length, 2)
  assert.equal(env.outgoing.filter(command => command.command === 'inspect').length, 1)
  assert.equal(env.sql(db => db.prepare('SELECT count(*) AS n FROM events WHERE execution_id = ?').get(first.execution_id).n), oldEvents)
  assert.deepEqual(host.timeline(first).turns.map(turn => [turn.turn_no, turn.status, turn.execution_state]),
    [[1, 'execution_failed', 'Failed'], [2, 'execution_failed', 'Failed']])
})

test('Pi runtime reports persist native session bindings without changing task IDs', async t => {
  const env = await setup(t)
  const host = env.open()
  const task = await host.submit('Pi 原生会话绑定')
  await host.advance()
  const start = env.outgoing.find(command => command.command === 'start' && command.execution_id === task.execution_id)
  host.report(start, { state: 'running' }, 'pi-running-1', { native_session_id: 'pi-session-native-1' })
  const runningBindings = host.storage.transaction(tx => tx.context.bindings(start.execution_id))
  assert.equal(runningBindings.length, 1)
  assert.deepEqual([runningBindings[0].runtime, runningBindings[0].nativeSessionId, runningBindings[0].endedAt],
    ['pi', 'pi-session-native-1', null])
  host.report(start, { state: 'finished', evidence: {
    outcome: 'normal', evidence: 'settled_with_final_answer', actual_route: route, candidate_text: 'Pi 回复',
  } }, 'pi-finished-1', { native_session_id: 'pi-session-native-1' })
  const settled = host.get(task)
  assert.equal(settled.task_id, task.task_id)
  assert.equal(settled.session_id, task.session_id)
  assert.equal(settled.execution_id, task.execution_id)
  assert.equal(settled.turn_id, task.turn_id)
  assert.equal(settled.execution_state, 'Finalizing')
  const bindings = host.storage.transaction(tx => tx.context.bindings(start.execution_id))
  assert.equal(bindings.length, 1)
  assert.deepEqual([bindings[0].runtime, bindings[0].nativeSessionId, bindings[0].endedAt], ['pi', 'pi-session-native-1', null])
  assert.equal(host.storage.transaction(tx => tx.context.bindingByNative('pi', 'pi-session-native-1').executionId),
    start.execution_id)
})

test('retried attempts survive restart while late old evidence, old stops and bindings stay isolated', async t => {
  const env = await setup(t)
  let host = env.open()
  const task = await host.submit('同轮重跑隔离')
  await host.advance()
  const start1 = env.outgoing.find(command => command.command === 'start' && command.execution_id === task.execution_id)
  assert.ok(start1)
  host.report(start1, { state: 'running' }, 'run-old', { native_session_id: 'pi-session-old' })
  const stopKey = metadata('stop-old')
  const stopRequest = host.get(task)
  const stopping = host.stop(stopRequest, stopKey)
  assert.equal(stopping.execution_state, 'Interrupting')
  await host.advance()
  const interrupt1 = env.outgoing.find(command => command.command === 'interrupt' && command.execution_id === task.execution_id)
  assert.ok(interrupt1)
  host.report(interrupt1, { state: 'finished', evidence: {
    evidence: 'settled_aborted', outcome: 'interrupted', interrupt_command_id: interrupt1.command_id,
  } })
  const failed = host.get(task)
  assert.equal(failed.execution_state, 'Interrupted')
  assert.deepEqual(failed.allowed_actions, ['retry'])
  const oldRows = env.sql(db => ({
    events: db.prepare('SELECT * FROM events WHERE execution_id = ? ORDER BY sequence').all(task.execution_id),
    commands: db.prepare('SELECT * FROM commands WHERE execution_id = ? ORDER BY id').all(task.execution_id),
    receipts: db.prepare('SELECT * FROM receipts WHERE execution_id = ? ORDER BY id').all(task.execution_id),
    bindings: db.prepare('SELECT * FROM runtime_session_bindings WHERE execution_id = ?').all(task.execution_id),
    snapshots: db.prepare('SELECT * FROM snapshots WHERE execution_id = ? ORDER BY kind').all(task.execution_id),
  }))
  assert.equal(oldRows.bindings.length, 1)
  assert.equal(oldRows.bindings[0].native_session_id, 'pi-session-old')

  env.elapse(10)
  const retried = await host.api.retryTask(host.session, {
    task_id: task.task_id, turn_id: task.turn_id, execution_id: task.execution_id,
    expected_revision: failed.revision,
  }, metadata('retry-1'))
  assert.equal(retried.attempt_no, 2)
  assert.notEqual(retried.execution_id, task.execution_id)
  assert.equal(retried.turn_id, task.turn_id)
  assert.equal(retried.session_id, task.session_id)
  assert.equal(retried.execution_state, 'Queued')

  // Restart from disk: only the queued new attempt is dispatched; old rows remain unchanged.
  const outgoingBefore = env.outgoing.length
  host.storage.close()
  host = env.open()
  await host.advance()
  const freshCommands = env.outgoing.slice(outgoingBefore)
  assert.deepEqual(freshCommands.map(command => [command.command, command.execution_id]), [['start', retried.execution_id]])
  const start2 = freshCommands[0]
  assert.equal(start2.plan.goal, '同轮重跑隔离')
  assert.deepEqual(Object.keys(start2.plan.context ?? {}).sort(), ['current_message_id', 'messages'])
  assert.equal(start2.plan.context.messages.at(-1).content, '同轮重跑隔离')
  assert.equal(host.get(task).execution_id, retried.execution_id)
  assert.equal(host.get(task).execution_state, 'Starting')
  assert.equal(host.get(task).attempt_no, 2)
  assert.deepEqual(env.sql(db => ({
    events: db.prepare('SELECT * FROM events WHERE execution_id = ? ORDER BY sequence').all(task.execution_id),
    commands: db.prepare('SELECT * FROM commands WHERE execution_id = ? ORDER BY id').all(task.execution_id),
    receipts: db.prepare('SELECT * FROM receipts WHERE execution_id = ? ORDER BY id').all(task.execution_id),
    bindings: db.prepare('SELECT * FROM runtime_session_bindings WHERE execution_id = ?').all(task.execution_id),
    snapshots: db.prepare('SELECT * FROM snapshots WHERE execution_id = ? ORDER BY kind').all(task.execution_id),
  })), oldRows)

  // The new attempt binds its own native session and never reuses the old thread.
  host.report(start2, { state: 'running' }, 'run-new', { native_session_id: 'pi-session-new' })
  const bindings = env.sql(db => db.prepare('SELECT execution_id, native_session_id, ended_at FROM runtime_session_bindings ORDER BY native_session_id').all())
  assert.deepEqual(bindings, [
    { execution_id: retried.execution_id, native_session_id: 'pi-session-new', ended_at: null },
    { execution_id: task.execution_id, native_session_id: 'pi-session-old', ended_at: null },
  ])
  assert.equal(host.get(task).execution_state, 'Running')

  // Late evidence, progress and replies from the old attempt are ignored by execution generation.
  const countBeforeLate = env.sql(db => db.prepare('SELECT count(*) AS n FROM events').get().n)
  const receiptBeforeLate = env.sql(db => db.prepare('SELECT count(*) AS n FROM receipts').get().n)
  host.report(start1, { state: 'finished', evidence: {
    outcome: 'failed', evidence: 'owned_process_exited', exit_code: 1, signal: null,
  } }, 'late-old-report')
  host.execution.receive({
    kind: 'worker.progress', version: 1, generation: start1.generation, command_id: start1.command_id,
    execution_id: task.execution_id, revision: start1.revision, channel: 'answer', delta: '迟到输出',
    source_key: 'late-old-progress', occurred_at: new Date(env.now()).toISOString(),
  })
  host.execution.receive({
    kind: 'worker.response', version: 1, generation: start1.generation, command_id: start1.command_id,
    command: 'start', execution_id: task.execution_id, revision: start1.revision, ok: true,
  })
  assert.equal(env.sql(db => db.prepare('SELECT count(*) AS n FROM events').get().n), countBeforeLate)
  assert.equal(env.sql(db => db.prepare('SELECT count(*) AS n FROM receipts').get().n), receiptBeforeLate)
  assert.equal(host.get(task).execution_state, 'Running')
  assert.equal(host.get(task).execution_id, retried.execution_id)

  // Replaying the old stop intent reports the old attempt and never touches the new one.
  const replayedStop = host.stop(stopRequest, stopKey)
  assert.equal(replayedStop.execution_id, task.execution_id)
  assert.equal(replayedStop.execution_state, 'Interrupted')
  assert.equal(replayedStop.confirmed_stopped, true)
  assert.equal(env.sql(db => db.prepare(
    "SELECT count(*) AS n FROM commands WHERE execution_id = ? AND kind = 'interrupt'").get(retried.execution_id).n), 0)
  assert.throws(() => host.stop({ ...failed, task_id: task.task_id, execution_id: task.execution_id,
    revision: host.get(task).revision }, metadata('stop-old-direct')), { code: 'EXECUTION_MISMATCH' })

  // Stopping the new attempt creates its own interrupt command bound to the new execution.
  const current = host.get(task)
  const stopNew = host.stop(current, metadata('stop-new'))
  assert.equal(stopNew.execution_id, retried.execution_id)
  assert.equal(stopNew.execution_state, 'Interrupting')
  await host.advance()
  const interrupt2 = env.outgoing.find(command => command.command === 'interrupt' && command.execution_id === retried.execution_id)
  assert.ok(interrupt2)
  assert.equal(interrupt2.command_id, stopNew.command_id)

  // Timeline and session replay project both attempts under the same turn with their attempt numbers.
  const timeline = host.timeline(task)
  assert.equal(timeline.turns.length, 1)
  const [turn] = timeline.turns
  assert.equal(turn.turn_id, task.turn_id)
  assert.equal(turn.attempt_no, 2)
  assert.equal(turn.execution_id, retried.execution_id)
  assert.equal(turn.execution_state, 'Interrupting')
  assert.deepEqual(turn.messages.map(message => [message.role, message.kind]), [
    ['user', 'answer'], ['assistant', 'outcome_notice'],
  ])
  const retriedFrame = turn.progress.find(frame => frame.event_type === 'task.retried')
  assert.ok(retriedFrame)
  assert.equal(retriedFrame.attempt_no, 2)
  assert.equal(retriedFrame.execution_id, retried.execution_id)
  assert.deepEqual(retriedFrame.payload, {
    attempt_no: 2, previous_execution_id: task.execution_id, execution_state: 'Queued',
  })
  assert.ok(turn.progress.some(frame => frame.execution_id === task.execution_id && frame.attempt_no === 1))
  assert.ok(turn.progress.some(frame => frame.execution_id === retried.execution_id && frame.attempt_no === 2))
  const replay = host.events(task)
  assert.ok(replay.frames.filter(frame => frame.kind === 'event').some(frame =>
    frame.event.event_type === 'task.retried' && frame.event.attempt_no === 2))
})

test('a length-limited answer is staged for delivery instead of failing the execution', async t => {
  const env = await setup(t)
  const host = env.open()
  const task = await host.submit('写一份长报告')
  await host.advance()
  const start = env.outgoing.find(command => command.command === 'start' && command.execution_id === task.execution_id)
  assert.ok(start)
  host.report(start, { state: 'running' })
  const text = '已达长度上限前生成的内容'
  host.execution.receive({
    kind: 'worker.progress', version: 1, generation: start.generation, command_id: start.command_id,
    execution_id: task.execution_id, revision: start.revision, source_key: 'length-progress',
    occurred_at: new Date(env.now()).toISOString(), channel: 'answer', delta: text,
  })
  host.report(start, { state: 'finished', evidence: {
    outcome: 'normal', evidence: 'settled_with_final_answer', actual_route: null, candidate_text: text,
  } })
  assert.equal(host.get(task).execution_state, 'Finalizing')
  assert.equal(host.events(task).frames.filter(frame => frame.event.event_type === 'runtime.failed').length, 0)
  assert.equal(await readFile(join(env.dir, 'candidates', task.execution_id + '-' + env.hash(text) + '.candidate'), 'utf8'), text)
})

test('unfinished terminal turns leave a resumable outcome notice that the next turn receives as context', async t => {
  const env = await setup(t)
  const host = env.open()
  const task = await host.submit('写一份长报告')
  await host.advance()
  const start1 = env.outgoing.find(command => command.command === 'start' && command.execution_id === task.execution_id)
  assert.ok(start1)
  host.report(start1, { state: 'running' })
  host.execution.receive({
    kind: 'worker.progress', version: 1, generation: start1.generation, command_id: start1.command_id,
    execution_id: task.execution_id, revision: start1.revision, source_key: 'notice-progress',
    occurred_at: new Date(env.now()).toISOString(), channel: 'answer',
    delta: '第一部分已经写完，凭证 sk-test-SECRET123456789 与路径 /Users/example/a.txt',
  })
  host.report(start1, { state: 'finished', evidence: {
    outcome: 'failed', evidence: 'settled_with_failure', code: 'request_failed',
  } })
  assert.equal(host.get(task).execution_state, 'Failed')

  const messages = host.messages(task).items
  assert.deepEqual(messages.map(message => [message.role, message.kind, message.sequence]), [
    ['user', 'answer', 1], ['assistant', 'outcome_notice', 2],
  ])
  assert.match(messages[1].content, /本轮执行未完成/)
  assert.match(messages[1].content, /request_failed/)
  assert.match(messages[1].content, /第一部分已经写完/)
  assert.equal(messages[1].content.includes('sk-test-SECRET123456789'), false)
  assert.equal(messages[1].content.includes('/Users/example/a.txt'), false)
  assert.equal(host.timeline(task).turns[0].messages.find(message => message.role === 'assistant').kind, 'outcome_notice')

  env.elapse(10)
  const second = await host.continueTask(host.get(task), '继续')
  assert.equal(second.turn_no, 2)
  await host.advance()
  const start2 = env.outgoing.filter(command => command.command === 'start' && command.execution_id === second.execution_id)[0]
  assert.ok(start2)
  const context = start2.plan.context
  assert.deepEqual(context.messages.map(message => [message.role, message.kind, message.sequence]), [
    ['user', 'answer', 1], ['assistant', 'outcome_notice', 2], ['user', 'answer', 3],
  ])
  assert.match(context.messages[1].content, /本轮执行未完成/)
  assert.equal(Object.hasOwn(context, 'snapshot'), false)

  // Stopping a running turn also records an unfinished notice in its assistant slot.
  host.report(start2, { state: 'running' })
  host.stop(host.get(task), metadata('stop-second'))
  await host.advance()
  const interrupt = env.outgoing.filter(command =>
    command.command === 'interrupt' && command.execution_id === second.execution_id)[0]
  assert.ok(interrupt)
  host.report(interrupt, { state: 'finished', evidence: {
    evidence: 'settled_aborted', outcome: 'interrupted', interrupt_command_id: interrupt.command_id,
  } })
  assert.equal(host.get(task).execution_state, 'Interrupted')
  const secondMessages = host.messages(task, { turn_id: second.turn_id }).items
  assert.deepEqual(secondMessages.map(message => [message.role, message.kind, message.sequence]), [
    ['user', 'answer', 3], ['assistant', 'outcome_notice', 4],
  ])
  assert.match(secondMessages[1].content, /已停止/)
})

test('same-turn retry keeps the previous attempt notice out of the prompt and a success replaces it', async t => {
  const env = await setup(t)
  const host = env.open()
  const task = await host.submit('重试替换提示')
  await host.advance()
  const start1 = env.outgoing.find(command => command.command === 'start' && command.execution_id === task.execution_id)
  assert.ok(start1)
  host.report(start1, { state: 'running' })
  host.report(start1, { state: 'finished', evidence: {
    outcome: 'failed', evidence: 'settled_with_failure', code: 'request_failed',
  } })
  const failed = host.get(task)
  assert.equal(failed.execution_state, 'Failed')
  assert.equal(host.messages(task).items.at(-1).kind, 'outcome_notice')

  env.elapse(10)
  const retried = await host.api.retryTask(host.session, {
    task_id: task.task_id, turn_id: task.turn_id, execution_id: task.execution_id,
    expected_revision: failed.revision,
  }, metadata('retry-notice'))
  await host.advance()
  const start2 = env.outgoing.filter(command => command.command === 'start' && command.execution_id === retried.execution_id)[0]
  assert.ok(start2)
  // Retry reuses the turn's fixed snapshot, so the failed attempt's notice must not leak into its prompt.
  assert.deepEqual(start2.plan.context.messages.map(message => [message.role, message.kind]), [['user', 'answer']])

  host.report(start2, { state: 'running' })
  host.report(start2, { state: 'finished', evidence: {
    outcome: 'normal', evidence: 'settled_with_final_answer', actual_route: route, candidate_text: '重试后的完整回答',
  } })
  const after = host.messages(task).items
  assert.deepEqual(after.map(message => [message.role, message.kind, message.sequence]), [
    ['user', 'answer', 1], ['assistant', 'answer', 2],
  ])
  assert.equal(after[1].content, '重试后的完整回答')
})

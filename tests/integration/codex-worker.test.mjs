import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, URL } from 'node:url'
import { test } from 'node:test'
import { setTimeout } from 'node:timers'
import { createRuntimeWorker } from '../../packages/runtime/dist/runner/index.js'
import { parseWorkerReport, parseWorkerResponse, workerProgressSchema } from '../../packages/contracts/dist/internal/index.js'
import { routes } from '../../tooling/probes/pi-rpc.mjs'
import { launchCodex } from '../../tooling/probes/codex-rpc.mjs'

const codexPeer = fileURLToPath(new URL('../fixtures/runtime/codex/app-server-peer.mjs', import.meta.url))
const piPeer = fileURLToPath(new URL('../fixtures/runtime/pi/worker-peer.mjs', import.meta.url))
const route = routes[0]
const { AbortSignal } = globalThis
const terminal = report => report.run.state === 'finished' || report.run.state === 'unknown'

function contextWindow() {
  return {
    schema_version: 1, turn_id: 'T-1', turn_no: 2,
    snapshot: { actor_id: 'U-1', instance_id: 'I-1', workspace_id: 'W-1', auth_version: 1, security_epoch: 1, input_refs: [] },
    snapshot_digest: 'a'.repeat(64),
    messages: [
      { message_id: 'M-1', turn_id: 'T-1', role: 'user', sequence: 1, content: '第一轮问题' },
      { message_id: 'M-2', turn_id: 'T-1', role: 'assistant', sequence: 2, content: '第一轮回答' },
      { message_id: 'M-3', turn_id: 'T-1', role: 'user', sequence: 3, content: '第二轮问题' },
    ],
    current_message_id: 'M-3', input_refs: [], artifact_refs: [], authorization: null,
  }
}

async function codexFixture(t, scenario, { found, find, codex: codexOverrides = {} } = {}, onProgress) {
  const parent = await mkdtemp(join(await realpath(tmpdir()), 'mofang-codex-test-'))
  await writeFile(join(parent, 'codex-scenario.txt'), scenario)
  const generation = randomUUID()
  const reports = []
  const listeners = new Set()
  const worker = createRuntimeWorker(generation, report => {
    reports.push(report)
    for (const listener of listeners) listener(report)
  }, {
    execution: {
      codex: {
        parent,
        ...(find ? { find } : { find: async () => found ?? { entry: codexPeer, version: '0.171.0' } }),
        launch: launchCodex,
        ...codexOverrides,
      },
    },
    ...(onProgress ? { onProgress } : {}),
  })
  t.after(async () => {
    await worker.close()
    await rm(parent, { recursive: true, force: true })
  })
  const command = (details = {}) => ({
    kind: 'worker.command', version: 1, generation, command_id: randomUUID(), ...details,
  })
  const start = (plan = {}) => command({
    command: 'start', execution_id: randomUUID(), revision: 3,
    plan: {
      runtime: 'codex', runtime_profile_id: 'codex-profile', model_binding_id: 'binding', route, goal: '示例正文',
      ...plan,
    },
  })
  const followup = (item, kind, details = {}) => command({
    command: kind, execution_id: item.execution_id, revision: kind === 'interrupt' ? item.revision + 1 : item.revision,
    ...(kind === 'interrupt' ? { reason: 'user_request' } : {}), ...details,
  })
  async function waitReport(item, predicate = terminal) {
    const matches = report => report.execution_id === item.execution_id && predicate(report)
    const prior = reports.find(matches)
    if (prior) return prior
    const signal = AbortSignal.timeout(8000)
    return new Promise((resolve, reject) => {
      const abort = () => {
        listeners.delete(listener)
        reject(new Error('Expected Worker report did not arrive'))
      }
      function listener(report) {
        if (!matches(report)) return
        signal.removeEventListener('abort', abort)
        listeners.delete(listener)
        resolve(report)
      }
      listeners.add(listener)
      signal.addEventListener('abort', abort, { once: true })
    })
  }
  const observed = async () => (await readFile(join(parent, 'codex-observed.jsonl'), 'utf8'))
    .trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
  async function clean() {
    assert.equal((await readdir(parent)).some(file => file.startsWith('mofang-codex-')), false)
  }
  return { command, start, followup, worker, reports, waitReport, observed, clean, parent, generation }
}

test('Codex completes a turn with context input, native thread binding and isolated process', async t => {
  const f = await codexFixture(t, 'normal')
  const a = f.start({ goal: '旧目标', instructions: '旧说明', context: contextWindow() })
  const first = await f.worker.handle(a)
  assert.equal(parseWorkerResponse(first, a)?.ok, true)
  assert.deepEqual(await f.worker.handle(a), first)
  const final = await f.waitReport(a)
  assert.ok(parseWorkerReport(final, a))
  assert.equal(final.native_session_id, 'thread-fixture-1')
  assert.deepEqual(final.diagnostics, ['stderr_truncated'])
  assert.deepEqual(final.run, { state: 'finished', evidence: {
    outcome: 'normal', evidence: 'settled_with_final_answer', actual_route: null, candidate_text: '收到 😀',
  } })
  assert.deepEqual(f.reports.map(report => report.run.state), ['preparing', 'starting', 'running', 'finished'])
  assert.equal(new Set(f.reports.map(report => report.source_key)).size, f.reports.length)
  assert.ok(f.reports.slice(1).every(report => report.native_session_id === 'thread-fixture-1'))
  assert.doesNotMatch(JSON.stringify(f.reports), /第一轮问题|第二轮问题|示例正文|opaque private/)
  assert.deepEqual((await f.worker.handle(f.followup(a, 'inspect'))).run, final.run)

  const observed = await f.observed()
  const launches = observed.filter(item => item.type === 'launch')
  assert.equal(launches.length, 1)
  const [launch] = launches
  assert.match(launch.cwd, /mofang-codex-/)
  assert.deepEqual(launch.argv, ['app-server'])
  assert.equal(launch.codexHome, join(launch.cwd, 'codex-home'))
  assert.equal(launch.privateEnvironment, true)
  const allowedKeys = /^(systemroot|windir|systemdrive|path|home|homedrive|homepath|logonserver|userdomain|username|userprofile|appdata|localappdata|xdg_config_home|xdg_data_home|xdg_cache_home|codex_home|pwd|temp|tmp|tmpdir|no_color)$/i
  const harnessKeys = /^(LSBOX_|SANDBOX_IPC_TRACE_)/
  assert.deepEqual(launch.env.filter(key => !allowedKeys.test(key) && !harnessKeys.test(key)), [])
  const requests = observed.filter(item => item.type === 'request')
  assert.deepEqual(requests.map(item => item.method), ['initialize', 'thread/start', 'turn/start'])
  assert.deepEqual(observed.filter(item => item.type === 'notification').map(item => item.method), ['initialized'])
  const thread = requests.find(item => item.method === 'thread/start')
  assert.deepEqual(thread.params, { cwd: launch.cwd, model: route, approvalPolicy: 'never', sandbox: 'read-only' })
  const turn = requests.find(item => item.method === 'turn/start')
  assert.deepEqual(turn.params.input, [
    { type: 'text', text: '[user]\n第一轮问题' },
    { type: 'text', text: '[assistant]\n第一轮回答' },
    { type: 'text', text: '第二轮问题' },
  ])
  await f.clean()
})

test('Codex maps streaming previews and follows changed native thread identifiers', async t => {
  await t.test('streams thinking and answer', async t => {
    const progress = []
    const f = await codexFixture(t, 'stream', {}, item => progress.push(item))
    const a = f.start()
    assert.equal((await f.worker.handle(a)).ok, true)
    const final = await f.waitReport(a)
    assert.deepEqual(final.run, { state: 'finished', evidence: {
      outcome: 'normal', evidence: 'settled_with_final_answer', actual_route: null, candidate_text: '## 标题\n\n正文内容',
    } })
    assert.ok(progress.length >= 2)
    for (const item of progress) {
      assert.deepEqual(workerProgressSchema.parse(item), item)
      assert.equal(item.generation, f.generation)
      assert.equal(item.command_id, a.command_id)
      assert.equal(item.execution_id, a.execution_id)
      assert.equal(item.revision, a.revision)
    }
    const joined = channel => progress.filter(item => item.channel === channel).map(item => item.delta).join('')
    assert.equal(joined('thinking'), '先分析问题。')
    assert.equal(joined('answer'), '## 标题\n\n正文内容')
    assert.equal(new Set(progress.map(item => item.source_key)).size, progress.length)
    assert.doesNotMatch(JSON.stringify(f.reports), /先分析问题/)
    await f.clean()
  })
  await t.test('native thread identifier change is reported as a new binding id', async t => {
    const f = await codexFixture(t, 'thread_changed')
    const a = f.start()
    assert.equal((await f.worker.handle(a)).ok, true)
    const final = await f.waitReport(a)
    assert.equal(final.run.state, 'finished')
    assert.equal(final.native_session_id, 'thread-fixture-2')
    const ids = f.reports.map(report => report.native_session_id).filter(Boolean)
    assert.ok(ids.includes('thread-fixture-1'))
    assert.ok(ids.includes('thread-fixture-2'))
    await f.clean()
  })
})

test('Codex rejects tool and approval paths, classifies failures and never leaks native errors', async t => {
  const cases = [
    ['tool', { outcome: 'failed', evidence: 'settled_with_failure', code: 'invalid_answer' }],
    ['approval', { outcome: 'failed', evidence: 'settled_with_failure', code: 'invalid_answer' }],
    ['failed', { outcome: 'failed', evidence: 'settled_with_failure', code: 'request_failed' }],
    ['exit', { outcome: 'failed', evidence: 'owned_process_exited', exit_code: 3, signal: null }],
    ['bad_protocol', { outcome: 'failed', evidence: 'not_started', code: 'rpc_setup_failed' }],
    ['empty_thread', { outcome: 'failed', evidence: 'not_started', code: 'rpc_setup_failed' }],
  ]
  for (const [scenario, expected] of cases) {
    await t.test(scenario, async t => {
      const f = await codexFixture(t, scenario)
      const a = f.start()
      assert.equal((await f.worker.handle(a)).ok, true)
      const final = await f.waitReport(a)
      assert.deepEqual(final.run.evidence, expected)
      const observed = await f.observed()
      if (scenario === 'approval') {
        const response = observed.find(item => item.type === 'response_from_client')
        assert.equal(response.id, 'srv-1')
        assert.equal(response.error.code, -32601)
      }
      if (scenario === 'bad_protocol' || scenario === 'empty_thread') {
        assert.equal(observed.some(item => item.method === 'turn/start'), false)
      }
      if (scenario === 'bad_protocol') {
        assert.equal(observed.some(item => item.method === 'thread/start'), false)
      }
      assert.doesNotMatch(JSON.stringify(f.reports), /opaque error|429|示例正文/)
      await f.clean()
    })
  }
  await t.test('newer engine version above the floor runs', async t => {
    const f = await codexFixture(t, 'normal', { found: { entry: codexPeer, version: '0.172.0' } })
    const a = f.start()
    assert.equal((await f.worker.handle(a)).ok, true)
    const final = await f.waitReport(a)
    assert.equal(final.run.state, 'finished')
    assert.equal(final.run.evidence.outcome, 'normal')
    await f.clean()
  })
  await t.test('incompatible engine version never launches', async t => {
    const f = await codexFixture(t, 'normal', { found: { entry: codexPeer, version: '0.51.0' } })
    const a = f.start()
    assert.equal((await f.worker.handle(a)).ok, true)
    const final = await f.waitReport(a)
    assert.deepEqual(final.run.evidence, { outcome: 'failed', evidence: 'not_started', code: 'runtime_unavailable' })
    await assert.rejects(f.observed(), { code: 'ENOENT' })
  })
})

test('Codex stops before prompt and isolates stop to one execution across engines and rounds', async t => {
  await t.test('stop before prompt', async t => {
    const f = await codexFixture(t, 'normal', {
      find: () => new Promise(resolve => {
        const timer = setTimeout(() => resolve({ entry: codexPeer, version: '0.171.0' }), 200)
        timer.unref?.()
      }),
    })
    const start = f.start()
    await f.worker.handle(start)
    const stop = f.followup(start, 'interrupt')
    assert.equal((await f.worker.handle(stop)).ok, true)
    const final = await f.waitReport(start)
    assert.deepEqual(final.run.evidence, {
      outcome: 'interrupted', evidence: 'stopped_before_prompt', interrupt_command_id: stop.command_id,
    })
    await assert.rejects(f.observed(), { code: 'ENOENT' })
  })
  await t.test('stops only the targeted execution', async t => {
    const piParent = await mkdtemp(join(await realpath(tmpdir()), 'mofang-street-pi-'))
    const codexParent = await mkdtemp(join(await realpath(tmpdir()), 'mofang-street-codex-'))
    await writeFile(join(piParent, 'peer.txt'), 'stop')
    await writeFile(join(codexParent, 'codex-scenario.txt'), 'hold')
    const generation = randomUUID()
    const reports = []
    const listeners = new Set()
    const worker = createRuntimeWorker(generation, report => {
      reports.push(report)
      for (const listener of listeners) listener(report)
    }, {
      execution: {
        parent: piParent,
        find: async () => ({ entry: piPeer, version: '1.10.0' }),
        locateGateway: async () => ({ origin: 'http://127.0.0.1:1', accountPin: 'agnes-cn/fixture' }),
        codex: { parent: codexParent, find: async () => ({ entry: codexPeer, version: '0.171.0' }) },
      },
    })
    t.after(async () => {
      await worker.close()
      await rm(piParent, { recursive: true, force: true })
      await rm(codexParent, { recursive: true, force: true })
    })
    const command = (details = {}) => ({
      kind: 'worker.command', version: 1, generation, command_id: randomUUID(), ...details,
    })
    const start = (runtime, goal) => command({
      command: 'start', execution_id: randomUUID(), revision: 3,
      plan: { runtime, runtime_profile_id: runtime + '-profile', model_binding_id: 'binding', route, goal },
    })
    const interrupt = item => command({
      command: 'interrupt', execution_id: item.execution_id, revision: item.revision + 1, reason: 'user_request',
    })
    async function waitReport(item, predicate = terminal) {
      const matches = report => report.execution_id === item.execution_id && predicate(report)
      const prior = reports.find(matches)
      if (prior) return prior
      const signal = AbortSignal.timeout(8000)
      return new Promise((resolve, reject) => {
        const abort = () => { listeners.delete(listener); reject(new Error('Expected Worker report did not arrive')) }
        function listener(report) {
          if (!matches(report)) return
          signal.removeEventListener('abort', abort)
          listeners.delete(listener)
          resolve(report)
        }
        listeners.add(listener)
        signal.addEventListener('abort', abort, { once: true })
      })
    }
    const a = start('pi', '第一轮')
    const b = start('pi', '第二轮')
    const c = start('codex', '第三轮')
    for (const item of [a, b, c]) {
      assert.equal((await worker.handle(item)).ok, true)
      await waitReport(item, report => report.run.state === 'running')
    }
    const stopA = interrupt(a)
    assert.equal((await worker.handle(stopA)).ok, true)
    const finalA = await waitReport(a)
    assert.deepEqual(finalA.run.evidence, {
      outcome: 'interrupted', evidence: 'settled_aborted', interrupt_command_id: stopA.command_id,
    })
    for (const item of [b, c]) {
      const inspected = await worker.handle(command({
        command: 'inspect', execution_id: item.execution_id, revision: item.revision,
      }))
      assert.equal(inspected.run.state, 'running')
      assert.equal(reports.some(report => report.execution_id === item.execution_id &&
        ['interrupting', 'finished', 'unknown'].includes(report.run.state)), false)
    }
    const piObserved = async () => (await readFile(join(piParent, 'observed.jsonl'), 'utf8'))
      .trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
    const codexObserved = async () => (await readFile(join(codexParent, 'codex-observed.jsonl'), 'utf8'))
      .trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
    assert.equal((await piObserved()).filter(item => item.type === 'abort').length, 1)
    assert.equal((await codexObserved()).filter(item => item.type === 'request' && item.method === 'turn/interrupt').length, 0)

    for (const item of [b, c]) {
      const stop = interrupt(item)
      assert.equal((await worker.handle(stop)).ok, true)
      const final = await waitReport(item)
      assert.deepEqual(final.run.evidence, {
        outcome: 'interrupted', evidence: 'settled_aborted', interrupt_command_id: stop.command_id,
      })
    }
    const piItems = await piObserved()
    const piLaunches = piItems.filter(item => item.cwd)
    assert.equal(piLaunches.length, 2)
    assert.equal(new Set(piLaunches.map(item => item.pid)).size, 2)
    assert.equal(new Set(piLaunches.map(item => item.cwd)).size, 2)
    assert.equal(piItems.filter(item => item.type === 'abort').length, 2)
    const codexItems = await codexObserved()
    assert.equal(codexItems.filter(item => item.type === 'request' && item.method === 'turn/interrupt').length, 1)
    assert.equal(new Set(codexItems.filter(item => item.type === 'launch').map(item => item.pid)).size, 1)
  })
})

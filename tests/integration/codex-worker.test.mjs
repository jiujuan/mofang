import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, URL } from 'node:url'
import { test } from 'node:test'
import { setTimeout } from 'node:timers'
import { capabilityBoundaryNotice } from '@mofang/runtime/adapters/context'
import { createRuntimeWorker } from '@mofang/runtime/runner'
import { composeWorker } from '@mofang/worker/compose'
import { parseWorkerReport, parseWorkerResponse, workerProgressSchema } from '@mofang/contracts/internal'
import { routes } from '../../tooling/probes/pi-rpc.mjs'
import { launchCodex } from '../../tooling/probes/codex-rpc.mjs'

const codexPeer = fileURLToPath(new URL('../fixtures/runtime/codex/app-server-peer.mjs', import.meta.url))
const piPeer = fileURLToPath(new URL('../fixtures/runtime/pi/worker-peer.mjs', import.meta.url))
const route = routes[0]
const { AbortSignal } = globalThis
const terminal = report => report.run.state === 'finished' || report.run.state === 'unknown'

function contextWindow() {
  return {
    messages: [
      { message_id: 'M-1', turn_id: 'T-1', role: 'user', sequence: 1, content: '第一轮问题' },
      { message_id: 'M-2', turn_id: 'T-1', role: 'assistant', sequence: 2, content: '第一轮回答' },
      { message_id: 'M-3', turn_id: 'T-1', role: 'user', sequence: 3, content: '第二轮问题' },
    ],
    current_message_id: 'M-3',
  }
}

async function codexFixture(t, scenario, {
  found, find, codex: codexOverrides = {}, worker: workerOptions = {},
  toolDecision = { decision: 'deny', reason_code: 'default_deny' },
} = {}, onProgress) {
  const parent = await mkdtemp(join(await realpath(tmpdir()), 'mofang-codex-test-'))
  await writeFile(join(parent, 'codex-scenario.txt'), scenario)
  const generation = randomUUID()
  const messages = []
  const reports = []
  const listeners = new Set()
  const messageListeners = new Set()
  let worker
  // The fixture plays the Host side of the tool decision protocol when a policy decision is configured.
  const decideTool = message => {
    if (message.kind !== 'worker.tool_request' || toolDecision === null) return
    const choice = typeof toolDecision === 'function' ? toolDecision(message) : toolDecision
    if (!choice) return
    void worker.handle({
      kind: 'worker.command', version: 1, generation, command_id: randomUUID(),
      command: 'tool_decision', execution_id: message.execution_id, revision: message.revision,
      request_id: message.request_id, decision: choice.decision, reason_code: choice.reason_code,
    })
  }
  const composed = composeWorker({
    codex: {
      parent,
      ...(find ? { find } : { find: async () => found ?? { entry: codexPeer, version: '0.171.0' } }),
      launch: launchCodex,
      ...codexOverrides,
    },
  })
  worker = createRuntimeWorker(generation, message => {
    messages.push(message)
    for (const listener of messageListeners) listener(message)
    decideTool(message)
    if (message.kind !== 'worker.report') return
    reports.push(message)
    for (const listener of listeners) listener(message)
  }, {
    ...composed,
    ...(onProgress ? { onProgress } : {}),
    ...workerOptions,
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
      runtime: 'codex', route, goal: '示例正文',
      execution_timeout_ms: 300_000, approval_deadline_ms: 120_000,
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
  async function waitMessage(predicate, timeoutMs = 8000) {
    const prior = messages.find(predicate)
    if (prior) return prior
    const signal = AbortSignal.timeout(timeoutMs)
    return new Promise((resolve, reject) => {
      const abort = () => {
        messageListeners.delete(listener)
        reject(new Error('Expected Worker message did not arrive'))
      }
      function listener(message) {
        if (!predicate(message)) return
        signal.removeEventListener('abort', abort)
        messageListeners.delete(listener)
        resolve(message)
      }
      messageListeners.add(listener)
      signal.addEventListener('abort', abort, { once: true })
    })
  }
  const decide = (request, decision, reasonCode = 'default_deny', extra = {}) => worker.handle({
    kind: 'worker.command', version: 1, generation, command_id: randomUUID(),
    command: 'tool_decision', execution_id: request.execution_id, revision: request.revision,
    request_id: request.request_id, decision, reason_code: reasonCode, ...extra,
  })
  return {
    command, start, followup, worker, reports, messages, waitReport, waitMessage, decide, observed, clean, parent, generation,
  }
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
    { type: 'text', text: capabilityBoundaryNotice },
    { type: 'text', text: '[user]\n第一轮问题' },
    { type: 'text', text: '[assistant]\n第一轮回答' },
    { type: 'text', text: '[user · 本轮问题]\n第二轮问题' },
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
    const answerItems = progress.filter(item => item.channel === 'answer')
    const phases = answerItems.map(item => item.phase ?? 'delta')
    assert.equal(phases[0], 'start')
    assert.equal(phases[phases.length - 1], 'end')
    assert.ok(phases.slice(1, -1).length >= 1 && phases.slice(1, -1).every(phase => phase === 'delta'))
    assert.equal(new Set(answerItems.map(item => item.message_id)).size, 1)
    assert.equal(answerItems[0].message_id, 'item-1')
    assert.ok(progress.filter(item => item.channel === 'thinking')
      .every(item => item.phase === 'delta' && item.message_id === undefined))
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

test('Codex routes tool and approval requests through decisions and never leaks native errors', async t => {
  const normal = { outcome: 'normal', evidence: 'settled_with_final_answer', actual_route: null, candidate_text: '收到 😀' }
  const cases = [
    ['tool', normal, { decision: 'allow', reason_code: 'allowed_workspace_operation' }],
    ['approval', normal, { decision: 'allow', reason_code: 'allowed_workspace_operation' }],
    ['approval_deny', normal, { decision: 'deny', reason_code: 'command_not_allowed' }],
    ['approval_write', normal, { decision: 'allow', reason_code: 'allowed_workspace_operation' }],
    ['unsupported_request', { outcome: 'failed', evidence: 'settled_with_failure', code: 'invalid_answer' }, null],
    ['failed', { outcome: 'failed', evidence: 'settled_with_failure', code: 'request_failed' }, { decision: 'deny', reason_code: 'default_deny' }],
    ['exit', { outcome: 'failed', evidence: 'owned_process_exited', exit_code: 3, signal: null }, { decision: 'deny', reason_code: 'default_deny' }],
    ['bad_protocol', { outcome: 'failed', evidence: 'not_started', code: 'rpc_setup_failed' }, { decision: 'deny', reason_code: 'default_deny' }],
    ['empty_thread', { outcome: 'failed', evidence: 'not_started', code: 'rpc_setup_failed' }, { decision: 'deny', reason_code: 'default_deny' }],
  ]
  for (const [scenario, expected, toolDecision] of cases) {
    await t.test(scenario, async t => {
      const f = await codexFixture(t, scenario, toolDecision === null ? { toolDecision: null } : { toolDecision })
      const a = f.start()
      assert.equal((await f.worker.handle(a)).ok, true)
      const final = await f.waitReport(a)
      assert.deepEqual(final.run.evidence, expected)
      const observed = await f.observed()
      const requests = f.messages.filter(message => message.kind === 'worker.tool_request')
      const events = f.messages.filter(message => message.kind === 'worker.tool_event')
      if (scenario === 'approval' || scenario === 'approval_deny' || scenario === 'approval_write') {
        assert.equal(requests.length, 1)
        const request = requests[0]
        assert.deepEqual(request.allowed_roots, ['.'])
        assert.deepEqual(request.symlinks, [])
        const response = observed.find(item => item.type === 'response_from_client' && item.id === 'srv-1')
        assert.equal(response.error, null)
        assert.deepEqual(response.result, { decision: scenario === 'approval_deny' ? 'decline' : 'accept' })
        if (scenario === 'approval_deny') {
          assert.equal(request.tool_name, 'shell.exec')
          assert.deepEqual(request.arguments, { command: 'curl', args: ['http://example.com'] })
          assert.deepEqual(events, [])
        } else if (scenario === 'approval') {
          assert.equal(request.tool_name, 'shell.exec')
          assert.deepEqual(request.arguments, { command: 'git', args: ['status'] })
          assert.deepEqual(events.map(event => event.status), ['started', 'finished'])
          assert.equal(events[1].detail, 'tool_item_completed')
        } else {
          assert.equal(request.tool_name, 'fs.write')
          assert.deepEqual(request.arguments, { path: 'out/report.md', content: '正文内容' })
          assert.deepEqual(events.map(event => event.status), ['started', 'finished'])
          assert.equal(events[1].detail, 'tool_item_completed')
        }
      }
      if (scenario === 'tool' || scenario === 'unsupported_request') {
        assert.deepEqual(requests, [])
        assert.deepEqual(events, [])
      }
      if (scenario === 'unsupported_request') {
        const response = observed.find(item => item.type === 'response_from_client')
        assert.equal(response.id, 'srv-unsupported')
        assert.equal(response.error.code, -32601)
      }
      if (scenario === 'bad_protocol' || scenario === 'empty_thread') {
        assert.equal(observed.some(item => item.method === 'turn/start'), false)
      }
      if (scenario === 'bad_protocol') {
        assert.equal(observed.some(item => item.method === 'thread/start'), false)
      }
      // 状态码两侧不能紧邻字母、数字或小数点：随机的十六进制 ID 与毫秒时间戳里也可能出现 429。
      assert.doesNotMatch(JSON.stringify(f.reports), /opaque error|(?<![\w.])429(?!\w)|示例正文|out\/report\.md|正文内容/)
      await f.clean()
    })
  }
  await t.test('approval request times out to a decline without lifecycle events', async t => {
    const f = await codexFixture(t, 'approval', { toolDecision: null, worker: { toolDecisionTimeoutMs: 80 } })
    const a = f.start()
    assert.equal((await f.worker.handle(a)).ok, true)
    const final = await f.waitReport(a)
    assert.equal(final.run.state, 'finished')
    const response = (await f.observed()).find(item => item.type === 'response_from_client' && item.id === 'srv-1')
    assert.equal(response.error, null)
    assert.deepEqual(response.result, { decision: 'decline' })
    assert.deepEqual(f.messages.filter(message => message.kind === 'worker.tool_event'), [])
    await f.clean()
  })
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
    const composed = composeWorker({
      parent: piParent,
      pi: {
        find: async () => ({ entry: piPeer, version: '1.10.0' }),
        locateGateway: async () => ({ origin: 'http://127.0.0.1:1', accountPin: 'agnes-cn/fixture' }),
      },
      codex: { parent: codexParent, find: async () => ({ entry: codexPeer, version: '0.171.0' }) },
    })
    const worker = createRuntimeWorker(generation, report => {
      reports.push(report)
      for (const listener of listeners) listener(report)
    }, composed)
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
      plan: { runtime, route, goal,
        execution_timeout_ms: 300_000, approval_deadline_ms: 120_000 },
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

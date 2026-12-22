import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, URL } from 'node:url'
import { test } from 'node:test'
import { capabilityBoundaryNotice } from '@mofang/runtime/adapters/context'
import { createRuntimeWorker } from '@mofang/runtime/runner'
import { createRpcDecoder } from '@mofang/runtime/adapters/pi-rpc/rpc-client'
import { composeWorker } from '@mofang/worker/compose'
import { findPi, launchPi, routes } from '../../tooling/probes/pi-rpc.mjs'
import { parseWorkerReport, parseWorkerResponse, workerProgressSchema } from '@mofang/contracts/internal'
import { mockGateway } from '../fixtures/runtime/pi/gateway.mjs'

const peer = fileURLToPath(new URL('../fixtures/runtime/pi/worker-peer.mjs', import.meta.url))
const route = routes[0]
const { AbortSignal } = globalThis
const terminal = report => report.run.state === 'finished' || report.run.state === 'unknown'

async function fixture(t, scenario, options = {}, onProgress) {
  const parent = await mkdtemp(join(await realpath(tmpdir()), 'mofang-worker-test-'))
  const scenarioPath = join(parent, 'peer.txt')
  await writeFile(scenarioPath, scenario)
  const generation = randomUUID()
  const messages = []
  const reports = []
  const peerFrames = []
  const listeners = new Set()
  const messageListeners = new Set()
  const { workerOptions = {}, toolDecision = { decision: 'deny', reason_code: 'default_deny' }, ...executionOptions } = options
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
    parent,
    pi: {
      find: async () => ({ entry: peer, version: '1.10.0' }),
      locateGateway: async () => ({ origin: 'http://127.0.0.1:1', accountPin: 'agnes-cn/fixture' }),
      ...executionOptions,
      launch: async (install, options) => {
        const launched = await (executionOptions.launch ?? launchPi)(install, options)
        const decoder = createRpcDecoder(record => peerFrames.push(record))
        launched.child.stdout.on('data', chunk => decoder.push(chunk))
        return launched
      },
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
    plan: { runtime: 'pi', route,
      goal: '示例正文 --not-an-argument', execution_timeout_ms: 300_000, approval_deadline_ms: 120_000,
      ...plan },
  })
  const followup = (item, kind, details = {}) => command({
    command: kind, execution_id: item.execution_id, revision: kind === 'interrupt' ? 4 : item.revision,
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
  const observed = async () => (await readFile(join(parent, 'observed.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line))
  async function clean() {
    assert.equal((await readdir(parent)).some(file => file.startsWith('mofang-pi-')), false)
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
  const decide = (request, decision, reasonCode = 'default_deny') => worker.handle({
    kind: 'worker.command', version: 1, generation, command_id: randomUUID(),
    command: 'tool_decision', execution_id: request.execution_id, revision: request.revision,
    request_id: request.request_id, decision, reason_code: reasonCode,
  })
  return {
    command, start, followup, worker, reports, messages, peerFrames, waitReport, waitMessage, decide, observed, clean, parent, generation,
  }
}

test('start deduplicates once per execution, resolves early events and uses a fresh private Pi process', async t => {
  const f = await fixture(t, 'normal')
  const a = f.start({ instructions: '补充说明' })
  const first = await f.worker.handle(a)
  assert.equal(parseWorkerResponse(first, a)?.ok, true)
  assert.deepEqual(await f.worker.handle(a), first)
  assert.equal((await f.worker.handle({ ...a, plan: { ...a.plan, goal: 'different' } })).code, 'invalid_state')
  assert.equal((await f.worker.handle({ ...a, command_id: randomUUID() })).code, 'invalid_state')
  assert.equal((await f.worker.handle({ ...a, command_id: randomUUID(), revision: 4 })).code, 'invalid_state')
  const final = await f.waitReport(a)
  assert.ok(parseWorkerReport(final, a))
  assert.deepEqual(final.run, { state: 'finished', evidence: {
    outcome: 'normal', evidence: 'settled_with_final_answer', actual_route: null, candidate_text: '收到 😀',
  } })
  assert.deepEqual(final.diagnostics, ['stderr_truncated'])
  assert.doesNotMatch(JSON.stringify(f.reports), /opaque private|not a result|示例正文/)
  assert.deepEqual(f.reports.map(report => report.run.state), ['preparing', 'starting', 'running', 'finished'])
  assert.equal(f.reports[0].native_session_id, undefined)
  assert.match(final.native_session_id, /^pi-session-\d+$/)
  assert.ok(f.reports.slice(1).every(report => report.native_session_id === final.native_session_id))
  assert.equal(new Set(f.reports.map(report => report.source_key)).size, f.reports.length)
  assert.deepEqual((await f.worker.handle(f.followup(a, 'inspect'))).run, final.run)
  await f.clean()

  const b = f.start({ route: routes[1], goal: '不同正文' })
  assert.equal((await f.worker.handle(b)).ok, true)
  const bFinal = await f.waitReport(b)
  assert.deepEqual(await f.worker.handle(a), first)
  const observed = await f.observed()
  const launches = observed.filter(value => value.cwd)
  assert.equal(launches.length, 2)
  assert.notEqual(launches[0].cwd, launches[1].cwd)
  assert.notEqual(launches[0].pid, launches[1].pid)
  assert.equal(final.native_session_id, 'pi-session-' + launches[0].pid)
  assert.equal(bFinal.native_session_id, 'pi-session-' + launches[1].pid)
  assert.notEqual(final.native_session_id, bFinal.native_session_id)
  for (const [index, run] of launches.entries()) {
    assert.equal(run.agentDir, join(run.cwd, 'agent'))
    assert.ok(['--no-session', '--no-extensions', '--no-mcp', '--no-skills', '--no-context-files']
      .every(flag => run.args.includes(flag)))
    assert.equal(run.args.includes('--no-tools'), false)
    assert.deepEqual(run.args.slice(run.args.indexOf('--tools'), run.args.indexOf('--tools') + 2), ['--tools', 'read,write,bash'])
    assert.equal(run.args[run.args.indexOf('--extension') + 1], join(run.agentDir, 'tool-guard.mjs'))
    assert.match(run.guardSource, /tool_call|tool_denied_by_host/)
    assert.doesNotMatch(run.args.join(' '), /示例正文|不同正文|补充说明/)
    const allowedKeys = /^(systemroot|windir|systemdrive|path|home|homedrive|homepath|logonserver|userdomain|username|userprofile|appdata|localappdata|xdg_config_home|xdg_data_home|xdg_cache_home|pwd|temp|tmp|tmpdir|no_color)$/i
    // The coding harness injects its own IPC bookkeeping into every child process.
    const harnessKeys = /^(LSBOX_|SANDBOX_IPC_TRACE_)/
    assert.deepEqual(run.env.filter(key => !allowedKeys.test(key) && !harnessKeys.test(key)), [])
    assert.equal(run.privateEnvironment, true)
    assert.deepEqual(run.settings.retry, { enabled: false, maxRetries: 0, provider: { maxRetries: 0, timeoutMs: 300000 } })
    assert.equal(run.settings.compaction.enabled, false)
    const providers = Object.entries(run.models.providers)
    assert.equal(providers.length, 1)
    assert.equal(providers[0][0], 'mofang-magpie')
    assert.deepEqual(providers[0][1].models.map(model => model.id), [routes[index]])
    assert.equal(providers[0][1].models[0].maxTokens, 32_768)
    assert.equal(providers[0][1].models[0].contextWindow, 65_536)
    assert.deepEqual(providers[0][1].headers, {
      'x-magpie-account': 'agnes-cn/fixture', 'x-magpie-session': 'mofang-' + [a, b][index].execution_id,
    })
  }
  assert.deepEqual(observed.filter(item => item.type === 'prompt').map(item => item.message),
    ['示例正文 --not-an-argument\n\n补充说明', '不同正文'])
  assert.ok(observed.filter(item => item.type === 'set_auto_retry').every(item => !item.enabled))
  await f.clean()
})

test('Pi identity and settings failures stop before prompt, and unverified routes never spawn', async t => {
  for (const [scenario, code] of [['wrong_model', 'model_mismatch'], ['compaction', 'rpc_setup_failed'],
    ['mismatched_response', 'rpc_setup_failed'], ['handled', 'prompt_handled']]) {
    await t.test(scenario, async t => {
      const f = await fixture(t, scenario)
      const start = f.start()
      await f.worker.handle(start)
      assert.deepEqual((await f.waitReport(start)).run.evidence, { outcome: 'failed', evidence: 'not_started', code })
      assert.equal((await f.observed()).filter(item => item.type === 'prompt').length, scenario === 'handled' ? 1 : 0)
      await f.clean()
    })
  }
  const f = await fixture(t, 'normal', { locateGateway: async () => undefined })
  const start = f.start()
  await f.worker.handle(start)
  assert.equal((await f.waitReport(start)).run.evidence.code, 'routing_unavailable')
  await assert.rejects(f.observed(), { code: 'ENOENT' })
  assert.equal(await f.worker.handle(f.start({ route: 'auto/flash' })), undefined)
  await f.clean()
})

test('settlement distinguishes completion, length fallback, unexpected tools, exit and timeout', async t => {
  const evidence = {
    queued: { outcome: 'normal', evidence: 'settled_with_final_answer', actual_route: null, candidate_text: '收到 😀' },
    queued_only: { outcome: 'unknown', evidence: 'unconfirmed', reason: 'missing_settled' },
    empty: { outcome: 'failed', evidence: 'settled_with_failure', code: 'invalid_answer' },
    tool: { outcome: 'normal', evidence: 'settled_with_final_answer', actual_route: null, candidate_text: '收到 😀' },
    truncated: { outcome: 'normal', evidence: 'settled_with_final_answer', actual_route: null, candidate_text: '收到 😀' },
    error: { outcome: 'failed', evidence: 'settled_with_failure', code: 'request_failed' },
    end_only: { outcome: 'unknown', evidence: 'unconfirmed', reason: 'timeout' },
    exit: { outcome: 'failed', evidence: 'owned_process_exited', exit_code: 3, signal: null },
  }
  for (const [scenario, expected] of Object.entries(evidence)) {
    await t.test(scenario, async t => {
      const f = await fixture(t, scenario, { executionMs: 250 })
      const cmd = f.start()
      await f.worker.handle(cmd)
      assert.deepEqual((await f.waitReport(cmd)).run.evidence, expected)
      if (scenario === 'queued_only') assert.equal(f.reports.some(report => report.run.state === 'running'), false)
      await f.clean()
    })
  }
})

test('the start plan output budget drives models.json without a local cap', async t => {
  const f = await fixture(t, 'normal')
  const cmd = f.start({ max_output_tokens: 48_000 })
  await f.worker.handle(cmd)
  await f.waitReport(cmd)
  const launches = (await f.observed()).filter(item => item.cwd)
  assert.equal(launches.length, 1)
  const model = launches[0].models.providers['mofang-magpie'].models[0]
  assert.equal(model.maxTokens, 48_000)
  assert.equal(model.contextWindow, 80_768)
  await f.clean()
})

test('the start plan timeout drives the adapter budget without a local override', async t => {
  const f = await fixture(t, 'end_only')
  const cmd = f.start({ execution_timeout_ms: 220 })
  await f.worker.handle(cmd)
  assert.deepEqual((await f.waitReport(cmd)).run.evidence, {
    outcome: 'unknown', evidence: 'unconfirmed', reason: 'timeout',
  })
  await f.clean()
})

test('Pi tool calls route through Host decisions and only allowed calls publish lifecycle events', async t => {
  const toolRequestOf = messages => messages.find(message => message.kind === 'worker.tool_request')
  const toolEventsOf = messages => messages.filter(message => message.kind === 'worker.tool_event')
  await t.test('allowed tool', async t => {
    const f = await fixture(t, 'tool', { toolDecision: { decision: 'allow', reason_code: 'allowed_workspace_operation' } })
    const start = f.start()
    await f.worker.handle(start)
    const final = await f.waitReport(start)
    assert.equal(final.run.state, 'finished')
    assert.equal(final.run.evidence.outcome, 'normal')
    const request = toolRequestOf(f.messages)
    assert.equal(request.tool_name, 'fs.read')
    assert.deepEqual(request.arguments, { path: 'out/note.md' })
    assert.deepEqual(request.allowed_roots, ['.'])
    assert.deepEqual(request.symlinks, [])
    assert.match(request.arguments_hash, /^[a-f0-9]{64}$/)
    const events = toolEventsOf(f.messages)
    assert.deepEqual(events.map(event => event.status), ['started', 'finished'])
    assert.equal(events[0].request_id, request.request_id)
    assert.equal(events[1].request_id, request.request_id)
    assert.equal(events[1].detail, 'tool_execution_completed')
    assert.ok(events[1].duration_ms >= 0)
    assert.doesNotMatch(JSON.stringify(events), /out\/note\.md|正文/)
    const order = f.peerFrames.filter(item => item.type === 'tool_execution_start' || item.type === 'tool_execution_end' ||
      (item.type === 'extension_ui_request' && item.method === 'confirm'))
      .map(item => item.type + (item.method ? ':' + item.method : ''))
    assert.deepEqual(order, ['tool_execution_start', 'extension_ui_request:confirm', 'tool_execution_end'])
    assert.equal((await f.observed()).find(item => item.type === 'extension_ui_response').confirmed, true)
    await f.clean()
  })
  await t.test('denied tool', async t => {
    const f = await fixture(t, 'tool_denied', { toolDecision: { decision: 'deny', reason_code: 'command_not_allowed' } })
    const start = f.start()
    await f.worker.handle(start)
    const final = await f.waitReport(start)
    assert.equal(final.run.state, 'finished')
    assert.equal(final.run.evidence.outcome, 'normal')
    const request = toolRequestOf(f.messages)
    assert.equal(request.tool_name, 'shell.exec')
    assert.deepEqual(request.arguments, { command: 'curl', args: [] })
    assert.deepEqual(toolEventsOf(f.messages), [])
    const observed = await f.observed()
    assert.equal(observed.find(item => item.type === 'extension_ui_response').confirmed, false)
    await f.clean()
  })
  await t.test('locally rejected tool', async t => {
    const f = await fixture(t, 'tool_local_denial', { toolDecision: { decision: 'allow', reason_code: 'allowed_workspace_operation' } })
    const start = f.start()
    await f.worker.handle(start)
    const final = await f.waitReport(start)
    assert.equal(final.run.state, 'finished')
    assert.equal(final.run.evidence.outcome, 'normal')
    // The call never reaches the Host as a request; only the local denial is reported.
    assert.equal(f.messages.some(message => message.kind === 'worker.tool_request'), false)
    const denials = f.messages.filter(message => message.kind === 'worker.tool_denial')
    assert.equal(denials.length, 1)
    assert.equal(denials[0].tool_name, 'shell.exec')
    assert.equal(denials[0].reason_code, 'invalid_arguments')
    assert.equal(denials[0].command_id, start.command_id)
    assert.equal(denials[0].execution_id, start.execution_id)
    assert.equal(denials[0].revision, start.revision)
    assert.match(denials[0].request_id, /^[0-9a-f-]{36}$/)
    assert.deepEqual(toolEventsOf(f.messages), [])
    assert.equal((await f.observed()).find(item => item.type === 'extension_ui_response').confirmed, false)
    await f.clean()
  })
  await t.test('failed tool', async t => {
    const f = await fixture(t, 'tool_fail', { toolDecision: { decision: 'allow', reason_code: 'allowed_workspace_operation' } })
    const start = f.start()
    await f.worker.handle(start)
    const final = await f.waitReport(start)
    assert.equal(final.run.state, 'finished')
    const events = toolEventsOf(f.messages)
    assert.deepEqual(events.map(event => event.status), ['started', 'failed'])
    assert.equal(events[1].detail, 'tool_execution_failed')
    await f.clean()
  })
  await t.test('unanswered request never emits lifecycle events', async t => {
    const f = await fixture(t, 'tool', { toolDecision: null, workerOptions: { toolDecisionTimeoutMs: 40 } })
    const start = f.start()
    await f.worker.handle(start)
    const final = await f.waitReport(start)
    assert.equal(final.run.state, 'finished')
    assert.ok(toolRequestOf(f.messages))
    assert.deepEqual(toolEventsOf(f.messages), [])
    await f.clean()
  })
})

test('interrupt uses only the owned run and correlates abort settlement even before the abort response', async t => {
  const f = await fixture(t, 'stop')
  const start = f.start()
  await f.worker.handle(start)
  await f.waitReport(start, report => report.run.state === 'running')
  const stop = f.followup(start, 'interrupt')
  assert.equal(await f.worker.handle({ ...stop, generation: randomUUID() }), undefined)
  assert.equal((await f.worker.handle({ ...stop, revision: 2, command_id: randomUUID() })).code, 'stale_revision')
  assert.equal((await f.worker.handle({ ...stop, execution_id: 'wrong', command_id: randomUUID() })).code, 'execution_mismatch')
  const [first, repeat] = await Promise.all([f.worker.handle(stop), f.worker.handle(stop)])
  assert.deepEqual(repeat, first)
  assert.equal(parseWorkerResponse(first, stop)?.ok, true)
  const final = await f.waitReport(start)
  assert.ok(parseWorkerReport(final, stop))
  assert.deepEqual(final.run.evidence, { outcome: 'interrupted', evidence: 'settled_aborted', interrupt_command_id: stop.command_id })
  assert.deepEqual((await f.observed()).filter(item => item.type === 'abort'), [{ type: 'abort' }])
  const inspect = f.followup(start, 'inspect', { revision: 4, previous_generation: randomUUID() })
  assert.equal((await f.worker.handle(inspect)).run.evidence.reason, 'identity_unconfirmed')
  await f.clean()
})

test('stop before prompt, stop timeout, close and cleanup failures retain distinct evidence', async t => {
  await t.test('before prompt', async t => {
    const f = await fixture(t, 'normal', { locateGateway: (_route, signal) => new Promise(resolve => {
      if (signal.aborted) resolve(undefined)
      else signal.addEventListener('abort', () => resolve(undefined), { once: true })
    }) })
    const start = f.start()
    await f.worker.handle(start)
    const stop = f.followup(start, 'interrupt')
    assert.equal((await f.worker.handle(stop)).ok, true)
    assert.equal((await f.waitReport(start)).run.evidence.evidence, 'stopped_before_prompt')
    await assert.rejects(f.observed(), { code: 'ENOENT' })
  })
  await t.test('abort response timeout', async t => {
    const f = await fixture(t, 'hold', { stopMs: 100 })
    const start = f.start()
    await f.worker.handle(start)
    await f.waitReport(start, report => report.run.state === 'running')
    assert.equal((await f.worker.handle(f.followup(start, 'interrupt'))).ok, false)
    assert.equal((await f.waitReport(start)).run.evidence.reason, 'timeout')
    assert.equal((await f.observed()).filter(item => item.type === 'abort').length, 1)
    await f.clean()
  })
  await t.test('close active process', async t => {
    const f = await fixture(t, 'hold')
    const start = f.start()
    await f.worker.handle(start)
    await f.waitReport(start, report => report.run.state === 'running')
    const stop = f.command({ command: 'close' })
    assert.equal((await f.worker.handle(stop)).disposition, 'closed')
    assert.equal((await f.waitReport(start)).run.state, 'unknown')
    assert.equal((await f.worker.handle(f.start())).code, 'invalid_state')
    await f.clean()
  })
  await t.test('cleanup failure diagnostic', async t => {
    const f = await fixture(t, 'normal', { launch: async (...args) => {
      const launched = await launchPi(...args)
      return { ...launched, cleanup: async () => {
        await launched.cleanup()
        throw new Error('opaque filesystem error')
      } }
    } })
    const start = f.start()
    await f.worker.handle(start)
    const result = await f.waitReport(start)
    assert.deepEqual(result.diagnostics, ['cleanup_failed', 'stderr_truncated'])
    assert.doesNotMatch(JSON.stringify(result), /opaque filesystem error/)
  })
})

test('Pi gate accepts newer versions and blocks versions below the floor without spawning', async t => {
  const accepted = await fixture(t, 'normal', { find: async () => ({ entry: peer, version: '1.11.0' }) })
  const a = accepted.start()
  assert.equal((await accepted.worker.handle(a)).ok, true)
  assert.equal((await accepted.waitReport(a)).run.state, 'finished')
  await accepted.clean()

  const rejected = await fixture(t, 'normal', { find: async () => ({ entry: peer, version: '1.9.0' }) })
  const b = rejected.start()
  await rejected.worker.handle(b)
  assert.deepEqual((await rejected.waitReport(b)).run.evidence, {
    outcome: 'failed', evidence: 'not_started', code: 'runtime_unavailable',
  })
  await assert.rejects(rejected.observed(), { code: 'ENOENT' })
})

test('Pi consumes the engine-independent turn context view for multi-turn prompts', async t => {
  const f = await fixture(t, 'normal')
  const context = {
    messages: [
      { message_id: 'M-1', turn_id: 'T-1', role: 'user', sequence: 1, content: '第一轮问题' },
      { message_id: 'M-2', turn_id: 'T-1', role: 'assistant', sequence: 2, content: '第一轮回答' },
      { message_id: 'M-3', turn_id: 'T-1', role: 'user', sequence: 3, content: '第二轮问题' },
    ],
    current_message_id: 'M-3',
  }
  const start = f.start({ goal: '旧目标', instructions: '旧说明', context })
  assert.equal((await f.worker.handle(start)).ok, true)
  const final = await f.waitReport(start)
  assert.equal(final.run.state, 'finished')
  const prompts = (await f.observed()).filter(item => item.type === 'prompt').map(item => item.message)
  assert.deepEqual(prompts, [
    [capabilityBoundaryNotice, '[user]\n第一轮问题', '[assistant]\n第一轮回答', '[user · 本轮问题]\n第二轮问题'].join('\n\n'),
  ])
  await f.clean()
})

const pi = await findPi()
test('installed Pi completes, fails on limit or stops through loopback with one exact request per execution',
  { skip: pi?.version !== '1.10.0' && 'Pi 1.10.0 required for the real Worker fixture' }, async t => {
    for (const [scenario, outcome] of [['normal', 'normal'], ['limited', 'failed'], ['hold', 'interrupted']]) {
      await t.test(scenario, async t => {
        const gateway = await mockGateway(scenario)
        t.after(gateway.close)
        const nativeEvents = []
        const f = await fixture(t, scenario, {
          find: async () => pi, locateGateway: async () => ({ origin: gateway.origin, accountPin: 'agnes-cn/fixture' }),
          launch: async (...args) => {
            const launched = await launchPi(...args)
            const decoder = createRpcDecoder(record => {
              if (record.type === 'response' && ['prompt', 'abort'].includes(record.command)) {
                nativeEvents.push(record.command + '.response')
              } else if (['agent_start', 'message_end', 'agent_end', 'agent_settled'].includes(record.type) ||
                  record.type.startsWith('auto_retry_')) nativeEvents.push(record.type)
            })
            launched.child.stdout.on('data', chunk => decoder.push(chunk))
            return launched
          },
        })
        const start = f.start({ route: routes[1], goal: 'Reply with exactly MOFANG_OK.' })
        const first = await f.worker.handle(start)
        assert.equal(first.ok, true)
        assert.deepEqual(await f.worker.handle(start), first)
        await f.waitReport(start, report => report.run.state === 'running')
        if (scenario === 'hold') {
          await gateway.onRequest
          assert.equal((await f.worker.handle(f.followup(start, 'interrupt'))).ok, true)
        }
        const result = await f.waitReport(start)
        assert.equal(result.run.evidence.outcome, outcome)
        if (scenario === 'normal') assert.equal(result.run.evidence.candidate_text, 'MOFANG_OK')
        if (scenario === 'limited') assert.deepEqual(result.run.evidence,
          { evidence: 'settled_with_failure', outcome: 'failed', code: 'request_failed' })
        assert.deepEqual(gateway.requests, [{ model: routes[1], stream: true, hasTools: true, tools: ['read', 'write', 'bash'] }])
        assert.deepEqual(gateway.accountPins, ['agnes-cn/fixture'])
        assert.deepEqual(nativeEvents.filter(event => event !== 'message_end'), [
          'prompt.response', 'agent_start', 'agent_end', 'agent_settled', ...(scenario === 'hold' ? ['abort.response'] : []),
        ])
        assert.equal(nativeEvents.filter(event => event === 'message_end').length, 3)
        await f.clean()
      })
    }
  })

test('streams thinking and answer previews separately from run reports', async t => {
  const progress = []
  const f = await fixture(t, 'stream', {}, item => progress.push(item))
  const a = f.start()
  const response = await f.worker.handle(a)
  assert.equal(parseWorkerResponse(response, a)?.ok, true)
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
  for (const channel of ['thinking', 'answer']) {
    const items = progress.filter(item => item.channel === channel)
    const phases = items.map(item => item.phase ?? 'delta')
    assert.equal(phases[0], 'start')
    assert.equal(phases[phases.length - 1], 'end')
    assert.ok(phases.slice(1, -1).length >= 1 && phases.slice(1, -1).every(phase => phase === 'delta'))
    assert.equal(new Set(items.map(item => item.message_id)).size, 1)
    assert.ok(items[0].message_id)
  }
  assert.equal(new Set(progress.map(item => item.source_key)).size, progress.length)
  assert.ok(f.reports.every(report => report.kind === 'worker.report'))
  assert.doesNotMatch(JSON.stringify(f.reports), /先分析问题/)
})

test('continues a length-limited answer in the same Pi session without repeating text', async t => {
  const progress = []
  const f = await fixture(t, 'continuation', {}, item => progress.push(item))
  const a = f.start()
  const response = await f.worker.handle(a)
  assert.equal(parseWorkerResponse(response, a)?.ok, true)
  const final = await f.waitReport(a)
  assert.deepEqual(final.run, { state: 'finished', evidence: {
    outcome: 'normal', evidence: 'settled_with_final_answer', actual_route: null, candidate_text: '前半段后半段',
  } })
  const joined = progress.filter(item => item.channel === 'answer').map(item => item.delta).join('')
  assert.equal(joined, '前半段后半段')
  const answerItems = progress.filter(item => item.channel === 'answer')
  assert.deepEqual(answerItems.map(item => item.phase ?? 'delta'), ['start', 'delta', 'end', 'start', 'delta', 'end'])
  assert.equal(new Set(answerItems.map(item => item.message_id)).size, 2)
  const observed = await f.observed()
  const prompts = observed.filter(item => item.type === 'prompt')
  assert.equal(prompts.length, 2)
  assert.match(prompts[1].message, /不要重复已输出内容/)
  assert.match(prompts[1].message, /前半段/)
  await f.clean()
})

test('bounded run and receipt retention evicts finished history without breaking active ids', async t => {
  await t.test('finished runs are evicted oldest first', async t => {
    const f = await fixture(t, 'normal', { workerOptions: { retention: { runs: 1, receipts: 8 } } })
    const a = f.start()
    await f.worker.handle(a)
    const aFinal = await f.waitReport(a)
    const b = f.start()
    await f.worker.handle(b)
    const bFinal = await f.waitReport(b)
    const first = await f.worker.handle(f.followup(a, 'inspect'))
    assert.equal(first.ok, false)
    assert.equal(first.code, 'execution_mismatch')
    const second = await f.worker.handle(f.followup(b, 'inspect'))
    assert.equal(second.ok, true)
    assert.deepEqual(second.run, bFinal.run)
    // The retained execution still rejects duplicate starts after its own report.
    assert.equal((await f.worker.handle({ ...b, command_id: randomUUID() })).code, 'invalid_state')
    assert.notEqual(aFinal.native_session_id, bFinal.native_session_id)
    await f.clean()
  })
  await t.test('receipt digests are evicted oldest first', async t => {
    const f = await fixture(t, 'normal', { workerOptions: { retention: { runs: 5, receipts: 1 } } })
    const a = f.start()
    assert.equal((await f.worker.handle(a)).ok, true)
    await f.waitReport(a)
    const b = f.start()
    assert.equal((await f.worker.handle(b)).ok, true)
    await f.waitReport(b)
    assert.deepEqual(await f.worker.handle(b), await f.worker.handle(b))
    const replay = await f.worker.handle(a)
    assert.equal(replay.ok, false)
    assert.equal(replay.code, 'invalid_state')
    await f.clean()
  })
})

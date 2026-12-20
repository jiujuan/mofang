import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { test } from 'node:test'
import { fileURLToPath, URL } from 'node:url'
import { runtimeMatrixByKind } from '@mofang/contracts/internal'
import { createRuntimeWorker } from '@mofang/runtime/runner'
import { composeWorker } from '@mofang/worker/compose'
import { createHostFixture } from '../support/host-fixture.mjs'

const codexPeer = fileURLToPath(new URL('../fixtures/runtime/codex/app-server-peer.mjs', import.meta.url))
const route = 'agnes-cn/agnes-2.5-flash'
const hash = content => createHash('sha256').update(content).digest('hex')
const metadata = () => ({ request_id: randomUUID(), idempotency_key: randomUUID() })

function engineProbe(runtime, patch = {}) {
  const version = runtime === 'pi' ? '1.10.0' : '0.171.0'
  return {
    status: 'ready', version, engine: runtime === 'pi' ? 'pi_rpc' : 'codex_app_server',
    engine_version: version, adapter_version: '1.0.0', protocol_version: '1',
    capabilities: { ...runtimeMatrixByKind[runtime].capabilities },
    health: 'available', compatible: true, ...patch,
  }
}

function readyProbe() {
  return {
    runtime: engineProbe('pi'),
    gateway: { status: 'ready', routes: [{ route, routing: 'exact' }] },
    engines: { pi: engineProbe('pi'), codex: engineProbe('codex') },
  }
}

async function fixture(t, { scenario = 'normal', timeoutMs = 120_000 } = {}) {
  const env = await createHostFixture(t, { prefix: 'mofang-codex-platform-' })
  const codexParent = join(env.root, 'codex')
  await mkdir(codexParent, { recursive: true })
  await writeFile(join(codexParent, 'codex-scenario.txt'), scenario)
  let state = readyProbe()
  let worker
  env.beforeCleanup.push(async () => { await worker?.close() })
  function seedCatalog(entryId, versionId, kind, spec, createdBy) {
    env.sql(db => {
      const now = env.now()
      db.prepare(`INSERT INTO catalog_entries (id, kind, name, status, revision, created_at)
        VALUES (?, ?, ?, 'enabled', 1, ?)`).run(entryId, kind, entryId, now)
      db.prepare(`INSERT INTO catalog_versions (id, entry_id, kind, version_no, spec_json, digest, created_by, created_at)
        VALUES (?, ?, ?, 1, ?, ?, ?, ?)`).run(versionId, entryId, kind, spec, hash(spec), createdBy, now)
    })
  }
  const host = env.open({
    role: 'Builder',
    worker: hooks => {
      const generation = randomUUID()
      const runtime = createRuntimeWorker(generation, report => hooks.onEvidence(report), {
        ...composeWorker({
          codex: { parent: codexParent, find: async () => ({ entry: codexPeer, version: '0.171.0' }) },
        }),
        onProgress: progress => hooks.onEvidence(progress),
      })
      worker = runtime
      return {
        status: () => 'ready',
        attached: () => true,
        attach() {},
        probe: async () => state,
        connection() {
          return {
            generation,
            isCurrent: () => true,
            send(command) {
              env.outgoing.push(command)
              const handled = runtime.handle(command)
              if (handled) void handled.then(response => { if (response) hooks.onEvidence(response) }).catch(() => {})
            },
            inspect(command) { return runtime.handle(command) },
          }
        },
        close() { return runtime.close() },
      }
    },
  })
  seedCatalog('codex-profile', 'codex-profile-v1', 'profile', JSON.stringify({
    schema_version: 1, runtime: 'codex', gateway: 'magpie', supports_interrupt: true,
    approval_mode: 'none', allowed_tools: [], network: 'gateway_only', execution_timeout_ms: timeoutMs,
  }), host.session.actorId)
  seedCatalog('codex-model', 'codex-model-v1', 'model', JSON.stringify({
    schema_version: 1, default_binding_id: 'candidate-1',
    candidates: [{ id: 'candidate-1', provider: 'agnes-cn', model: 'agnes-2.5-flash', route }],
  }), host.session.actorId)
  const release = host.catalog.publishAgent(host.session, {
    agent_id: 'codex-agent', name: 'Codex Agent', profile_version_id: 'codex-profile-v1',
    model_policy_version_id: 'codex-model-v1',
    delivery_spec: [{ key: 'result', name: 'result.md', required: true }],
  }, metadata())
  const summary = await host.catalog.getAgentRunSummary(host.session, { agent_id: 'codex-agent', refresh: true })
  const selection = {
    agent_id: 'codex-agent', agent_version_id: release.agent_version_id,
    model_binding_id: summary.model_candidates[0].model_binding_id,
  }
  return {
    ...host,
    folder: env.root, dbRoot: env.dataRoot, objectRoot: env.objectRoot,
    release, starts: env.outgoing,
    get bindingId() { return selection.model_binding_id },
    async setCodex(patch) {
      const probe = readyProbe()
      probe.engines.codex = engineProbe('codex', patch)
      state = probe
    },
    setProbe(next) { state = next },
    taskCount() { return env.sql(db => db.prepare('SELECT count(*) AS n FROM tasks').get().n) },
    submit(goal = '端到端测试正文') {
      return host.tasks.submitTask(host.session, {
        workspace_id: host.workspace, agent_id: 'codex-agent', expected_agent_version_id: release.agent_version_id,
        model_binding_id: selection.model_binding_id, input_refs: [], goal,
      }, metadata())
    },
    async messages(sessionId) {
      return host.tasks.listSessionMessages(host.session, { session_id: sessionId }).items
    },
    async waitForState(taskId, target, timeoutMs = 8000) {
      const deadline = Date.now() + timeoutMs
      let view
      while (Date.now() < deadline) {
        view = host.tasks.getTask(host.session, { task_id: taskId })
        if (Array.isArray(target) ? target.includes(view.execution_state) : view.execution_state === target) return view
        await delay(10)
      }
      throw new Error('Timed out waiting for task state: ' + view?.execution_state)
    },
  }
}

test('Codex profiles publish and gate production execution on capability, health and fixed versions', async t => {
  const f = await fixture(t)
  assert.equal(f.release.runtime, 'codex')
  assert.equal(f.release.profile.runtime, 'codex')
  assert.ok(f.bindingId)
  const summary = await f.catalog.getAgentRunSummary(f.session, { agent_id: 'codex-agent', refresh: true })
  assert.equal(summary.runtime, 'codex')
  assert.deepEqual(summary.environment, { runtime: 'ready', gateway: 'ready' })
  assert.equal(summary.model_candidates[0].access.state, 'available')
  const resolved = await f.catalog.resolveBinding(f.session, {
    agent_id: 'codex-agent', agent_version_id: f.release.agent_version_id, model_binding_id: f.bindingId,
  })
  assert.equal(resolved.runtime, 'codex')
  assert.equal(resolved.route, route)

  const baseCaps = runtimeMatrixByKind.codex.capabilities
  const rejectedStates = [
    { status: 'missing', health: 'unavailable', compatible: false },
    { status: 'incompatible', health: 'degraded', compatible: false },
    { status: 'ready', health: 'degraded' },
    { status: 'ready', health: 'disconnected' },
    { status: 'ready', health: 'unavailable' },
    { status: 'ready', compatible: false },
    { status: 'ready', engine_version: '0.51.0' },
    { status: 'ready', protocol_version: '2' },
    { status: 'ready', capabilities: { ...baseCaps, input: 'unknown' } },
    { status: 'ready', capabilities: { ...baseCaps, events: 'degraded' } },
    { status: 'ready', capabilities: { ...baseCaps, interrupt: 'unsupported' } },
    { status: 'ready', capabilities: { ...baseCaps, file_delivery: 'emulated' } },
    { status: 'ready', capabilities: undefined },
  ]
  for (const patch of rejectedStates) {
    await t.test('rejects ' + JSON.stringify(patch), async () => {
      await f.setCodex(patch)
      const blocked = await f.catalog.getAgentRunSummary(f.session, { agent_id: 'codex-agent', refresh: true })
      assert.equal(blocked.environment.runtime, patch.status)
      assert.equal(blocked.model_candidates[0].access.state, 'unavailable')
      assert.equal(blocked.model_candidates[0].access.reason, 'runtime_incompatible')
      await assert.rejects(f.catalog.resolveBinding(f.session, {
        agent_id: 'codex-agent', agent_version_id: f.release.agent_version_id, model_binding_id: f.bindingId,
      }), error => {
        assert.equal(error.code, 'MODEL_ACCESS_RESTRICTED')
        assert.equal(error.access.reason, 'runtime_incompatible')
        return true
      })
    })
  }

  await t.test('accepts a newer engine version above the floor', async () => {
    await f.setCodex({ version: '0.172.0', engine_version: '0.172.0' })
    const summary = await f.catalog.getAgentRunSummary(f.session, { agent_id: 'codex-agent', refresh: true })
    assert.equal(summary.environment.runtime, 'ready')
    assert.equal(summary.model_candidates[0].access.state, 'available')
    await f.setCodex({})
  })

  await t.test('unknown hard capability blocks submission without writes', async () => {
    await f.setCodex({ capabilities: { ...baseCaps, input: 'unknown' } })
    const tasksBefore = f.taskCount()
    await assert.rejects(f.submit('未知能力'), error => {
      assert.equal(error.code, 'MODEL_ACCESS_RESTRICTED')
      assert.equal(error.access.reason, 'runtime_incompatible')
      return true
    })
    assert.equal(f.taskCount(), tasksBefore)
    assert.equal(f.starts.length, 0)
  })
  await t.test('capability change after queuing fails before any start command', async () => {
    await f.setCodex({})
    const receipt = await f.submit('排队后能力变化')
    assert.equal(receipt.execution_state, 'Queued')
    await f.setCodex({ capabilities: { ...baseCaps, input: 'unknown' } })
    await f.execution.tick(f.session)
    const failed = await f.waitForState(receipt.task_id, ['Failed', 'Queued', 'Starting'])
    assert.equal(failed.execution_state, 'Failed')
    assert.equal(f.starts.length, 0)
  })
})

test('a released profile timeout above five minutes reaches the Worker start plan', async t => {
  const f = await fixture(t, { timeoutMs: 360_000 })
  const receipt = await f.submit('长超时验证')
  await f.execution.tick(f.session)
  const start = f.starts.find(command => command.command === 'start')
  assert.ok(start)
  assert.equal(start.plan.execution_timeout_ms, 360_000)
  assert.equal(start.plan.approval_deadline_ms, 120_000)
  assert.equal(receipt.execution_state, 'Queued')
})

test('Codex execution persists native thread binding changes, files and session output without changing task IDs', async t => {
  const f = await fixture(t, { scenario: 'thread_changed' })
  const receipt = await f.submit('端到端测试正文')
  assert.equal(receipt.execution_state, 'Queued')
  await f.execution.tick(f.session)
  const [start] = f.starts
  assert.equal(start.command, 'start')
  assert.equal(start.plan.runtime, 'codex')
  assert.equal(start.plan.route, route)
  assert.deepEqual(Object.keys(start.plan.context).sort(), ['current_message_id', 'messages'])
  assert.equal(start.plan.context.current_message_id, start.plan.context.messages.at(-1).message_id)
  assert.equal(start.plan.context.messages.at(-1).content, '端到端测试正文')
  for (const removed of ['runtime_profile_id', 'model_binding_id', 'tool_policy', 'workspace']) {
    assert.equal(Object.hasOwn(start.plan, removed), false, removed)
  }

  const staged = await f.waitForState(receipt.task_id, ['Finalizing', 'Failed', 'Unknown'])
  assert.equal(staged.execution_state, 'Finalizing')
  f.delivery.finishPending()
  const delivered = f.tasks.getTask(f.session, { task_id: receipt.task_id })
  assert.equal(delivered.execution_state, 'Succeeded')
  assert.equal(delivered.task_result, 'delivered')
  assert.equal(delivered.task_id, receipt.task_id)
  assert.equal(delivered.session_id, receipt.session_id)
  assert.equal(delivered.execution_id, receipt.execution_id)
  assert.equal(await readFile(join(f.objectRoot, receipt.execution_id, 'result.md'), 'utf8'), '收到 😀')

  const bindings = f.storage.transaction(tx => tx.context.bindings(receipt.execution_id))
  assert.equal(bindings.length, 2)
  assert.ok(bindings.every(binding => binding.runtime === 'codex'))
  const first = bindings.find(binding => binding.nativeSessionId === 'thread-fixture-1')
  const current = bindings.find(binding => binding.nativeSessionId === 'thread-fixture-2')
  assert.ok(first && current)
  assert.notEqual(first.endedAt, null)
  assert.equal(current.endedAt, null)
  assert.equal(f.storage.transaction(tx => tx.context.currentBinding(receipt.execution_id)).nativeSessionId, 'thread-fixture-2')
  assert.equal(f.storage.transaction(tx => tx.context.bindingByNative('codex', 'thread-fixture-2')).executionId, receipt.execution_id)
  assert.equal(f.storage.transaction(tx => tx.context.bindingByNative('codex', 'thread-fixture-1')), undefined)

  const messages = await f.messages(receipt.session_id)
  assert.deepEqual(messages.map(message => [message.role, message.content]), [
    ['user', '端到端测试正文'], ['assistant', '收到 😀'],
  ])
  const observed = (await readFile(join(f.folder, 'codex', 'codex-observed.jsonl'), 'utf8'))
    .trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
  const turnStart = observed.find(item => item.type === 'request' && item.method === 'turn/start')
  assert.deepEqual(turnStart.params.input, [{ type: 'text', text: '端到端测试正文' }])
  const finalReport = f.tasks.getTask(f.session, { task_id: receipt.task_id })
  assert.equal(finalReport.turn_id, receipt.turn_id)
})

test('Codex multi-turn continuation keeps one task and session with distinct executions and per-turn files', async t => {
  const f = await fixture(t, { scenario: 'per_process' })
  const first = await f.submit('第一轮 Codex 目标')
  await f.execution.tick(f.session)
  const staged1 = await f.waitForState(first.task_id, ['Finalizing', 'Failed', 'Unknown'])
  assert.equal(staged1.execution_state, 'Finalizing')
  f.delivery.finishPending()
  const firstView = f.tasks.getTask(f.session, { task_id: first.task_id })
  assert.equal(firstView.task_result, 'delivered')
  assert.equal(firstView.execution_state, 'Succeeded')
  assert.equal(firstView.turn_no, 1)

  const second = await f.tasks.continueTask(f.session, {
    task_id: firstView.task_id, session_id: firstView.session_id, expected_turn_id: firstView.turn_id,
    message: '第二轮 Codex 目标', input_refs: [],
  }, metadata())
  assert.equal(second.task_id, first.task_id)
  assert.equal(second.session_id, first.session_id)
  assert.equal(second.turn_no, 2)
  assert.notEqual(second.turn_id, first.turn_id)
  assert.notEqual(second.execution_id, first.execution_id)
  await f.execution.tick(f.session)
  const staged2 = await f.waitForState(first.task_id, ['Finalizing', 'Failed', 'Unknown'])
  assert.equal(staged2.execution_state, 'Finalizing')
  f.delivery.finishPending()
  const final = f.tasks.getTask(f.session, { task_id: first.task_id })
  assert.equal(final.task_result, 'delivered')
  assert.equal(final.turn_no, 2)
  assert.equal(final.execution_id, second.execution_id)
  assert.deepEqual(final.turn_summaries.map(turn => [turn.turn_no, turn.turn_id, turn.execution_id, turn.status]), [
    [1, first.turn_id, first.execution_id, 'delivered'],
    [2, second.turn_id, second.execution_id, 'delivered'],
  ])

  assert.equal(f.starts.length, 2)
  const [firstStart, secondStart] = f.starts
  assert.equal(firstStart.plan.context.messages.at(-1).content, '第一轮 Codex 目标')
  assert.equal(secondStart.plan.runtime, 'codex')
  assert.equal(secondStart.plan.context.messages.at(-1).content, '第二轮 Codex 目标')
  assert.equal(Object.hasOwn(secondStart.plan.context, 'turn_no'), false)
  assert.deepEqual(secondStart.plan.context.messages.map(message => [message.role, message.content]), [
    ['user', '第一轮 Codex 目标'], ['assistant', '收到 😀'], ['user', '第二轮 Codex 目标'],
  ])
  assert.equal(await readFile(join(f.objectRoot, first.execution_id, 'result.md'), 'utf8'), '收到 😀')
  assert.equal(await readFile(join(f.objectRoot, second.execution_id, 'result.md'), 'utf8'), '收到 😀')
  assert.deepEqual((await f.messages(first.session_id)).map(message => [message.role, message.content]), [
    ['user', '第一轮 Codex 目标'], ['assistant', '收到 😀'],
    ['user', '第二轮 Codex 目标'], ['assistant', '收到 😀'],
  ])
  for (const executionId of [first.execution_id, second.execution_id]) {
    const bindings = f.storage.transaction(tx => tx.context.bindings(executionId))
    assert.equal(bindings.length, 1)
    assert.equal(bindings[0].runtime, 'codex')
  }
  assert.notEqual(
    f.storage.transaction(tx => tx.context.currentBinding(first.execution_id)).nativeSessionId,
    f.storage.transaction(tx => tx.context.currentBinding(second.execution_id)).nativeSessionId,
  )
})

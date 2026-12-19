// Host-side tool execution control: policy decisions, pending approvals, stop/disconnect denial and redacted timeline events.
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, URL } from 'node:url'
import { stageCandidate } from '../../apps/platform-host/src/stage-candidate.ts'
import {
  createExecutionControl, createLocalIdentity, createPiCatalog, createTaskOperations, createTaskQueue, initializePiPreset,
} from '../../packages/platform-core/dist/index.js'
import { openStorage } from '../../packages/storage/dist/sqlite/index.js'

const migrations = fileURLToPath(new URL('../../packages/storage/src/sqlite/migrations/', import.meta.url))
const requireStorage = createRequire(new URL('../../packages/storage/package.json', import.meta.url))
const Database = requireStorage('better-sqlite3')
const route = 'agnes-cn/agnes-2.5-flash'
const metadata = (idempotency_key = randomUUID()) => ({ request_id: randomUUID(), idempotency_key })

async function setup(t) {
  const dir = await mkdtemp(join(tmpdir(), 'mofang-tool-execution-'))
  const filename = join(dir, 'test.sqlite')
  let now = Date.UTC(2026, 11, 18, 9, 0, 0)
  const stores = []
  const outgoing = []
  let proof
  let peer
  const hash = content => createHash('sha256').update(content).digest('hex')
  t.after(async () => {
    for (const close of stores) close()
    await rm(dir, { recursive: true, force: true })
  })
  function sql(run) {
    const db = new Database(filename)
    db.pragma('foreign_keys = ON')
    try { return run(db) } finally { db.close() }
  }
  function connect() {
    const connection = {
      generation: randomUUID(), isCurrent: () => peer === connection,
      send: message => outgoing.push(message),
      inspect: async () => undefined,
    }
    peer = connection
  }
  connect()
  return {
    hash,
    sql,
    now: () => now,
    elapse: ms => { now += ms },
    outgoing,
    disconnect() { peer = undefined },
    open(limits, control = {}) {
      const storage = openStorage(filename, migrations)
      stores.push(storage.close)
      const deps = { transaction: storage.transaction, clock: () => now, newId: randomUUID, hash }
      const identity = createLocalIdentity({ ...deps, read: storage.identity, verify: () => true })
      proof ??= {
        instanceId: identity.prepare().instanceId, credentialRef: randomUUID(),
        publicKey: 'P'.repeat(60), signature: '', pending: true,
      }
      const session = identity.authenticate(randomUUID(), proof)
      assert.ok(session)
      initializePiPreset(deps, session)
      const catalog = createPiCatalog({ ...deps, probe: async () => ({
        runtime: { status: 'ready', version: '1.10.0' },
        gateway: { status: 'ready', routes: [{ route, routing: 'exact' }] },
      }) })
      const execution = createExecutionControl({
        ...deps, queue: createTaskQueue({ ...deps, catalog, ...(limits ? { limits } : {}) }),
        connection: () => peer, ...control,
        stage(id, text, digest) { stageCandidate(dir, id, text, digest) },
      })
      const api = createTaskOperations({ ...deps, catalog, execution })
      return {
        storage, execution, api, session,
        async submit(goal = '工具执行测试') {
          const summary = await catalog.getAgentRunSummary(session, { agent_id: 'pi' })
          return api.submitTask(session, {
            workspace_id: storage.workspaces.findDefault(session.actorId).id,
            agent_id: 'pi', expected_agent_version_id: summary.agent_version_id,
            model_binding_id: summary.model_candidates.find(candidate => candidate.selection.route === route).model_binding_id,
            input_refs: [], goal,
          }, metadata())
        },
        advance: () => execution.tick(session),
        get: task => api.getTask(session, { task_id: task.task_id }),
        stop: (task, intent) => api.cancelTask(session, {
          task_id: task.task_id, execution_id: task.execution_id, expected_revision: task.revision,
        }, intent),
        events: (task, options = {}) => api.listSessionEvents(session, { session_id: task.session_id, limit: 100, ...options }),
        timeline: task => api.taskTimeline(session, { task_id: task.task_id }),
        report(command, run, sourceKey = 'fixture-' + randomUUID()) {
          execution.receive({
            kind: 'worker.report', version: 1, generation: command.generation, command_id: command.command_id,
            execution_id: command.execution_id, revision: command.revision, source_key: sourceKey,
            occurred_at: new Date(now).toISOString(), run,
          })
        },
      }
    },
  }
}

function toolRequest(env, start, { tool = 'fs.read', args = { path: 'out/note.md' }, summary, requestId = randomUUID(), ...extra } = {}) {
  return {
    kind: 'worker.tool_request', version: 1, generation: start.generation, command_id: start.command_id,
    execution_id: start.execution_id, revision: start.revision, request_id: requestId,
    tool_name: tool, arguments: args, arguments_hash: env.hash(JSON.stringify(args)),
    argument_summary: summary ?? `${tool} path=${args.path ?? ''}`, allowed_roots: ['.'], symlinks: [],
    occurred_at: new Date(env.now()).toISOString(), ...extra,
  }
}

function toolEvent(env, start, requestId, status, extra = {}) {
  return {
    kind: 'worker.tool_event', version: 1, generation: start.generation, command_id: start.command_id,
    execution_id: start.execution_id, revision: start.revision, request_id: requestId,
    status, occurred_at: new Date(env.now()).toISOString(), ...extra,
  }
}

function toolPolicy() {
  return {
    schema_version: 1, policy_rules_version: 1,
    allowed_tools: ['fs.read', 'shell.exec'], approval_mode: 'required',
    tools: [
      {
        catalog_version_id: 'fs-read-v1', tool_id: 'fs.read', version: 1, status: 'enabled',
        name: '读取文件', risk_level: 'low', rules: { kind: 'workspace_read', path_max_length: 512 },
      },
      {
        catalog_version_id: 'shell-exec-v1', tool_id: 'shell.exec', version: 1, status: 'enabled',
        name: '执行白名单命令', risk_level: 'high',
        rules: { kind: 'shell_command', command_whitelist: ['node'], max_args: 8, arg_max_length: 512 },
      },
    ],
  }
}

function setToolPolicy(env, executionId, policy) {
  env.sql(db => {
    const row = db.prepare("SELECT content_json FROM snapshots WHERE execution_id = ? AND kind = 'policy'").get(executionId)
    const content = JSON.parse(row.content_json)
    if (policy === undefined) delete content.tool_policy
    else content.tool_policy = policy
    db.prepare("UPDATE snapshots SET content_json = ?, digest = ? WHERE execution_id = ? AND kind = 'policy'")
      .run(JSON.stringify(content), env.hash(JSON.stringify(content)), executionId)
  })
}

async function runningTask(t, control = {}) {
  const env = await setup(t)
  const host = env.open(undefined, control)
  const task = await host.submit()
  setToolPolicy(env, task.execution_id, toolPolicy())
  await host.advance()
  const [start] = env.outgoing
  assert.equal(start.command, 'start')
  assert.ok(start.plan.tool_policy)
  host.report(start, { state: 'running' })
  const events = () => host.events(task).frames.filter(frame => frame.kind === 'event').map(frame => frame.event)
  return { env, host, task, start, events }
}

const toolEvents = events => events().filter(event => event.event_type.startsWith('tool.'))
const decisions = env => env.outgoing.filter(command => command.command === 'tool_decision')

test('Host decides tool calls from the fixed policy and writes redacted lifecycle events', async t => {
  const { env, host, task, start, events } = await runningTask(t)
  assert.deepEqual(start.plan.tool_policy.allowed_tools, ['fs.read', 'shell.exec'])
  assert.equal(start.plan.tool_policy.approval_mode, 'required')

  const request = toolRequest(env, start)
  host.execution.receive(request)
  assert.deepEqual(decisions(env).map(command => ({
    decision: command.decision, reason_code: command.reason_code, request_id: command.request_id,
  })), [{ decision: 'allow', reason_code: 'allowed_workspace_operation', request_id: request.request_id }])
  const [requested, decided] = toolEvents(events)
  assert.equal(requested.event_type, 'tool.requested')
  assert.equal(requested.source, 'platform')
  assert.deepEqual(requested.payload, {
    tool_name: 'fs.read', arguments_hash: request.arguments_hash, argument_summary: 'fs.read path=out/note.md',
  })
  assert.equal(decided.event_type, 'tool.decided')
  assert.deepEqual(decided.payload, {
    tool_name: 'fs.read', arguments_hash: request.arguments_hash, decision: 'allow',
    reason_code: 'allowed_workspace_operation', argument_summary: 'fs.read path=out/note.md',
  })

  host.execution.receive(toolEvent(env, start, request.request_id, 'started'))
  host.execution.receive(toolEvent(env, start, request.request_id, 'finished', { duration_ms: 25, detail: 'tool_execution_completed' }))
  // Retransmitted requests and lifecycle reports never duplicate timeline events.
  host.execution.receive(request)
  host.execution.receive(toolEvent(env, start, request.request_id, 'started'))
  host.execution.receive(toolEvent(env, start, request.request_id, 'finished', { duration_ms: 25, detail: 'tool_execution_completed' }))
  assert.equal(decisions(env).length, 2)
  const lifecycle = toolEvents(events).filter(event => ['tool.started', 'tool.finished'].includes(event.event_type))
  assert.deepEqual(lifecycle.map(event => event.event_type), ['tool.started', 'tool.finished'])
  assert.equal(lifecycle[0].source, 'adapter')
  assert.deepEqual(lifecycle[1].payload, {
    tool_name: 'fs.read', request_id: request.request_id, duration_ms: 25, result_summary: 'tool_execution_completed',
  })

  // Denials record the policy reason without lifecycle events, even if the worker reports one anyway.
  const curl = toolRequest(env, start, { tool: 'shell.exec', args: { command: 'curl', args: ['http://example.com'] }, summary: 'shell.exec command=curl' })
  host.execution.receive(curl)
  host.execution.receive(toolEvent(env, start, curl.request_id, 'started'))
  assert.equal(decisions(env).at(-1).reason_code, 'command_not_allowed')
  assert.equal(decisions(env).at(-1).decision, 'deny')
  assert.equal(toolEvents(events).some(event => event.payload.request_id === curl.request_id), false)

  host.execution.receive(toolRequest(env, start, { tool: 'fs.write', args: { path: 'out/report.md', content: '正文内容' } }))
  assert.equal(decisions(env).at(-1).reason_code, 'tool_not_registered')
  host.execution.receive(toolRequest(env, start, { args: { path: '../secret.txt' } }))
  assert.equal(decisions(env).at(-1).reason_code, 'path_outside_root')
  host.execution.receive(toolRequest(env, start, { args: { path: 'out/note.md', api_key: 'sk-secret12345' } }))
  assert.equal(decisions(env).at(-1).reason_code, 'credential_field_forbidden')

  // Summaries redact credential strings and host paths before persisting events.
  const node = toolRequest(env, start, {
    tool: 'shell.exec', args: { command: 'node', args: ['scripts/build.mjs'] },
  })
  host.execution.receive(node)
  assert.equal(decisions(env).at(-1).decision, 'pending_approval')
  const bearer = toolRequest(env, start, {
    tool: 'shell.exec', args: { command: 'node', args: ['Bearer secret-token-abc'] },
  })
  host.execution.receive(bearer)
  assert.equal(decisions(env).at(-1).reason_code, 'credential_field_forbidden')
  const hostPath = toolRequest(env, start, {
    tool: 'shell.exec', args: { command: 'node', args: ['/Users/alice/private.txt'] },
  })
  host.execution.receive(hostPath)
  assert.equal(decisions(env).at(-1).reason_code, 'host_path_forbidden')
  const serialized = JSON.stringify(events())
  assert.doesNotMatch(serialized, /sk-secret12345|secret-token-abc|Users\/alice|正文内容/)
  assert.match(serialized, /\[REDACTED/)
  assert.ok(serialized.includes('[REDACTED_PATH]'))
  const timeline = host.timeline(task)
  assert.ok(timeline.turns[0].progress.some(event => event.event_type === 'tool.finished'))
  assert.ok(timeline.turns[0].progress.some(event => event.event_type === 'tool.decided'))
})

test('Approval-required tools wait for a decision and time out to a deny decision', async t => {
  const { env, host, start, events } = await runningTask(t, { approvalTtlMs: 500 })
  const request = toolRequest(env, start, {
    tool: 'shell.exec', args: { command: 'node', args: ['scripts/build.mjs'] },
  })
  host.execution.receive(request)
  assert.equal(decisions(env).length, 1)
  assert.deepEqual(decisions(env)[0].decision, 'pending_approval')
  assert.equal(decisions(env)[0].reason_code, 'approval_required')
  const pending = toolEvents(events)
  assert.deepEqual(pending.map(event => event.event_type), ['tool.requested', 'tool.decided'])
  assert.equal(pending[1].payload.decision, 'require_approval')
  assert.equal(pending[1].payload.reason_code, 'approval_required')

  // Lifecycle reports for a request that is not allowed are ignored.
  host.execution.receive(toolEvent(env, start, request.request_id, 'started'))
  assert.equal(toolEvents(events).length, 2)

  env.elapse(499)
  await host.advance()
  assert.equal(decisions(env).length, 1)
  env.elapse(1)
  await host.advance()
  assert.equal(decisions(env).length, 2)
  assert.equal(decisions(env)[1].decision, 'deny')
  assert.equal(decisions(env)[1].reason_code, 'approval_timed_out')
  const resolved = toolEvents(events)
  assert.equal(resolved.length, 3)
  assert.equal(resolved[2].event_type, 'tool.decided')
  assert.equal(resolved[2].payload.decision, 'deny')
  assert.equal(resolved[2].payload.reason_code, 'approval_timed_out')

  // A late retransmission replays the deny without adding events.
  host.execution.receive(request)
  assert.equal(decisions(env).length, 3)
  assert.equal(decisions(env)[2].reason_code, 'approval_timed_out')
  assert.equal(toolEvents(events).length, 3)
})

test('a Worker-side denial reaches the timeline and audit without sending a decision back', async t => {
  const { env, host, task, start, events } = await runningTask(t, { approvalTtlMs: 60_000 })
  const request = toolRequest(env, start, {
    tool: 'shell.exec', args: { command: 'node', args: ['scripts/build.mjs'] },
  })
  host.execution.receive(request)
  assert.equal(decisions(env).length, 1)
  assert.equal(decisions(env)[0].decision, 'pending_approval')
  const before = decisions(env).length

  // The Worker's fallback timer expired before the Host decided; it reports the denial.
  host.execution.receive({
    kind: 'worker.tool_result', version: 1, generation: start.generation, command_id: start.command_id,
    execution_id: start.execution_id, revision: start.revision, request_id: request.request_id,
    reason_code: 'approval_timed_out', occurred_at: new Date(env.now()).toISOString(),
  })
  const denied = toolEvents(events).at(-1)
  assert.equal(denied.event_type, 'tool.decided')
  assert.equal(denied.source, 'platform')
  assert.equal(denied.payload.decision, 'deny')
  assert.equal(denied.payload.reason_code, 'approval_timed_out')
  assert.equal(decisions(env).length, before, 'no redundant decision is sent back to the Worker')

  const audit = env.sql(db => db.prepare(
    "SELECT outcome, reason_code FROM audit_entries WHERE operation = 'tool.execution' AND reason_code = 'approval_timed_out'").all())
  assert.deepEqual(audit, [{ outcome: 'denied', reason_code: 'approval_timed_out' }])

  // A late retransmission does not duplicate the denial.
  host.execution.receive({
    kind: 'worker.tool_result', version: 1, generation: start.generation, command_id: start.command_id,
    execution_id: start.execution_id, revision: start.revision, request_id: request.request_id,
    reason_code: 'approval_timed_out', occurred_at: new Date(env.now()).toISOString(),
  })
  assert.equal(toolEvents(events).filter(event => event.event_type === 'tool.decided').length, 2)
  assert.equal(host.get(task).execution_state, 'Running')
})

test('Stopping an execution denies its waiting approval and never replays it', async t => {
  const { env, host, task, start, events } = await runningTask(t, { approvalTtlMs: 60_000 })
  const request = toolRequest(env, start, { tool: 'shell.exec', args: { command: 'node', args: ['build.mjs'] } })
  host.execution.receive(request)
  assert.equal(decisions(env)[0].decision, 'pending_approval')

  const stopping = host.stop(host.get(task), metadata())
  assert.equal(stopping.execution_state, 'Interrupting')
  await host.advance()
  const interrupt = env.outgoing.find(command => command.command === 'interrupt')
  assert.ok(interrupt)
  const stopped = decisions(env).find(command => command.decision === 'deny')
  assert.ok(stopped)
  assert.equal(stopped.reason_code, 'execution_stopped')
  assert.equal(stopped.request_id, request.request_id)
  const denied = toolEvents(events).at(-1)
  assert.equal(denied.event_type, 'tool.decided')
  assert.equal(denied.payload.reason_code, 'execution_stopped')

  host.report(interrupt, { state: 'finished', evidence: {
    outcome: 'interrupted', evidence: 'settled_aborted', interrupt_command_id: interrupt.command_id,
  } })
  assert.equal(host.get(task).execution_state, 'Interrupted')
  const count = toolEvents(events).length
  host.execution.receive(request)
  assert.equal(toolEvents(events).length, count)
  await host.advance()
  assert.equal(toolEvents(events).length, count)
})

test('Settling or disconnecting the worker resolves pending approvals without replay', async t => {
  await t.test('natural settlement', async t => {
    const { env, host, start, events } = await runningTask(t, { approvalTtlMs: 60_000 })
    const request = toolRequest(env, start, { tool: 'shell.exec', args: { command: 'node', args: ['build.mjs'] } })
    host.execution.receive(request)
    host.report(start, { state: 'finished', evidence: {
      outcome: 'normal', evidence: 'settled_with_final_answer', actual_route: null, candidate_text: '完成',
    } })
    const denied = decisions(env).find(command => command.decision === 'deny')
    assert.equal(denied.reason_code, 'execution_stopped')
    assert.equal(denied.request_id, request.request_id)
    const final = toolEvents(events).at(-1)
    assert.equal(final.event_type, 'tool.decided')
    assert.equal(final.payload.reason_code, 'execution_stopped')
    env.elapse(60_001)
    await host.advance()
    assert.equal(decisions(env).filter(command => command.decision === 'deny').length, 1)
  })
  await t.test('disconnect', async t => {
    const { env, host, task, start, events } = await runningTask(t, { approvalTtlMs: 60_000 })
    const request = toolRequest(env, start, { tool: 'shell.exec', args: { command: 'node', args: ['build.mjs'] } })
    host.execution.receive(request)
    const before = decisions(env).length
    env.disconnect()
    host.execution.disconnect()
    assert.equal(host.get(task).execution_state, 'Unknown')
    const denied = toolEvents(events).find(event => event.event_type === 'tool.decided' && event.payload.decision === 'deny')
    assert.equal(denied.payload.reason_code, 'worker_disconnected')
    assert.equal(decisions(env).length, before)
    // Disconnected workers cannot reintroduce decisions or lifecycle events.
    host.execution.receive(request)
    host.execution.receive(toolEvent(env, start, request.request_id, 'started'))
    assert.equal(toolEvents(events).filter(event => event.event_type === 'tool.decided').length, 2)
    assert.equal(toolEvents(events).some(event => event.event_type === 'tool.started'), false)
  })
})

test('Legacy snapshots without tool_policy deny every tool request', async t => {
  const env = await setup(t)
  const host = env.open()
  const task = await host.submit()
  // Simulate a policy snapshot captured before tool_policy existed.
  setToolPolicy(env, task.execution_id, toolPolicy())
  setToolPolicy(env, task.execution_id, undefined)
  await host.advance()
  const [start] = env.outgoing
  assert.equal(start.plan.tool_policy, undefined)
  host.report(start, { state: 'running' })
  host.execution.receive(toolRequest(env, start))
  const decision = decisions(env).at(-1)
  assert.equal(decision.decision, 'deny')
  assert.equal(decision.reason_code, 'tool_not_registered')
  const events = host.events(task).frames.filter(frame => frame.kind === 'event').map(frame => frame.event)
  assert.deepEqual(events.filter(event => event.event_type.startsWith('tool.')).map(event => [event.event_type, event.payload.reason_code ?? null]),
    [['tool.requested', null], ['tool.decided', 'tool_not_registered']])
})

test('Malformed tool requests are ignored or denied without leaking raw values', async t => {
  const { env, host, start, events } = await runningTask(t)
  const base = toolRequest(env, start)
  for (const overrides of [
    { request_id: randomUUID(), generation: randomUUID() },
    { request_id: randomUUID(), revision: start.revision + 1 },
    { request_id: randomUUID(), command_id: randomUUID() },
  ]) {
    host.execution.receive({ ...base, ...overrides })
  }
  assert.equal(decisions(env).length, 0)
  assert.equal(toolEvents(events).length, 0)

  host.execution.receive(toolRequest(env, start, { allowed_roots: ['/tmp/escape'] }))
  assert.equal(decisions(env).at(-1).reason_code, 'invalid_arguments')
  host.execution.receive(toolRequest(env, start, { symlinks: ['a\u0000b'] }))
  assert.equal(decisions(env).at(-1).reason_code, 'invalid_arguments')
  host.execution.receive(toolRequest(env, start, { arguments_hash: 'a'.repeat(64) }))
  assert.equal(decisions(env).at(-1).reason_code, 'invalid_arguments')
  host.execution.receive(toolRequest(env, start, { tool: 'fs\u0000read' }))
  assert.equal(decisions(env).at(-1).reason_code, 'tool_not_registered')
  const serialized = JSON.stringify(toolEvents(events))
  assert.equal(serialized.includes('/tmp/escape'), false)
  assert.equal(serialized.includes('\u0000'), false)
  assert.equal(toolEvents(events).at(-1).payload.tool_name, 'fs read')
})

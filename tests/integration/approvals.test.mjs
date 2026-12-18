// Single-shot tool approvals: scoped redacted reads, one-shot decisions, expiry/invalidation and audited denial.
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, URL } from 'node:url'
import { createDesktopDispatch } from '../../apps/platform-host/src/desktop-dispatch.ts'
import { createHttpApp } from '../../apps/platform-host/dist/transports/http/index.mjs'
import { stageCandidate } from '../../apps/platform-host/src/stage-candidate.ts'
import {
  apiErrorSchema, approvalDecideHeadersSchema, approvalDecideHttp, approvalGetHttp,
  approvalsListHttp, auditListHttp,
} from '../../packages/contracts/dist/public/index.js'
import {
  createApprovalOperations, createExecutionControl, createLocalIdentity, createPiCatalog,
  createPlatform, createTaskOperations, createTaskQueue, initializePiPreset,
} from '../../packages/platform-core/dist/index.js'
import { openStorage } from '../../packages/storage/dist/sqlite/index.js'

const migrations = fileURLToPath(new URL('../../packages/storage/src/sqlite/migrations/', import.meta.url))
const requireStorage = createRequire(new URL('../../packages/storage/package.json', import.meta.url))
const Database = requireStorage('better-sqlite3')
const route = 'agnes-cn/agnes-2.5-flash'
const metadata = (idempotency_key = randomUUID()) => ({ request_id: randomUUID(), idempotency_key })
const approvalTtlMs = 60_000

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'mofang-approvals-'))
  const filename = join(dir, 'test.sqlite')
  let now = Date.UTC(2026, 11, 18, 10, 0, 0)
  const stores = []
  const outgoing = []
  let peer
  let proof
  const hash = content => createHash('sha256').update(content).digest('hex')
  t.after(async () => {
    for (const close of stores.reverse()) close()
    await rm(dir, { recursive: true, force: true })
  })
  function sql(run) {
    const db = new Database(filename)
    db.pragma('foreign_keys = ON')
    try { return run(db) } finally { db.close() }
  }
  function connect() {
    peer = {
      generation: randomUUID(), isCurrent: () => peer === peer,
      send: command => outgoing.push(command), inspect: async () => undefined,
    }
  }
  connect()
  const deps = { transaction: null, clock: () => now, newId: randomUUID, hash }
  const host = {
    outgoing, hash,
    now: () => now,
    elapse: ms => { now += ms },
    sql,
    decisions: () => outgoing.filter(command => command.command === 'tool_decision'),
    async open() {
      const storage = openStorage(filename, migrations)
      stores.push(storage.close)
      Object.assign(deps, { transaction: storage.transaction })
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
        ...deps, approvalTtlMs, queue: createTaskQueue({ ...deps, catalog }),
        connection: () => peer,
        stage: (id, text, digest) => stageCandidate(dir, id, text, digest),
      })
      const tasks = createTaskOperations({ ...deps, catalog, execution })
      const approvals = createApprovalOperations({
        ...deps, resolveApproval: (id, decision, reason) => execution.resolveApproval(id, decision, reason),
      })
      const platform = createPlatform({ isInitialized: storage.isInitialized, workerState: () => 'ready' }, deps)
      const generation = randomUUID()
      const dispatch = createDesktopDispatch(platform, identity.authorize, randomUUID,
        catalog, tasks, true, undefined, undefined, undefined, approvals)
      return {
        session, execution, approvals,
        async call(operation, input, attempt = {}, actor = session) {
          return (await dispatch({
            kind: 'desktop.request', version: 1, id: randomUUID(), generation,
            request_id: randomUUID(), operation, input, ...attempt,
          }, actor, generation)).response
        },
        async submit() {
          const summary = await catalog.getAgentRunSummary(session, { agent_id: 'pi' })
          const candidate = summary.model_candidates.find(item => item.selection.route === route)
          return tasks.submitTask(session, {
            workspace_id: storage.workspaces.findDefault(session.actorId).id,
            agent_id: 'pi', expected_agent_version_id: summary.agent_version_id,
            model_binding_id: candidate.model_binding_id, input_refs: [], goal: '生成汇总文件',
          }, metadata())
        },
        events: task => tasks.listSessionEvents(session, { session_id: task.session_id, limit: 100 }),
      }
    },
  }
  return host
}

function policy() {
  return {
    schema_version: 1, policy_rules_version: 1, approval_mode: 'required',
    allowed_tools: ['fs.write', 'shell.exec'],
    tools: [
      { catalog_version_id: 'fs-write-v1', tool_id: 'fs.write', version: 1, status: 'enabled',
        name: '写入文件', risk_level: 'low',
        rules: { kind: 'workspace_write', path_max_length: 512, content_max_bytes: 4096 } },
      { catalog_version_id: 'shell-exec-v1', tool_id: 'shell.exec', version: 1, status: 'enabled',
        name: '执行命令', risk_level: 'high',
        rules: { kind: 'shell_command', command_whitelist: ['node'], max_args: 8, arg_max_length: 512 } },
    ],
  }
}

async function pending(host, tool, args, summary) {
  const env = await host.open()
  const task = await env.submit()
  host.sql(db => {
    const row = db.prepare("SELECT content_json FROM snapshots WHERE execution_id = ? AND kind = 'policy'").get(task.execution_id)
    const content = JSON.parse(row.content_json)
    content.tool_policy = policy()
    db.prepare('UPDATE snapshots SET content_json = ?, digest = ? WHERE execution_id = ? AND kind = ?')
      .run(JSON.stringify(content), host.hash(JSON.stringify(content)), task.execution_id, 'policy')
  })
  await env.execution.tick(env.session)
  const [start] = host.outgoing
  assert.equal(start.command, 'start')
  env.execution.receive({
    kind: 'worker.report', version: 1, generation: start.generation, command_id: start.command_id,
    execution_id: start.execution_id, revision: start.revision, source_key: 'fixture-running',
    occurred_at: new Date(host.now()).toISOString(), run: { state: 'running' },
  })
  const requestId = randomUUID()
  env.execution.receive({
    kind: 'worker.tool_request', version: 1, generation: start.generation, command_id: start.command_id,
    execution_id: start.execution_id, revision: start.revision, request_id: requestId,
    tool_name: tool, arguments: args, arguments_hash: host.hash(JSON.stringify(args)),
    argument_summary: summary, allowed_roots: ['.'], symlinks: [],
    occurred_at: new Date(host.now()).toISOString(),
  })
  const decided = host.decisions().at(-1)
  assert.equal(decided.decision, 'pending_approval')
  const listed = await env.call('approvals.list', {})
  assert.equal(listed.ok, true, JSON.stringify(listed.error))
  assert.equal(listed.data.items.length, 1)
  return { env, task, start, requestId, args, approval: listed.data.items[0] }
}

function decideInput(approval, args, decision = 'approve') {
  return {
    approval_id: approval.approval_id, decision, expected_revision: approval.revision,
    arguments_hash: approval.arguments_hash ?? approvalHash(args),
  }
}

function approvalHash(args) {
  return createHash('sha256').update(JSON.stringify(args)).digest('hex')
}

test('a low-risk write is confirmed once, reaches the worker and leaves a redacted audit entry', async t => {
  const host = await fixture(t)
  const args = { path: 'out/summary.csv', content: 'secret-body,do-not-leak\n1,2\n' }
  const { env, approval } = await pending(host, 'fs.write', args, 'fs.write path=out/summary.csv content_bytes=28')
  assert.equal(approval.status, 'Pending')
  assert.equal(approval.risk_level, 'low')
  assert.equal(approval.argument_summary.includes('secret-body'), false)
  const fetched = await env.call('approvals.get', { approval_id: approval.approval_id })
  assert.equal(fetched.ok, true, JSON.stringify(fetched.error))
  assert.deepEqual(fetched.data, approval)

  const first = await env.call('approvals.decide', decideInput(approval, args), metadata('approve-once'))
  assert.equal(first.ok, true, JSON.stringify(first.error))
  assert.equal(first.data.status, 'Approved')
  assert.equal(first.data.consumption, 'Claimed')
  assert.equal(first.data.revision, 2)
  assert.equal(host.decisions().at(-1).decision, 'allow')
  assert.equal(host.decisions().at(-1).reason_code, 'approval_granted')

  const replay = await env.call('approvals.decide', decideInput(approval, args), metadata('approve-once'))
  assert.deepEqual(replay.data, first.data)
  const again = await env.call('approvals.decide', decideInput(approval, args), metadata('approve-twice'))
  assert.equal(again.ok, false)
  assert.equal(again.error.code, 'APPROVAL_ALREADY_DECIDED')

  const switched = await env.call('identity.switchRole', { role: 'Admin', expected_revision: 1 }, metadata('admin-audit'))
  assert.equal(switched.ok, true, JSON.stringify(switched.error))
  const audit = await env.call('audit.list', { operation: 'approvals.decide' })
  assert.equal(audit.ok, true, JSON.stringify(audit.error))
  assert.equal(audit.data.items.length, 1)
  assert.equal(audit.data.items[0].actor_id, env.session.actorId)
  assert.equal(audit.data.items[0].role, 'Member')
  assert.equal(audit.data.items[0].outcome, 'Approved')
  assert.equal(JSON.stringify(audit.data.items).includes('secret-body'), false)
})

test('a high-risk request cannot be self-approved but can be self-rejected', async t => {
  const host = await fixture(t)
  const args = { command: 'node', args: ['scripts/report.mjs'] }
  const { env, approval } = await pending(host, 'shell.exec', args, 'shell.exec command=node')
  assert.equal(approval.risk_level, 'high')

  const blocked = await env.call('approvals.decide', decideInput(approval, args), metadata('self-approve'))
  assert.equal(blocked.ok, false)
  assert.equal(blocked.error.code, 'SELF_APPROVAL_FORBIDDEN')
  assert.equal(host.decisions().length, 1)
  assert.equal((await env.call('approvals.get', { approval_id: approval.approval_id })).data.status, 'Pending')

  const rejected = await env.call('approvals.decide', decideInput(approval, args, 'reject'), metadata('self-reject'))
  assert.equal(rejected.ok, true, JSON.stringify(rejected.error))
  assert.equal(rejected.data.status, 'Rejected')
  assert.equal(rejected.data.consumption, 'Invalidated')
  assert.equal(host.decisions().at(-1).decision, 'deny')
  assert.equal(host.decisions().at(-1).reason_code, 'approval_rejected')
})

test('an expired decision and a changed hash never release the tool call', async t => {
  const host = await fixture(t)
  const args = { path: 'out/expired.csv', content: 'a,b\n' }
  const expired = await pending(host, 'fs.write', args, 'fs.write path=out/expired.csv content_bytes=4')
  host.elapse(approvalTtlMs + 1)
  const stale = await expired.env.call('approvals.decide', decideInput(expired.approval, args), metadata('expired'))
  assert.equal(stale.ok, false)
  assert.equal(stale.error.code, 'APPROVAL_EXPIRED')
  assert.equal((await expired.env.call('approvals.get', { approval_id: expired.approval.approval_id })).data.status, 'Expired')

  const other = await fixture(t)
  const args2 = { path: 'out/changed.csv', content: 'a,b\n' }
  const changed = await pending(other, 'fs.write', args2, 'fs.write path=out/changed.csv content_bytes=4')
  const forged = decideInput(changed.approval, args2)
  forged.arguments_hash = createHash('sha256').update('different arguments').digest('hex')
  const invalid = await changed.env.call('approvals.decide', forged, metadata('changed-hash'))
  assert.equal(invalid.ok, false)
  assert.equal(invalid.error.code, 'APPROVAL_INVALIDATED')
  assert.equal((await changed.env.call('approvals.get', { approval_id: changed.approval.approval_id })).data.status, 'Invalidated')
  assert.equal(other.decisions().at(-1).reason_code, 'approval_invalidated')
})

test('only an Admin role can read the audit trail and decisions record the active role', async t => {
  const host = await fixture(t)
  const args = { path: 'out/role.csv', content: 'a,b\n' }
  const { env, approval } = await pending(host, 'fs.write', args, 'fs.write path=out/role.csv content_bytes=4')
  const forbidden = await env.call('audit.list', {})
  assert.equal(forbidden.ok, false)
  assert.equal(forbidden.error.code, 'ROLE_FORBIDDEN')

  const switched = await env.call('identity.switchRole', { role: 'Admin', expected_revision: 1 }, metadata('audit-admin'))
  assert.equal(switched.ok, true, JSON.stringify(switched.error))
  const decided = await env.call('approvals.decide', decideInput(approval, args), metadata('admin-decides'))
  assert.equal(decided.ok, true, JSON.stringify(decided.error))
  const audit = await env.call('audit.list', {})
  assert.equal(audit.ok, true, JSON.stringify(audit.error))
  assert.equal(audit.data.items[0].role, 'Admin')
  assert.equal(audit.data.items[0].outcome, 'Approved')
})

test('approval HTTP routes validate input, bind the worker decision and fail closed without a session', async t => {
  const host = await fixture(t)
  const args = { path: 'out/http.csv', content: 'a,b\n' }
  const { env, approval } = await pending(host, 'fs.write', args, 'fs.write path=out/http.csv content_bytes=4')
  const app = await createHttpApp(undefined, undefined, undefined, undefined, undefined, undefined, {
    resolveSession: () => env.session,
    listApprovals: (session, input) => env.approvals.listApprovals(session, input),
    getApproval: (session, input) => env.approvals.getApproval(session, input),
    decideApproval: (session, input, meta) => env.approvals.decideApproval(session, input, meta),
    listAudit: (session, input) => env.approvals.listAudit(session, input),
  })
  t.after(() => app.close())

  const listed = await app.inject({ method: approvalsListHttp.method, url: approvalsListHttp.path })
  assert.equal(listed.statusCode, 200)
  assert.equal(listed.json().items.length, 1)
  const fetched = await app.inject({
    method: approvalGetHttp.method, url: approvalGetHttp.path.replace(':approval_id', approval.approval_id),
  })
  assert.equal(fetched.statusCode, 200)
  assert.equal(fetched.json().approval_id, approval.approval_id)

  const malformed = await app.inject({
    method: approvalDecideHttp.method, url: approvalDecideHttp.path.replace(':approval_id', approval.approval_id),
    headers: { 'x-request-id': randomUUID(), 'idempotency-key': 'http-approve' },
    payload: { ...decideInput(approval, args), decision: 'maybe' },
  })
  assert.equal(malformed.statusCode, 400)
  assert.equal(apiErrorSchema.parse(malformed.json()).code, 'MALFORMED_REQUEST')

  const decided = await app.inject({
    method: approvalDecideHttp.method, url: approvalDecideHttp.path.replace(':approval_id', approval.approval_id),
    headers: { 'x-request-id': randomUUID(), 'idempotency-key': 'http-approve' },
    payload: decideInput(approval, args),
  })
  assert.equal(decided.statusCode, 200)
  assert.equal(decided.json().status, 'Approved')
  assert.equal(host.decisions().at(-1).decision, 'allow')

  const anonymous = await createHttpApp(undefined, undefined, undefined, undefined, undefined, undefined, {
    listApprovals: (session, input) => env.approvals.listApprovals(session, input),
  })
  t.after(() => anonymous.close())
  const denied = await anonymous.inject({ method: approvalsListHttp.method, url: approvalsListHttp.path })
  assert.equal(denied.statusCode, 401)
  assert.equal(apiErrorSchema.parse(denied.json()).code, 'SESSION_EXPIRED')
  assert.equal(approvalDecideHeadersSchema.safeParse({ 'x-request-id': 'r', 'idempotency-key': 'k' }).success, true)
  assert.equal(auditListHttp.path, '/api/v1/audit')
})

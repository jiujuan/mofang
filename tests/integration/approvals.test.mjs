// Single-shot tool approvals: scoped redacted reads, one-shot decisions, expiry/invalidation and audited denial.
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { createHttpApp } from '@mofang/platform-host/http'
import {
  apiErrorSchema, approvalDecideHeadersSchema, approvalDecideHttp, approvalGetHttp,
  approvalsListHttp, auditListHttp,
} from '@mofang/contracts/public'
import { createHostFixture } from '../support/host-fixture.mjs'

const route = 'agnes-cn/agnes-2.5-flash'
const metadata = (idempotency_key = randomUUID()) => ({ request_id: randomUUID(), idempotency_key })
const approvalTtlMs = 60_000
const decisions = env => env.outgoing.filter(command => command.command === 'tool_decision')

async function fixture(t) {
  const env = await createHostFixture(t, {
    prefix: 'mofang-approvals-',
    start: Date.UTC(2026, 11, 18, 10, 0, 0),
    probe: {
      runtime: { status: 'ready', version: '1.10.0' },
      gateway: { status: 'ready', routes: [{ route, routing: 'exact' }] },
    },
  })
  function open() {
    const host = env.open({ approvalTtlMs })
    return {
      ...host,
      async submit(extra = {}) {
        const summary = await host.catalog.getAgentRunSummary(host.session, { agent_id: 'pi' })
        const candidate = summary.model_candidates.find(item => item.selection.route === route)
        return host.tasks.submitTask(host.session, {
          workspace_id: host.workspace,
          agent_id: 'pi', expected_agent_version_id: summary.agent_version_id,
          model_binding_id: candidate.model_binding_id, input_refs: [], goal: '生成汇总文件', ...extra,
        }, metadata())
      },
      events: task => host.tasks.listSessionEvents(host.session, { session_id: task.session_id, limit: 100 }),
    }
  }
  return { ...env, decisions: () => decisions(env), open }
}

function policy(overrides = {}) {
  return {
    schema_version: 1, policy_rules_version: 1, approval_mode: 'required',
    allowed_tools: ['fs.write', 'shell.exec'],
    ...overrides,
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

async function pending(host, tool, args, summary, options = {}) {
  const env = await host.open()
  const task = await env.submit(options.submit)
  host.sql(db => {
    const row = db.prepare("SELECT content_json FROM snapshots WHERE execution_id = ? AND kind = 'policy'").get(task.execution_id)
    const content = JSON.parse(row.content_json)
    const storedLevel = content.tool_policy?.approval_level ?? 'auto'
    // Keep the level recorded at submission while supplying a test tool policy.
    content.tool_policy = { ...policy(options.policy), approval_level: storedLevel }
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
  if (options.expectPending === false) return { env, task, start, requestId, args }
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
  // The view carries the hash needed to bind a decision, the fixed approval level and a redacted task title.
  assert.equal(approval.arguments_hash, approvalHash(args))
  assert.equal(approval.approval_level, 'auto')
  assert.equal(approval.task_title, '生成汇总文件')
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

test('a single user can approve or reject their own high-risk request', async t => {
  const host = await fixture(t)
  const args = { command: 'node', args: ['scripts/report.mjs'] }
  const { env, approval } = await pending(host, 'shell.exec', args, 'shell.exec command=node')
  assert.equal(approval.risk_level, 'high')

  const approved = await env.call('approvals.decide', decideInput(approval, args), metadata('self-approve'))
  assert.equal(approved.ok, true, JSON.stringify(approved.error))
  assert.equal(approved.data.status, 'Approved')
  assert.equal(approved.data.consumption, 'Claimed')
  assert.equal(host.decisions().at(-1).decision, 'allow')
  assert.equal(host.decisions().at(-1).reason_code, 'approval_granted')

  const rejectHost = await fixture(t)
  const rejectedPending = await pending(rejectHost, 'shell.exec', args, 'shell.exec command=node')
  const rejected = await rejectedPending.env.call(
    'approvals.decide', decideInput(rejectedPending.approval, args, 'reject'), metadata('self-reject'),
  )
  assert.equal(rejected.ok, true, JSON.stringify(rejected.error))
  assert.equal(rejected.data.status, 'Rejected')
  assert.equal(rejected.data.consumption, 'Invalidated')
  assert.equal(rejectHost.decisions().at(-1).decision, 'deny')
  assert.equal(rejectHost.decisions().at(-1).reason_code, 'approval_rejected')
})

test('the submitted approval level is fixed in the snapshot and decides whether a validated call waits', async t => {
  const host = await fixture(t)
  const args = { path: 'out/level.csv', content: 'a,b\n' }
  const strict = await pending(host, 'fs.write', args, 'fs.write path=out/level.csv content_bytes=4', {
    submit: { approval_level: 'read_only' }, policy: { approval_mode: 'none' },
  })
  host.sql(db => {
    const row = db.prepare("SELECT content_json FROM snapshots WHERE execution_id = ? AND kind = 'policy'").get(strict.task.execution_id)
    assert.equal(JSON.parse(row.content_json).tool_policy.approval_level, 'read_only')
  })
  assert.equal(strict.approval.risk_level, 'low')
  assert.equal(strict.approval.approval_level, 'read_only')
  const allowed = await strict.env.call('approvals.decide', decideInput(strict.approval, args), metadata('read-only-approve'))
  assert.equal(allowed.ok, true, JSON.stringify(allowed.error))
  assert.equal(allowed.data.status, 'Approved')
  assert.equal(host.decisions().at(-1).decision, 'allow')

  const openHost = await fixture(t)
  const openArgs = { command: 'node', args: ['scripts/report.mjs'] }
  const open = await pending(openHost, 'shell.exec', openArgs, 'shell.exec command=node', {
    submit: { approval_level: 'full_access' }, expectPending: false,
  })
  openHost.sql(db => {
    const row = db.prepare("SELECT content_json FROM snapshots WHERE execution_id = ? AND kind = 'policy'").get(open.task.execution_id)
    assert.equal(JSON.parse(row.content_json).tool_policy.approval_level, 'full_access')
  })
  assert.equal(openHost.decisions().at(-1).decision, 'allow')
  assert.equal(openHost.decisions().at(-1).reason_code, 'allowed_workspace_operation')
  const none = await open.env.call('approvals.list', {})
  assert.equal(none.ok, true, JSON.stringify(none.error))
  assert.equal(none.data.items.length, 0)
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
  const stored = changed.env.storage.transaction(tx => tx.approvals.get(changed.approval.approval_id))
  assert.equal(stored?.status, 'Invalidated')
  assert.equal(stored?.revision, 1)
  const auditRows = changed.env.sql(db => db.prepare(`SELECT outcome, reason_code FROM audit_entries
    WHERE operation = 'approvals.decide' AND object_id = ?`).all(changed.approval.approval_id))
  assert.ok(auditRows.some(row => row.outcome === 'Invalidated' && row.reason_code === 'approval_invalidated'))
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
  const app = await createHttpApp({
    resolveSession: () => env.session,
    approvals: {
      listApprovals: (session, input) => env.approvals.listApprovals(session, input),
      getApproval: (session, input) => env.approvals.getApproval(session, input),
      decideApproval: (session, input, meta) => env.approvals.decideApproval(session, input, meta),
      listAudit: (session, input) => env.approvals.listAudit(session, input),
    },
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

  const anonymous = await createHttpApp({
    approvals: { listApprovals: (session, input) => env.approvals.listApprovals(session, input) },
  })
  t.after(() => anonymous.close())
  const denied = await anonymous.inject({ method: approvalsListHttp.method, url: approvalsListHttp.path })
  assert.equal(denied.statusCode, 401)
  assert.equal(apiErrorSchema.parse(denied.json()).code, 'SESSION_EXPIRED')
  assert.equal(approvalDecideHeadersSchema.safeParse({ 'x-request-id': 'r', 'idempotency-key': 'k' }).success, true)
  assert.equal(auditListHttp.path, '/api/v1/audit')
})

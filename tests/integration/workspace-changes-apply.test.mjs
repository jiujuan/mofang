// V211-T05 integration coverage: sealed changeset preview/conflict decisions, ordered confirmed write-back,
// dependent invalidation, continuation guard and interrupted-write recovery evidence.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout } from 'node:timers'
import { test } from 'node:test'
import { createNodeDirectoryHost, createNodeWorkspaceChangeFiles } from '@mofang/storage/files'
import { createHostFixture } from '../support/host-fixture.mjs'

const route = 'agnes-cn/agnes-2.5-flash'
const metadata = key => ({ idempotency_key: key, request_id: randomUUID() })
const catalogReady = {
  runtime: { status: 'ready', version: '1.10.0' },
  gateway: { status: 'ready', routes: [{ route, routing: 'exact' }] },
}

async function fixture(t, options = {}) {
  const base = await mkdtemp(join(tmpdir(), 'mofang-changes-host-'))
  t.after(() => rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {}))
  const defaultRoot = join(base, 'defaults')
  const env = await createHostFixture(t, {
    prefix: 'mofang-changes-db-', start: Date.UTC(2026, 11, 21), probe: catalogReady,
    workspaceWriteEnabled: true,
    directoryHost: createNodeDirectoryHost({ root: defaultRoot }), ...options,
  })
  return { env, base, defaultRoot }
}

async function createWorkspace(host) {
  const created = await host.call('workspaces.create', {
    name: '回写-' + randomUUID().slice(0, 8), directory: { mode: 'default' },
  }, metadata('create-' + randomUUID()))
  assert.equal(created.ok, true, JSON.stringify(created.error))
  return created.data.workspace_id
}

async function seed(defaultRoot, workspaceId) {
  const source = join(defaultRoot, workspaceId)
  await mkdir(source, { recursive: true })
  await writeFile(join(source, 'notes.md'), 'v1\n')
  await writeFile(join(source, 'keep.txt'), 'keep')
  return source
}

async function submit(host, workspaceId, goal, input = {}) {
  const summary = await host.catalog.getAgentRunSummary(host.session, { agent_id: 'pi' })
  const result = await host.call('tasks.submit', {
    workspace_id: workspaceId, agent_id: 'pi', expected_agent_version_id: summary.agent_version_id,
    model_binding_id: summary.model_candidates.find(entry => entry.selection.route === route).model_binding_id,
    goal, input_refs: [], ...input,
  }, metadata('submit-' + randomUUID()))
  assert.equal(result.ok, true, JSON.stringify(result.error))
  return result.data
}

async function continueTurn(host, task, extra = {}) {
  const result = await host.call('tasks.continue', {
    task_id: task.task_id, session_id: task.session_id, expected_turn_id: task.turn_id,
    message: '继续', input_refs: [], ...extra,
  }, metadata('continue-' + randomUUID()))
  assert.equal(result.ok, true, JSON.stringify(result.error))
  return result.data
}

function report(host, env, target, run) {
  host.execution.receive({
    kind: 'worker.report', version: 1, generation: target.generation, command_id: target.command_id,
    execution_id: target.execution_id, revision: target.revision, source_key: 'report-' + randomUUID(),
    occurred_at: new Date(env.now()).toISOString(), run,
  })
}

const normalRun = text => ({
  state: 'finished',
  evidence: { outcome: 'normal', evidence: 'settled_with_final_answer', actual_route: route, candidate_text: text },
})
const startsOf = env => env.outgoing.filter(item => item.command === 'start')

async function settle(host, env) {
  report(host, env, startsOf(env).at(-1), { state: 'running' })
  await host.advance()
  return startsOf(env).at(-1)
}

async function seal(host, env, target, edits) {
  report(host, env, target, { state: 'running' })
  for (const [path, body] of Object.entries(edits)) {
    await writeFile(join(target.plan.workspace.work_root, path), body)
  }
  report(host, env, target, normalRun('完成'))
  await host.advance()
  host.delivery.finishPending()
  await host.advance()
  const result = await host.call('executions.workspaceChanges', { execution_id: target.execution_id })
  assert.equal(result.ok, true, JSON.stringify(result.error))
  assert.ok(result.data.changeset, 'normal turn produced a changeset')
  return result.data.changeset
}

async function waitFor(read, done, attempts = 100) {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const value = read()
    if (done(value)) return value
    await new Promise(resolve => setTimeout(resolve, 0))
  }
  throw new Error('Expected state was not reached')
}

async function preview(host, changeset, conflicts) {
  const result = await host.call('executions.previewWorkspaceChanges', {
    changeset_id: changeset.changeset_id, expected_revision: changeset.revision,
    ...(conflicts ? { conflicts } : {}),
  })
  assert.equal(result.ok, true, JSON.stringify(result.error))
  return result.data
}

async function apply(host, changeset, previewData, conflicts, key = 'apply-' + randomUUID()) {
  return host.call('executions.resolveWorkspaceChanges', {
    changeset_id: changeset.changeset_id, expected_revision: changeset.revision,
    resolution: 'apply', preview_digest: previewData.preview_digest,
    ...(conflicts ? { conflicts } : {}),
  }, metadata(key))
}

test('confirmed preview is required and a two-turn same-file write-back stays in order', async t => {
  const { env, defaultRoot } = await fixture(t)
  const host = env.open()
  const workspaceId = await createWorkspace(host)
  const source = await seed(defaultRoot, workspaceId)
  const task = await submit(host, workspaceId, '两轮回写')
  await host.advance()
  const firstTarget = await settle(host, env)
  const first = await seal(host, env, firstTarget, { 'notes.md': 'v2\n' })
  assert.equal(first.status, 'pending')
  assert.deepEqual(first.summary, { added: 0, modified: 1, deleted: 0, total: 1 })

  const missingDigest = await host.call('executions.resolveWorkspaceChanges', {
    changeset_id: first.changeset_id, expected_revision: first.revision, resolution: 'apply',
  }, metadata('missing-digest'))
  assert.equal(missingDigest.ok, false)
  assert.equal(missingDigest.error.code, 'MALFORMED_REQUEST')

  // Continue on the current copy with the explicit pending pair; the second set depends on the first.
  const secondTask = await continueTurn(host, task, {
    pending_changeset_id: first.changeset_id, pending_changeset_revision: first.revision,
  })
  assert.equal(secondTask.execution_id !== task.execution_id, true)
  await host.advance()
  const secondTarget = await settle(host, env)
  const second = await seal(host, env, secondTarget, { 'notes.md': 'v3\n' })
  assert.equal(second.status, 'conflicted')
  assert.equal(second.execution_id, secondTask.execution_id)

  await assert.rejects(continueTurn(host, secondTask), /WORKSPACE_CONFLICT/)

  const secondPreview = await preview(host, second)
  const outOfOrder = await apply(host, second, secondPreview)
  assert.equal(outOfOrder.ok, false)
  assert.equal(outOfOrder.error.code, 'WORKSPACE_CONFLICT')

  const firstPreview = await preview(host, first)
  const firstApplyKey = 'apply-first-' + randomUUID()
  const accepted = await apply(host, first, firstPreview, undefined, firstApplyKey)
  assert.equal(accepted.ok, true, JSON.stringify(accepted.error))
  assert.ok(accepted.data.operation_id)
  await waitFor(() => env.sql(db => db.prepare('SELECT status FROM workspace_changesets WHERE id = ?')
    .get(first.changeset_id)?.status), status => status === 'applied')
  assert.equal(await readFile(join(source, 'notes.md'), 'utf8'), 'v2\n')

  const replay = await apply(host, first, firstPreview, undefined, firstApplyKey)
  assert.equal(replay.ok, true, JSON.stringify(replay.error))

  const afterFirst = await host.call('executions.workspaceChanges', { execution_id: second.execution_id })
  assert.equal(afterFirst.data.changeset.can_apply, true)
  const replaySecondPreview = await preview(host, second)
  const secondAccepted = await apply(host, second, replaySecondPreview)
  assert.equal(secondAccepted.ok, true, JSON.stringify(secondAccepted.error))
  await waitFor(() => env.sql(db => db.prepare('SELECT status FROM workspace_changesets WHERE id = ?')
    .get(second.changeset_id)?.status), status => status === 'applied')
  assert.equal(await readFile(join(source, 'notes.md'), 'utf8'), 'v3\n')
  assert.equal(await readFile(join(source, 'keep.txt'), 'utf8'), 'keep')
})

test('external target changes require a refreshed preview and keep_both writes a second file', async t => {
  const { env, defaultRoot } = await fixture(t)
  const host = env.open()
  const workspaceId = await createWorkspace(host)
  const source = await seed(defaultRoot, workspaceId)
  const task = await submit(host, workspaceId, '冲突预览')
  await host.advance()
  const target = await settle(host, env)
  const changeset = await seal(host, env, target, { 'notes.md': 'agent\n' })
  assert.equal(changeset.status, 'pending')
  await writeFile(join(source, 'notes.md'), 'user\n')

  const stale = await preview(host, changeset)
  assert.equal(stale.conflicts.length, 1)
  assert.deepEqual(stale.conflicts[0], { path: 'notes.md', kind: 'modified' })

  const rejected = await apply(host, changeset, stale)
  assert.equal(rejected.ok, false)
  assert.equal(rejected.error.code, 'WORKSPACE_CONFLICT')

  const refreshed = await preview(host, changeset, [{ path: 'notes.md', choice: 'keep_both' }])
  assert.equal(refreshed.items[0].action, 'keep_both')
  assert.equal(refreshed.items[0].target_path, 'notes (2).md')
  const accepted = await apply(host, changeset, refreshed, [{ path: 'notes.md', choice: 'keep_both' }])
  assert.equal(accepted.ok, true, JSON.stringify(accepted.error))
  await waitFor(() => env.sql(db => db.prepare('SELECT status FROM workspace_changesets WHERE id = ?')
    .get(changeset.changeset_id)?.status), status => status === 'applied')
  assert.equal(await readFile(join(source, 'notes.md'), 'utf8'), 'user\n')
  assert.equal(await readFile(join(source, 'notes (2).md'), 'utf8'), 'agent\n')
  void task
})

test('discarding the earliest set supersedes dependents and rebuilds the copy', async t => {
  const { env, defaultRoot } = await fixture(t)
  const host = env.open()
  const workspaceId = await createWorkspace(host)
  await seed(defaultRoot, workspaceId)
  const task = await submit(host, workspaceId, '丢弃重建')
  await host.advance()
  const firstTarget = await settle(host, env)
  const first = await seal(host, env, firstTarget, { 'notes.md': 'v2\n' })
  const secondTask = await continueTurn(host, task, {
    pending_changeset_id: first.changeset_id, pending_changeset_revision: first.revision,
  })
  await host.advance()
  const secondTarget = await settle(host, env)
  const second = await seal(host, env, secondTarget, { 'notes.md': 'v3\n' })

  const discarded = await host.call('executions.resolveWorkspaceChanges', {
    changeset_id: first.changeset_id, expected_revision: first.revision, resolution: 'discard',
  }, metadata('discard-' + randomUUID()))
  assert.equal(discarded.ok, true, JSON.stringify(discarded.error))
  const dependent = env.sql(db => db.prepare('SELECT status, reason_code FROM workspace_changesets WHERE id = ?')
    .get(second.changeset_id))
  assert.equal(dependent.status, 'superseded')
  assert.equal(dependent.reason_code, 'predecessor_discarded')
  const pinned = env.sql(db => db.prepare('SELECT status FROM task_workspaces WHERE task_id = ?').get(task.task_id))
  assert.equal(pinned.status, 'cleaned')

  const continued = await continueTurn(host, secondTask)
  assert.equal(continued.ok !== false, true)
  await host.advance()
  const rebuilt = startsOf(env).at(-1)
  assert.equal(rebuilt.plan.workspace.work_root, secondTarget.plan.workspace.work_root)
  assert.equal(await readFile(join(rebuilt.plan.workspace.work_root, 'notes.md'), 'utf8'), 'v1\n')
})

test('an interrupted write records step evidence and only closes recovery after the writer is released', async t => {
  const { env, defaultRoot } = await fixture(t)
  let failNextWrite = true
  const files = createNodeWorkspaceChangeFiles({
    root: join(env.dataRoot, 'workspaces'),
    beforeWrite: stepNo => { if (failNextWrite && stepNo === 1) throw new Error('injected write failure') },
  })
  const host = env.open({ workspaceChangeFiles: files })
  const workspaceId = await createWorkspace(host)
  const source = await seed(defaultRoot, workspaceId)
  await submit(host, workspaceId, '中断恢复')
  await host.advance()
  const target = await settle(host, env)
  const changeset = await seal(host, env, target, { 'notes.md': 'v2\n', 'new.txt': 'new' })
  const previewData = await preview(host, changeset)
  const accepted = await apply(host, changeset, previewData)
  assert.equal(accepted.ok, true, JSON.stringify(accepted.error))
  const operationId = accepted.data.operation_id

  await waitFor(() => env.sql(db => db.prepare('SELECT status FROM workspace_changesets WHERE id = ?')
    .get(changeset.changeset_id)?.status), status => status === 'recovery_required')
  const interrupted = await host.call('executions.workspaceChanges', { execution_id: target.execution_id })
  assert.equal(interrupted.data.changeset.status, 'recovery_required')
  assert.equal(interrupted.data.changeset.operation_id, operationId)
  assert.equal(await readFile(join(source, 'notes.md'), 'utf8'), 'v1\n')

  // While recovery is pending, new previews are refused and the recovery event stays addressable.
  const recoveryRevision = env.sql(db => db.prepare('SELECT revision FROM workspace_changesets WHERE id = ?')
    .get(changeset.changeset_id).revision)
  const blockedPreview = await host.call('executions.previewWorkspaceChanges', {
    changeset_id: changeset.changeset_id, expected_revision: recoveryRevision,
  })
  assert.equal(blockedPreview.ok, false)
  assert.equal(blockedPreview.error.code, 'WORKSPACE_RECOVERY_REQUIRED')
  const recoveryEvents = env.sql(db => db.prepare(`SELECT payload_json FROM events
    WHERE event_type = 'execution.changes_recovery_required'`).all())
  assert.equal(recoveryEvents.length, 1)
  assert.deepEqual(JSON.parse(recoveryEvents[0].payload_json), {
    changeset_id: changeset.changeset_id, operation_id: operationId, revision: recoveryRevision,
  })

  const tooEarly = await host.call('executions.closeWorkspaceChangesRecovery', {
    changeset_id: changeset.changeset_id, operation_id: operationId, expected_revision: changeset.revision + 1,
  }, metadata('close-early-' + randomUUID()))
  failNextWrite = false
  assert.equal(tooEarly.ok, false)

  host.platform.releaseWriter(operationId)
  const current = env.sql(db => db.prepare('SELECT revision FROM workspace_changesets WHERE id = ?')
    .get(changeset.changeset_id))
  const closed = await host.call('executions.closeWorkspaceChangesRecovery', {
    changeset_id: changeset.changeset_id, operation_id: operationId, expected_revision: current.revision,
  }, metadata('close-' + randomUUID()))
  assert.equal(closed.ok, true, JSON.stringify(closed.error))
  assert.equal(closed.data.status, 'failed')
  const steps = env.sql(db => db.prepare('SELECT step_no, status, error_code FROM workspace_apply_steps WHERE operation_id = ? ORDER BY step_no')
    .all(operationId))
  assert.equal(steps.length, 2)
  assert.equal(steps[0].status, 'unknown')
  assert.equal(steps[0].error_code, 'unverified')
  const operation = env.sql(db => db.prepare('SELECT status, error_code FROM workspace_apply_operations WHERE id = ?').get(operationId))
  assert.equal(operation.status, 'closed')
  assert.equal(operation.error_code, 'recovery_unverified')
  const hold = env.sql(db => db.prepare('SELECT released_at FROM slot_holds WHERE lease_id = (SELECT lease_id FROM workspace_apply_operations WHERE id = ?)')
    .get(operationId))
  assert.ok(hold.released_at !== null)
})

test('deletions confirm explicitly and external deletion conflicts need skip or overwrite choices', async t => {
  const { env, defaultRoot } = await fixture(t)
  const host = env.open()
  const workspaceId = await createWorkspace(host)
  const source = join(defaultRoot, workspaceId)
  await mkdir(source, { recursive: true })
  await writeFile(join(source, 'notes.md'), 'v1\n')
  await writeFile(join(source, 'drop.txt'), 'drop')
  await writeFile(join(source, 'old.txt'), 'old')
  await submit(host, workspaceId, '删除确认')
  await host.advance()
  const target = await settle(host, env)
  report(host, env, target, { state: 'running' })
  await writeFile(join(target.plan.workspace.work_root, 'notes.md'), 'v2\n')
  await rm(join(target.plan.workspace.work_root, 'drop.txt'))
  await rm(join(target.plan.workspace.work_root, 'old.txt'))
  report(host, env, target, normalRun('完成'))
  await host.advance()
  host.delivery.finishPending()
  await host.advance()
  const changesetResult = await host.call('executions.workspaceChanges', { execution_id: target.execution_id })
  assert.equal(changesetResult.ok, true, JSON.stringify(changesetResult.error))
  const changeset = changesetResult.data.changeset
  assert.deepEqual(changeset.summary, { added: 0, modified: 1, deleted: 2, total: 3 })

  // User deletes the file the agent edited and edits the file the agent deleted.
  await rm(join(source, 'notes.md'))
  await writeFile(join(source, 'drop.txt'), 'user-edit')
  const stale = await preview(host, changeset)
  const kinds = Object.fromEntries(stale.conflicts.map(item => [item.path, item.kind]))
  assert.deepEqual(kinds, { 'drop.txt': 'modified', 'notes.md': 'deleted' })
  const rejected = await apply(host, changeset, stale)
  assert.equal(rejected.ok, false)
  assert.equal(rejected.error.code, 'WORKSPACE_CONFLICT')

  const choices = [
    { path: 'drop.txt', choice: 'overwrite' },
    { path: 'notes.md', choice: 'skip' },
  ]
  const refreshed = await preview(host, changeset, choices)
  const actions = Object.fromEntries(refreshed.items.map(item => [item.path, item.action]))
  assert.deepEqual(actions, { 'drop.txt': 'delete', 'notes.md': 'skip', 'old.txt': 'delete' })
  const accepted = await apply(host, changeset, refreshed, choices)
  assert.equal(accepted.ok, true, JSON.stringify(accepted.error))
  await waitFor(() => env.sql(db => db.prepare('SELECT status FROM workspace_changesets WHERE id = ?')
    .get(changeset.changeset_id)?.status), status => status === 'applied')

  await assert.rejects(readFile(join(source, 'notes.md')), /ENOENT/)
  await assert.rejects(readFile(join(source, 'drop.txt')), /ENOENT/)
  await assert.rejects(readFile(join(source, 'old.txt')), /ENOENT/)
  const steps = env.sql(db => db.prepare(`SELECT path, status FROM workspace_apply_steps
    WHERE operation_id = ? ORDER BY step_no`).all(accepted.data.operation_id))
  assert.deepEqual(Object.fromEntries(steps.map(step => [step.path, step.status])),
    { 'drop.txt': 'applied', 'notes.md': 'skipped', 'old.txt': 'applied' })
})

test('revoking directory trust after confirmation blocks write-back without side effects', async t => {
  const { env, defaultRoot } = await fixture(t)
  const host = env.open()
  const workspaceId = await createWorkspace(host)
  const source = await seed(defaultRoot, workspaceId)
  await submit(host, workspaceId, '旧授权')
  await host.advance()
  const target = await settle(host, env)
  const changeset = await seal(host, env, target, { 'notes.md': 'v2\n' })
  const previewData = await preview(host, changeset)

  const pointer = env.sql(db => db.prepare('SELECT revision FROM workspace_directories WHERE workspace_id = ?').get(workspaceId))
  const revoked = await host.call('workspaces.trustDirectory', {
    workspace_id: workspaceId, expected_revision: pointer.revision, decision: 'revoked',
  }, metadata('revoke-before-apply-' + randomUUID()))
  assert.equal(revoked.ok, true, JSON.stringify(revoked.error))

  const blocked = await apply(host, changeset, previewData)
  assert.equal(blocked.ok, false)
  assert.equal(blocked.error.code, 'DIRECTORY_UNTRUSTED')
  assert.equal(await readFile(join(source, 'notes.md'), 'utf8'), 'v1\n')
  assert.equal(env.sql(db => db.prepare('SELECT status FROM workspace_changesets WHERE id = ?')
    .get(changeset.changeset_id)).status, 'pending')
  assert.equal(env.sql(db => db.prepare('SELECT count(*) AS n FROM workspace_apply_operations').get().n), 0)
})

test('an approved fs.write runs in the task copy and seals an applicable changeset', async t => {
  const { env, defaultRoot } = await fixture(t)
  const host = env.open()
  const workspaceId = await createWorkspace(host)
  const source = await seed(defaultRoot, workspaceId)
  const task = await submit(host, workspaceId, '把回答写入 Markdown')
  await host.advance()
  const target = await settle(host, env)

  const args = { path: 'out/agent.md', content: '# Agent 应用\n' }
  const requestId = randomUUID()
  const beforeRequest = env.outgoing.length
  host.execution.receive({
    kind: 'worker.tool_request', version: 1, generation: target.generation, command_id: target.command_id,
    execution_id: target.execution_id, revision: target.revision, request_id: requestId,
    tool_name: 'fs.write', arguments: args, arguments_hash: env.hash(JSON.stringify(args)),
    argument_summary: 'fs.write path=out/agent.md content_bytes=15',
    allowed_roots: ['.'], symlinks: [], occurred_at: new Date(env.now()).toISOString(),
  })
  const pendingDecision = env.outgoing.slice(beforeRequest).filter(item => item.command === 'tool_decision').at(-1)
  assert.equal(pendingDecision.decision, 'pending_approval')
  assert.equal(pendingDecision.reason_code, 'approval_required')

  const listed = await host.call('approvals.list', {})
  assert.equal(listed.ok, true, JSON.stringify(listed.error))
  const approval = listed.data.items.find(item => item.tool_name === 'fs.write')
  assert.equal(approval.status, 'Pending')
  assert.equal(approval.argument_summary.includes('Agent 应用'), false)

  const beforeApprove = env.outgoing.length
  const approved = await host.call('approvals.decide', {
    approval_id: approval.approval_id, decision: 'approve', expected_revision: approval.revision,
    arguments_hash: approval.arguments_hash,
  }, metadata('approve-fs-write-' + randomUUID()))
  assert.equal(approved.ok, true, JSON.stringify(approved.error))
  assert.equal(approved.data.status, 'Approved')
  const allowedDecision = env.outgoing.slice(beforeApprove).filter(item => item.command === 'tool_decision').at(-1)
  assert.equal(allowedDecision.decision, 'allow')
  assert.equal(allowedDecision.reason_code, 'approval_granted')
  assert.equal(allowedDecision.request_id, requestId)

  const toolEvent = (status, extra = {}) => host.execution.receive({
    kind: 'worker.tool_event', version: 1, generation: target.generation, command_id: target.command_id,
    execution_id: target.execution_id, revision: target.revision, request_id: requestId,
    status, occurred_at: new Date(env.now()).toISOString(), ...extra,
  })
  toolEvent('started')
  const workRoot = target.plan.workspace.work_root
  await mkdir(join(workRoot, 'out'), { recursive: true })
  await writeFile(join(workRoot, 'out', 'agent.md'), args.content)
  toolEvent('finished', { duration_ms: 12, detail: 'tool_execution_completed' })

  report(host, env, target, normalRun('已写入'))
  await host.advance()
  host.delivery.finishPending()
  await host.advance()

  const events = host.tasks.listSessionEvents(host.session, { session_id: task.session_id, limit: 100 })
    .frames.filter(frame => frame.kind === 'event').map(frame => frame.event)
    .filter(event => event.event_type.startsWith('tool.'))
  assert.deepEqual(events.map(event => event.event_type), [
    'tool.requested', 'tool.decided', 'tool.decided', 'tool.started', 'tool.finished',
  ])
  assert.deepEqual(events.filter(event => event.event_type === 'tool.decided')
    .map(event => [event.payload.decision, event.payload.reason_code]), [
    ['require_approval', 'approval_required'],
    ['allow', 'approval_granted'],
  ])
  assert.equal(events.at(-1).payload.result_summary, 'tool_execution_completed')

  const changesetResult = await host.call('executions.workspaceChanges', { execution_id: target.execution_id })
  assert.equal(changesetResult.ok, true, JSON.stringify(changesetResult.error))
  const changeset = changesetResult.data.changeset
  assert.equal(changeset.status, 'pending')
  assert.deepEqual(changeset.summary, { added: 1, modified: 0, deleted: 0, total: 1 })

  const previewData = await preview(host, changeset)
  assert.deepEqual(previewData.items, [{ path: 'out/agent.md', action: 'create' }])
  const accepted = await apply(host, changeset, previewData)
  assert.equal(accepted.ok, true, JSON.stringify(accepted.error))
  await waitFor(() => env.sql(db => db.prepare('SELECT status FROM workspace_changesets WHERE id = ?')
    .get(changeset.changeset_id)?.status), status => status === 'applied')
  assert.equal(await readFile(join(source, 'out', 'agent.md'), 'utf8'), args.content)
  assert.equal(await readFile(join(source, 'notes.md'), 'utf8'), 'v1\n')
})

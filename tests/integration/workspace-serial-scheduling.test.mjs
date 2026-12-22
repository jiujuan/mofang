// V211-T07 integration coverage: physical-directory execution admission across workspaces and
// policies, directory_busy queue projection, cancellation, lost-connection retention and the
// unchanged serial write-back confirmation/conflict flow.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout } from 'node:timers'
import { test } from 'node:test'
import { acquireSlots, directoryScopeId, releaseSlots } from '@mofang/platform-core'
import { createNodeDirectoryHost } from '@mofang/storage/files'
import { createHostFixture } from '../support/host-fixture.mjs'

const route = 'agnes-cn/agnes-2.5-flash'
const metadata = key => ({ idempotency_key: key, request_id: randomUUID() })
const command = key => ({ request_id: randomUUID(), idempotency_key: key })
const catalogReady = {
  runtime: { status: 'ready', version: '1.10.0' },
  gateway: { status: 'ready', routes: [{ route, routing: 'exact' }] },
}

async function fixture(t) {
  const base = await mkdtemp(join(tmpdir(), 'mofang-serial-host-'))
  t.after(() => rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {}))
  const defaultRoot = join(base, 'defaults')
  const env = await createHostFixture(t, {
    prefix: 'mofang-serial-db-',
    start: Date.UTC(2026, 11, 22),
    probe: catalogReady,
    workspaceWriteEnabled: true,
    directoryHost: createNodeDirectoryHost({ root: defaultRoot }),
  })
  return { env, base, defaultRoot }
}

async function submit(host, workspaceId, goal) {
  const summary = await host.catalog.getAgentRunSummary(host.session, { agent_id: 'pi' })
  const result = await host.call('tasks.submit', {
    workspace_id: workspaceId, agent_id: 'pi', expected_agent_version_id: summary.agent_version_id,
    model_binding_id: summary.model_candidates.find(entry => entry.selection.route === route).model_binding_id,
    goal, input_refs: [],
  }, metadata('submit-' + randomUUID()))
  assert.equal(result.ok, true, JSON.stringify(result.error))
  return result.data
}

async function taskView(host, task) {
  const result = await host.call('tasks.get', { task_id: task.task_id })
  assert.equal(result.ok, true, JSON.stringify(result.error))
  return result.data
}

async function trustDirectory(host, workspaceId, expectedRevision) {
  const status = await host.call('workspaces.directoryStatus', { workspace_id: workspaceId })
  assert.equal(status.ok, true, JSON.stringify(status.error))
  const directory = status.data.directory
  assert.ok(directory)
  const trusted = await host.call('workspaces.trustDirectory', {
    workspace_id: workspaceId, directory_id: directory.directory_id,
    expected_revision: expectedRevision, decision: 'trusted',
  }, command('trust-' + randomUUID()))
  assert.equal(trusted.ok, true, JSON.stringify(trusted.error))
  return trusted.data
}

async function setPolicy(host, workspaceId, policy) {
  const status = await host.call('workspaces.directoryStatus', { workspace_id: workspaceId })
  assert.equal(status.ok, true, JSON.stringify(status.error))
  assert.ok(status.data.directory)
  const updated = await host.call('workspaces.setIsolationPolicy', {
    workspace_id: workspaceId, expected_revision: status.data.directory.revision, isolation_policy: policy,
  }, command('policy-' + randomUUID()))
  assert.equal(updated.ok, true, JSON.stringify(updated.error))
  return updated.data
}

async function createWorkspaceBoundTo(host, target, name) {
  const grant = await host.call('directories.issueGrant', { path: target, purpose: 'create' })
  assert.equal(grant.ok, true, JSON.stringify(grant.error))
  const created = await host.call('workspaces.create', {
    name, directory: { grant_id: grant.data.grant_id },
  }, command('create-' + randomUUID()))
  assert.equal(created.ok, true, JSON.stringify(created.error))
  await trustDirectory(host, created.data.workspace_id, 1)
  return created.data.workspace_id
}

async function bindWorkspaceTo(host, target, name) {
  const created = await host.call('workspaces.create', { name }, command('create-' + randomUUID()))
  assert.equal(created.ok, true, JSON.stringify(created.error))
  const workspaceId = created.data.workspace_id
  const grant = await host.call('directories.issueGrant', {
    path: target, purpose: 'bind', workspace_id: workspaceId,
  })
  assert.equal(grant.ok, true, JSON.stringify(grant.error))
  const bound = await host.call('workspaces.bindDirectory', {
    workspace_id: workspaceId, expected_revision: 0, grant_id: grant.data.grant_id,
  }, command('bind-' + randomUUID()))
  assert.equal(bound.ok, true, JSON.stringify(bound.error))
  await trustDirectory(host, workspaceId, 1)
  return workspaceId
}

function startsOf(env) {
  return env.outgoing.filter(item => item.command === 'start')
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

async function finish(host, env, task, text = '完成') {
  const start = startsOf(env).find(item => item.execution_id === task.execution_id)
  assert.ok(start, 'task start command recorded')
  report(host, env, start, { state: 'running' })
  report(host, env, start, normalRun(text))
  await host.advance()
  host.delivery.finishPending()
  await host.advance()
}

function directorySlots(env) {
  return env.sql(db => db.prepare(
    "SELECT slot_no FROM slot_holds WHERE scope_kind = 'directory' AND released_at IS NULL ORDER BY slot_no")
    .all().map(row => row.slot_no))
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

async function apply(host, changeset, previewData, conflicts) {
  return host.call('executions.resolveWorkspaceChanges', {
    changeset_id: changeset.changeset_id, expected_revision: changeset.revision,
    resolution: 'apply', preview_digest: previewData.preview_digest,
    ...(conflicts ? { conflicts } : {}),
  }, metadata('apply-' + randomUUID()))
}

test('mixed policies on one physical directory share parallel slots and queue serial rounds', async t => {
  const { env, base } = await fixture(t)
  const host = env.open()
  const shared = join(base, 'shared-project')
  await mkdir(shared)
  await writeFile(join(shared, 'notes.md'), 'v1\n')
  const serialWorkspace = await createWorkspaceBoundTo(host, shared, '串行空间')
  const parallelWorkspace = await bindWorkspaceTo(host, shared, '并行空间')
  await setPolicy(host, serialWorkspace, 'serial')

  const parallelOne = await submit(host, parallelWorkspace, '并行一')
  const parallelTwo = await submit(host, parallelWorkspace, '并行二')
  await host.advance()
  assert.equal(startsOf(env).length, 2)
  assert.deepEqual(directorySlots(env), [2, 3])

  const serialOne = await submit(host, serialWorkspace, '串行一')
  const serialTwo = await submit(host, serialWorkspace, '串行二')
  await host.advance()
  assert.equal(startsOf(env).length, 2)
  assert.equal((await taskView(host, serialOne)).execution_state, 'Queued')
  assert.deepEqual((await taskView(host, serialOne)).queue_wait, { reason: 'directory_busy', scope: 'directory' })
  assert.ok((await taskView(host, serialOne)).allowed_actions.includes('cancel'))
  const listed = await host.call('tasks.list', { workspace_id: serialWorkspace })
  assert.equal(listed.ok, true, JSON.stringify(listed.error))
  const listedRow = listed.data.items.find(item => item.task_id === serialOne.task_id)
  assert.deepEqual(listedRow.queue_wait, { reason: 'directory_busy', scope: 'directory' })

  // A queued round can be cancelled without touching the holders or leaking its own slots.
  const cancelled = await host.call('tasks.cancel', {
    task_id: serialTwo.task_id, execution_id: serialTwo.execution_id, expected_revision: serialTwo.revision,
  }, command('cancel-' + randomUUID()))
  assert.equal(cancelled.ok, true, JSON.stringify(cancelled.error))
  assert.equal(cancelled.data.execution_state, 'Cancelled')
  await host.advance()
  assert.equal(startsOf(env).filter(item => item.execution_id === serialTwo.execution_id).length, 0)

  // One remaining parallel holder still blocks the exclusive serial round.
  await finish(host, env, parallelOne)
  await host.advance()
  assert.equal((await taskView(host, serialOne)).execution_state, 'Queued')
  assert.deepEqual((await taskView(host, serialOne)).queue_wait, { reason: 'directory_busy', scope: 'directory' })

  await finish(host, env, parallelTwo)
  await host.advance()
  assert.equal(startsOf(env).filter(item => item.execution_id === serialOne.execution_id).length, 1)
  assert.deepEqual(directorySlots(env), [1])

  // While the serial round holds slot 1, a parallel round waits with the same queue reason.
  const serialStart = startsOf(env).find(item => item.execution_id === serialOne.execution_id)
  report(host, env, serialStart, { state: 'running' })
  const parallelThree = await submit(host, parallelWorkspace, '并行三')
  await host.advance()
  assert.equal((await taskView(host, parallelThree)).execution_state, 'Queued')
  assert.deepEqual((await taskView(host, parallelThree)).queue_wait, { reason: 'directory_busy', scope: 'directory' })
  assert.equal(startsOf(env).filter(item => item.execution_id === parallelThree.execution_id).length, 0)

  await finish(host, env, serialOne)
  await host.advance()
  assert.equal(startsOf(env).filter(item => item.execution_id === parallelThree.execution_id).length, 1)
  assert.deepEqual(directorySlots(env), [2])
  await finish(host, env, parallelThree)
  await host.advance()
  assert.deepEqual(directorySlots(env), [])
})

test('failed directory slot acquisition releases the whole attempt without leaking leases', async t => {
  const { env } = await fixture(t)
  const host = env.open()
  const first = await submit(host, host.workspace, '租约一')
  const second = await submit(host, host.workspace, '租约二')
  const scopeId = directoryScopeId('local', 'lease-unit-dir')
  const limits = { system: 10, workspace: 10, engine: 10 }
  const acquire = (executionId, exclusive, id) => host.storage.transaction(tx => acquireSlots(tx, {
    id, executionId, workerId: 'worker', workspaceId: host.workspace, engine: 'pi',
    now: env.now(), expiresAt: env.now() + 60_000, limits, directory: { scopeId, exclusive },
  }))
  const leaks = id => env.sql(db => ({
    leases: db.prepare('SELECT count(*) AS n FROM leases WHERE id = ?').get(id).n,
    holds: db.prepare('SELECT count(*) AS n FROM slot_holds WHERE lease_id = ?').get(id).n,
  }))

  const shared = acquire(first.execution_id, false, 'L-1')
  assert.ok(shared)
  assert.deepEqual(host.storage.transaction(tx => tx.leases.directorySlots(scopeId)), [2])
  assert.equal(acquire(second.execution_id, true, 'L-2'), undefined)
  assert.deepEqual(leaks('L-2'), { leases: 0, holds: 0 })

  const secondShared = acquire(second.execution_id, false, 'L-3')
  assert.ok(secondShared)
  assert.deepEqual(host.storage.transaction(tx => tx.leases.directorySlots(scopeId)), [2, 3])
  assert.equal(host.storage.transaction(tx => releaseSlots(tx, first.execution_id, env.now())), true)
  assert.equal(acquire(first.execution_id, true, 'L-4'), undefined)
  assert.deepEqual(leaks('L-4'), { leases: 0, holds: 0 })
  assert.equal(host.storage.transaction(tx => releaseSlots(tx, second.execution_id, env.now())), true)

  const exclusive = acquire(first.execution_id, true, 'L-5')
  assert.ok(exclusive)
  assert.deepEqual(host.storage.transaction(tx => tx.leases.directorySlots(scopeId)), [1])
  assert.equal(acquire(second.execution_id, false, 'L-6'), undefined)
  assert.deepEqual(leaks('L-6'), { leases: 0, holds: 0 })
  assert.equal(host.storage.transaction(tx => releaseSlots(tx, first.execution_id, env.now())), true)
  assert.deepEqual(host.storage.transaction(tx => tx.leases.directorySlots(scopeId)), [])
})

test('a lost connection keeps the directory slot until terminal evidence releases queued rounds', async t => {
  const { env, base } = await fixture(t)
  const host = env.open()
  const shared = join(base, 'shared-lost')
  await mkdir(shared)
  const workspaceId = await createWorkspaceBoundTo(host, shared, '串行失联')
  await setPolicy(host, workspaceId, 'serial')
  const first = await submit(host, workspaceId, '失联一轮')
  await host.advance()
  const firstStart = startsOf(env).find(item => item.execution_id === first.execution_id)
  assert.ok(firstStart)
  report(host, env, firstStart, { state: 'running' })
  assert.deepEqual(directorySlots(env), [1])

  const second = await submit(host, workspaceId, '等待下一轮')
  await host.advance()
  assert.equal((await taskView(host, second)).execution_state, 'Queued')
  host.execution.disconnect()
  assert.equal((await taskView(host, first)).execution_state, 'Unknown')
  await host.advance()
  assert.equal((await taskView(host, second)).execution_state, 'Queued')
  assert.deepEqual((await taskView(host, second)).queue_wait, { reason: 'directory_busy', scope: 'directory' })
  assert.deepEqual(directorySlots(env), [1])

  report(host, env, firstStart, {
    state: 'finished', evidence: { outcome: 'failed', evidence: 'owned_process_exited', exit_code: 1, signal: null },
  })
  assert.equal((await taskView(host, first)).execution_state, 'Failed')
  await host.advance()
  assert.equal(startsOf(env).filter(item => item.execution_id === second.execution_id).length, 1)
})

test('graceful shutdown keeps directory holds until the running round settles', async t => {
  const { env, base } = await fixture(t)
  const host = env.open()
  const shared = join(base, 'shared-shutdown')
  await mkdir(shared)
  const workspaceId = await createWorkspaceBoundTo(host, shared, '串行关闭')
  await setPolicy(host, workspaceId, 'serial')
  const task = await submit(host, workspaceId, '关闭一轮')
  await host.advance()
  const start = startsOf(env).find(item => item.execution_id === task.execution_id)
  assert.ok(start)
  report(host, env, start, { state: 'running' })
  host.execution.beginShutdown()
  await host.advance()
  assert.deepEqual(directorySlots(env), [1])
  assert.equal(host.storage.transaction(tx => tx.leases.current(task.execution_id)) !== undefined, true)
})

test('serial workspaces still confirm write-back and report external target conflicts', async t => {
  const { env, defaultRoot } = await fixture(t)
  const host = env.open()
  const created = await host.call('workspaces.create', {
    name: '串行回写', directory: { mode: 'default' },
  }, command('create-' + randomUUID()))
  assert.equal(created.ok, true, JSON.stringify(created.error))
  const workspaceId = created.data.workspace_id
  const source = join(defaultRoot, workspaceId)
  await writeFile(join(source, 'notes.md'), 'v1\n')
  await setPolicy(host, workspaceId, 'serial')

  const task = await submit(host, workspaceId, '串行回写')
  await host.advance()
  const start = startsOf(env).find(item => item.execution_id === task.execution_id)
  assert.ok(start)
  report(host, env, start, { state: 'running' })
  await writeFile(join(start.plan.workspace.work_root, 'notes.md'), 'agent\n')
  report(host, env, start, normalRun('完成'))
  await host.advance()
  host.delivery.finishPending()
  await host.advance()
  const result = await host.call('executions.workspaceChanges', { execution_id: task.execution_id })
  assert.equal(result.ok, true, JSON.stringify(result.error))
  const changeset = result.data.changeset
  assert.equal(changeset.status, 'pending')
  assert.equal(await readFile(join(source, 'notes.md'), 'utf8'), 'v1\n')

  const clean = await preview(host, changeset)
  assert.equal(clean.conflicts.length, 0)
  await writeFile(join(source, 'notes.md'), 'user\n')
  const stale = await preview(host, changeset)
  assert.equal(stale.conflicts.length, 1)
  assert.deepEqual(stale.conflicts[0], { path: 'notes.md', kind: 'modified' })
  const rejected = await apply(host, changeset, stale)
  assert.equal(rejected.ok, false)
  assert.equal(rejected.error.code, 'WORKSPACE_CONFLICT')

  const refreshed = await preview(host, changeset, [{ path: 'notes.md', choice: 'keep_both' }])
  assert.equal(refreshed.items[0].action, 'keep_both')
  const accepted = await apply(host, changeset, refreshed, [{ path: 'notes.md', choice: 'keep_both' }])
  assert.equal(accepted.ok, true, JSON.stringify(accepted.error))
  await waitFor(() => env.sql(db => db.prepare('SELECT status FROM workspace_changesets WHERE id = ?')
    .get(changeset.changeset_id)?.status), status => status === 'applied')
  assert.equal(await readFile(join(source, 'notes.md'), 'utf8'), 'user\n')
  assert.equal(await readFile(join(source, 'notes (2).md'), 'utf8'), 'agent\n')
  assert.deepEqual(directorySlots(env), [])
})

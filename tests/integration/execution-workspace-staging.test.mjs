// V211-T04 integration coverage: staged task copies and per-turn directories through the composed
// host, including trusted start plans, sealing, failure restore, unknown state blocking, policy
// rejection, binding rechecks and retention cleanup.
import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createNodeDirectoryHost, createNodeWorkspaceStagingProvider } from '@mofang/storage/files'
import { createHostFixture } from '../support/host-fixture.mjs'

const route = 'agnes-cn/agnes-2.5-flash'
const metadata = key => ({ idempotency_key: key, request_id: randomUUID() })
const command = key => ({ request_id: randomUUID(), idempotency_key: key })
const catalogReady = {
  runtime: { status: 'ready', version: '1.10.0' },
  gateway: { status: 'ready', routes: [{ route, routing: 'exact' }] },
}

async function stagingFixture(t, options = {}) {
  const base = await mkdtemp(join(tmpdir(), 'mofang-staging-host-'))
  t.after(() => rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {}))
  const defaultRoot = join(base, 'defaults')
  const env = await createHostFixture(t, {
    prefix: 'mofang-staging-db-',
    start: Date.UTC(2026, 11, 21),
    probe: catalogReady,
    directoryHost: createNodeDirectoryHost({ root: defaultRoot }),
    ...options,
  })
  return { env, base, defaultRoot }
}

async function createWorkspace(host) {
  const created = await host.call('workspaces.create', {
    name: '隔离-' + randomUUID().slice(0, 8), directory: { mode: 'default' },
  }, command('create-' + randomUUID()))
  assert.equal(created.ok, true, JSON.stringify(created.error))
  return created.data.workspace_id
}

async function seedWorkspace(defaultRoot, workspaceId) {
  const source = join(defaultRoot, workspaceId)
  await writeFile(join(source, 'notes.md'), 'v1\n')
  await writeFile(join(source, 'data.txt'), 'source-data')
  return source
}

async function submit(host, workspaceId, goal, inputRefs = []) {
  const summary = await host.catalog.getAgentRunSummary(host.session, { agent_id: 'pi' })
  const result = await host.call('tasks.submit', {
    workspace_id: workspaceId, agent_id: 'pi', expected_agent_version_id: summary.agent_version_id,
    model_binding_id: summary.model_candidates.find(entry => entry.selection.route === route).model_binding_id,
    goal, input_refs: inputRefs,
  }, metadata('submit-' + randomUUID()))
  assert.equal(result.ok, true, JSON.stringify(result.error))
  return result.data
}

function report(host, env, target, run, sourceKey = 'report-' + randomUUID()) {
  host.execution.receive({
    kind: 'worker.report', version: 1, generation: target.generation, command_id: target.command_id,
    execution_id: target.execution_id, revision: target.revision, source_key: sourceKey,
    occurred_at: new Date(env.now()).toISOString(), run,
  })
}

const normalRun = text => ({
  state: 'finished',
  evidence: { outcome: 'normal', evidence: 'settled_with_final_answer', actual_route: route, candidate_text: text },
})
const failedRun = {
  state: 'finished', evidence: { outcome: 'failed', evidence: 'owned_process_exited', exit_code: 1, signal: null },
}

function startsOf(env) {
  return env.outgoing.filter(item => item.command === 'start')
}

test('staged dispatch seeds a private copy, isolates per-turn inputs and seals a normal turn', async t => {
  const { env, defaultRoot } = await stagingFixture(t)
  const host = env.open({ workspaceWriteEnabled: true })
  const workspaceId = await createWorkspace(host)
  const source = await seedWorkspace(defaultRoot, workspaceId)
  const attachment = Buffer.from('attachment-body')
  const uploaded = await host.call('inputs.upload', {
    workspace_id: workspaceId,
    files: [{ name: 'attach.txt', content_base64: attachment.toString('base64') }],
  }, metadata('upload-' + randomUUID()))
  assert.equal(uploaded.ok, true, JSON.stringify(uploaded.error))

  const task = await submit(host, workspaceId, '准备隔离副本', [uploaded.data.input_refs[0].input_id])
  await host.advance()
  const [start] = startsOf(env)
  assert.equal(start.command, 'start')
  const plan = start.plan.workspace
  assert.ok(plan, 'staged start plan carries the trusted workspace layout')
  assert.equal(plan.mode, 'staging')
  assert.equal(plan.access_mode, 'workspace_write')

  const pinned = env.sql(db => db.prepare(
    'SELECT status, mode, work_root FROM task_workspaces WHERE task_id = ?').get(task.task_id))
  assert.equal(pinned.status, 'ready')
  assert.equal(pinned.mode, 'staging')
  assert.equal(pinned.work_root, plan.work_root)
  const turn = env.sql(db => db.prepare(
    'SELECT baseline_ref, status, access_mode, work_root, execution_root, inputs_root, output_root, settled_at FROM turn_workspaces WHERE execution_id = ?')
    .get(task.execution_id))
  assert.equal(turn.status, 'prepared')
  assert.equal(turn.baseline_ref, 'bl-' + task.execution_id)
  assert.equal(turn.access_mode, 'workspace_write')
  assert.equal(turn.work_root, plan.work_root)
  assert.equal(turn.execution_root, plan.execution_root)
  assert.equal(turn.inputs_root, plan.inputs_root)
  assert.equal(turn.output_root, plan.output_root)
  assert.equal(turn.settled_at, null)

  // The copy holds seeded files only; the source directory stays unchanged by copy edits.
  assert.equal(await readFile(join(plan.work_root, 'notes.md'), 'utf8'), 'v1\n')
  assert.equal(await readFile(join(source, 'notes.md'), 'utf8'), 'v1\n')
  // Per-turn roots are separate, private and hold the read-only input materialized for this turn.
  assert.notEqual(plan.execution_root, plan.work_root)
  assert.notEqual(plan.inputs_root, plan.execution_root)
  assert.notEqual(plan.output_root, plan.inputs_root)
  for (const name of ['home', 'temp', 'config']) {
    assert.equal((await stat(join(plan.execution_root, name))).isDirectory(), true)
  }
  const materialized = join(plan.inputs_root, 'attach.txt')
  assert.deepEqual(await readFile(materialized), attachment)
  assert.deepEqual(await readdir(plan.output_root), [])
  // Public DTOs stay path-free.
  const view = await host.call('tasks.get', { task_id: task.task_id })
  assert.equal(JSON.stringify(view).includes(plan.work_root), false)
  assert.equal(JSON.stringify(view).includes('workspaces'), false)

  // A writer edits the copy; the normal finish seals immutable changes for the later write-back phase.
  report(host, env, start, { state: 'running' })
  await writeFile(join(plan.work_root, 'notes.md'), 'v2\n')
  await writeFile(join(plan.work_root, 'extra.txt'), 'extra')
  report(host, env, start, normalRun('已完成'))
  assert.equal(host.tasks.getTask(host.session, { task_id: task.task_id }).execution_state, 'Finalizing')
  await host.advance()
  const sealed = env.sql(db => db.prepare(
    'SELECT status, sealed_ref, sealed_digest, settled_at FROM turn_workspaces WHERE execution_id = ?').get(task.execution_id))
  assert.equal(sealed.status, 'sealed')
  assert.equal(sealed.sealed_digest.length, 64)
  assert.ok(sealed.settled_at !== null)
  const manifest = JSON.parse(await readFile(join(env.dataRoot, 'workspaces', sealed.sealed_ref), 'utf8'))
  assert.deepEqual(manifest.summary, { added: 1, modified: 1, deleted: 0, total: 2 })
})

test('failed and interrupted turns restore the pre-turn baseline and retries reuse the task copy', async t => {
  const { env, defaultRoot } = await stagingFixture(t)
  const host = env.open({ workspaceWriteEnabled: true })
  const workspaceId = await createWorkspace(host)
  await seedWorkspace(defaultRoot, workspaceId)
  const task = await submit(host, workspaceId, '失败恢复')
  await host.advance()
  const [firstStart] = startsOf(env)
  const firstPlan = firstStart.plan.workspace
  report(host, env, firstStart, { state: 'running' })

  // A failed turn restores the copy after writers exit and marks the turn settled.
  await writeFile(join(firstPlan.work_root, 'notes.md'), 'dirty\n')
  await writeFile(join(firstPlan.work_root, 'stray.txt'), 'stray')
  report(host, env, firstStart, failedRun)
  const failedView = host.tasks.getTask(host.session, { task_id: task.task_id })
  assert.equal(failedView.execution_state, 'Failed')
  await host.advance()
  const restored = env.sql(db => db.prepare(
    'SELECT status, settled_at, error_code FROM turn_workspaces WHERE execution_id = ?').get(task.execution_id))
  assert.equal(restored.status, 'restored')
  assert.ok(restored.settled_at !== null)
  assert.equal(restored.error_code, null)
  assert.equal(await readFile(join(firstPlan.work_root, 'notes.md'), 'utf8'), 'v1\n')
  await assert.rejects(readFile(join(firstPlan.work_root, 'stray.txt')), { code: 'ENOENT' })

  // Retry reuses the same task copy with a fresh baseline and distinct turn roots.
  const retry = await host.call('tasks.retry', {
    task_id: task.task_id, turn_id: task.turn_id, execution_id: task.execution_id,
    expected_revision: failedView.revision,
  }, metadata('retry-' + randomUUID()))
  assert.equal(retry.ok, true, JSON.stringify(retry.error))
  await host.advance()
  const secondStart = startsOf(env).at(-1)
  assert.equal(secondStart.execution_id, retry.data.execution_id)
  assert.equal(secondStart.plan.workspace.work_root, firstPlan.work_root)
  assert.notEqual(secondStart.plan.workspace.execution_root, firstPlan.execution_root)
  assert.notEqual(secondStart.plan.workspace.inputs_root, firstPlan.inputs_root)
  const secondTurn = env.sql(db => db.prepare(
    'SELECT baseline_ref, status FROM turn_workspaces WHERE execution_id = ?').get(retry.data.execution_id))
  assert.equal(secondTurn.baseline_ref, 'bl-' + retry.data.execution_id)
  assert.equal(secondTurn.status, 'prepared')
  assert.equal(await readFile(join(secondStart.plan.workspace.work_root, 'notes.md'), 'utf8'), 'v1\n')

  // An interrupted turn also restores the baseline once the stop is confirmed.
  report(host, env, secondStart, { state: 'running' })
  await writeFile(join(secondStart.plan.workspace.work_root, 'during.txt'), 'during')
  const active = host.tasks.getTask(host.session, { task_id: task.task_id })
  const stopping = await host.call('tasks.cancel', {
    task_id: task.task_id, execution_id: retry.data.execution_id, expected_revision: active.revision,
  }, metadata('cancel-' + randomUUID()))
  assert.equal(stopping.ok, true, JSON.stringify(stopping.error))
  await host.advance()
  const interrupt = env.outgoing.find(item => item.command === 'interrupt')
  assert.ok(interrupt)
  report(host, env, interrupt, {
    state: 'finished',
    evidence: { evidence: 'settled_aborted', outcome: 'interrupted', interrupt_command_id: interrupt.command_id },
  })
  assert.equal(host.tasks.getTask(host.session, { task_id: task.task_id }).execution_state, 'Interrupted')
  await host.advance()
  const interrupted = env.sql(db => db.prepare(
    'SELECT status FROM turn_workspaces WHERE execution_id = ?').get(retry.data.execution_id))
  assert.equal(interrupted.status, 'restored')
  await assert.rejects(readFile(join(secondStart.plan.workspace.work_root, 'during.txt')), { code: 'ENOENT' })
  assert.equal(await readFile(join(secondStart.plan.workspace.work_root, 'notes.md'), 'utf8'), 'v1\n')
})

test('unknown workspace state keeps the copy and blocks continue, retry and retention cleanup', async t => {
  const { env, defaultRoot } = await stagingFixture(t)
  let hostRef
  let failRestore = false
  const real = createNodeWorkspaceStagingProvider({
    root: join(env.dataRoot, 'workspaces'),
    readInput: (...args) => hostRef.objects.read(...args),
  })
  const provider = {
    ...real,
    async restoreTurn(input) {
      if (failRestore) throw Object.assign(new Error('restore failed'), { code: 'WORKSPACE_PROVISION_FAILED' })
      return real.restoreTurn(input)
    },
  }
  const host = env.open({ workspaceProvider: provider, workspaceWriteEnabled: true })
  hostRef = host
  const workspaceId = await createWorkspace(host)
  await seedWorkspace(defaultRoot, workspaceId)
  const task = await submit(host, workspaceId, '状态不明')
  await host.advance()
  const [start] = startsOf(env)
  const plan = start.plan.workspace
  report(host, env, start, { state: 'running' })
  await writeFile(join(plan.work_root, 'notes.md'), 'unconfirmed\n')

  // A failed restore leaves the workspace unknown: the copy stays as-is and is never cleaned.
  failRestore = true
  report(host, env, start, failedRun)
  const failedView = host.tasks.getTask(host.session, { task_id: task.task_id })
  assert.equal(failedView.execution_state, 'Failed')
  await host.advance()
  const unknown = env.sql(db => db.prepare(
    'SELECT status, error_code, settled_at FROM turn_workspaces WHERE execution_id = ?').get(task.execution_id))
  assert.equal(unknown.status, 'unknown')
  assert.equal(unknown.error_code, 'WORKSPACE_PROVISION_FAILED')
  assert.equal(unknown.settled_at, null)
  assert.equal(await readFile(join(plan.work_root, 'notes.md'), 'utf8'), 'unconfirmed\n')

  const continued = await host.call('tasks.continue', {
    task_id: task.task_id, session_id: task.session_id, expected_turn_id: task.turn_id,
    message: '继续', input_refs: [],
  }, metadata('continue-' + randomUUID()))
  assert.equal(continued.ok, false)
  assert.equal(continued.error.code, 'TURN_AWAITING_CONFIRMATION')
  const retried = await host.call('tasks.retry', {
    task_id: task.task_id, turn_id: task.turn_id, execution_id: task.execution_id,
    expected_revision: failedView.revision,
  }, metadata('retry-' + randomUUID()))
  assert.equal(retried.ok, false)
  assert.equal(retried.error.code, 'TURN_AWAITING_CONFIRMATION')

  // Even after the retention window passes, an unknown turn workspace blocks task cleanup.
  env.elapse(8 * 24 * 60 * 60 * 1000)
  await host.advance()
  const kept = env.sql(db => db.prepare('SELECT status FROM task_workspaces WHERE task_id = ?').get(task.task_id))
  assert.notEqual(kept.status, 'cleaned')
  assert.equal(await readFile(join(plan.work_root, 'notes.md'), 'utf8'), 'unconfirmed\n')

  // A worker disconnect during a running turn also marks the turn workspace unknown and keeps the copy.
  const second = await submit(host, workspaceId, '断连不明')
  await host.advance()
  const secondStart = startsOf(env).at(-1)
  report(host, env, secondStart, { state: 'running' })
  await writeFile(join(secondStart.plan.workspace.work_root, 'during.txt'), 'during')
  host.execution.disconnect()
  assert.equal(host.tasks.getTask(host.session, { task_id: second.task_id }).execution_state, 'Unknown')
  const disconnected = env.sql(db => db.prepare(
    'SELECT status, error_code FROM turn_workspaces WHERE execution_id = ?').get(second.execution_id))
  assert.equal(disconnected.status, 'unknown')
  assert.equal(disconnected.error_code, 'connection_lost')
  assert.equal(await readFile(join(secondStart.plan.workspace.work_root, 'during.txt'), 'utf8'), 'during')
})

test('retention cleanup removes settled copies and a later retry rebuilds from the bound directory', async t => {
  const { env, defaultRoot } = await stagingFixture(t)
  const host = env.open({ workspaceRetentionMs: 1_000, workspaceWriteEnabled: true })
  const workspaceId = await createWorkspace(host)
  const source = await seedWorkspace(defaultRoot, workspaceId)
  const task = await submit(host, workspaceId, '保留期清理')
  await host.advance()
  const [start] = startsOf(env)
  const plan = start.plan.workspace
  report(host, env, start, failedRun)
  await host.advance()
  assert.equal(env.sql(db => db.prepare(
    'SELECT status FROM turn_workspaces WHERE execution_id = ?').get(task.execution_id)).status, 'restored')
  assert.equal(env.sql(db => db.prepare('SELECT status FROM task_workspaces WHERE task_id = ?').get(task.task_id)).status, 'ready')

  // Before the retention window the copy stays available.
  env.elapse(500)
  await host.advance()
  assert.equal(env.sql(db => db.prepare('SELECT status FROM task_workspaces WHERE task_id = ?').get(task.task_id)).status, 'ready')
  assert.equal((await stat(plan.work_root)).isDirectory(), true)

  // After the window the settled task copy is cleaned and recorded as cleaned.
  env.elapse(2_000)
  await host.advance()
  const cleaned = env.sql(db => db.prepare(
    'SELECT status, cleaned_at FROM task_workspaces WHERE task_id = ?').get(task.task_id))
  assert.equal(cleaned.status, 'cleaned')
  assert.ok(cleaned.cleaned_at !== null)
  await assert.rejects(stat(plan.work_root), { code: 'ENOENT' })

  // A retry after cleanup rebuilds the copy from the bound directory and dispatches normally.
  const failedView = host.tasks.getTask(host.session, { task_id: task.task_id })
  const retry = await host.call('tasks.retry', {
    task_id: task.task_id, turn_id: task.turn_id, execution_id: task.execution_id,
    expected_revision: failedView.revision,
  }, metadata('retry-' + randomUUID()))
  assert.equal(retry.ok, true, JSON.stringify(retry.error))
  await host.advance()
  const rebuilt = startsOf(env).at(-1)
  assert.equal(rebuilt.plan.workspace.work_root, plan.work_root)
  assert.equal(await readFile(join(rebuilt.plan.workspace.work_root, 'notes.md'), 'utf8'), 'v1\n')
  assert.equal(env.sql(db => db.prepare('SELECT status FROM task_workspaces WHERE task_id = ?').get(task.task_id)).status, 'ready')
  // The source directory remains untouched.
  assert.equal(await readFile(join(source, 'notes.md'), 'utf8'), 'v1\n')
})

test('write-capable tool policies are rejected at preparation until workspace writes are verified', async t => {
  const { env, defaultRoot } = await stagingFixture(t)
  const host = env.open({ presets: ['pi', 'tools'] })
  const workspaceId = await createWorkspace(host)
  await seedWorkspace(defaultRoot, workspaceId)

  // Bind fs.write (workspace_write rule) to the Pi release so the released policy requires edits.
  // Catalog versions and published bindings are immutable, so the test publishes a new release version.
  env.sql(db => db.transaction(() => {
    const bindings = db.prepare(
      'SELECT kind, catalog_version_id FROM agent_bindings WHERE agent_version_id = ?').all(host.piVersion)
    const profileId = bindings.find(row => row.kind === 'profile').catalog_version_id
    const modelId = bindings.find(row => row.kind === 'model').catalog_version_id
    const profile = db.prepare(
      'SELECT entry_id, version_no, created_by, created_at, spec_json FROM catalog_versions WHERE id = ?').get(profileId)
    const spec = JSON.parse(profile.spec_json)
    spec.allowed_tools = ['fs.write']
    const specJson = JSON.stringify(spec)
    const nextProfileId = randomUUID()
    db.prepare(`INSERT INTO catalog_versions (id, entry_id, kind, version_no, spec_json, digest, created_by, created_at)
      VALUES (?, ?, 'profile', ?, ?, ?, ?, ?)`)
      .run(nextProfileId, profile.entry_id, profile.version_no + 1, specJson, host.hash(specJson),
        profile.created_by, profile.created_at)
    const release = db.prepare('SELECT * FROM agent_versions WHERE id = ?').get(host.piVersion)
    const nextReleaseId = randomUUID()
    db.prepare(`INSERT INTO agent_versions
      (id, agent_id, version_no, name, spec_json, delivery_spec_json, digest, published_by, published_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(nextReleaseId, release.agent_id, release.version_no + 1, release.name, release.spec_json,
        release.delivery_spec_json, host.hash(nextReleaseId), release.published_by, release.published_at)
    const toolVersion = db.prepare(
      "SELECT id FROM catalog_versions WHERE entry_id = 'fs.write' AND kind = 'tool' ORDER BY version_no DESC LIMIT 1").get()
    db.prepare(`INSERT INTO agent_bindings (agent_version_id, kind, catalog_version_id) VALUES
      (?, 'profile', ?), (?, 'model', ?), (?, 'tool', ?)`)
      .run(nextReleaseId, nextProfileId, nextReleaseId, modelId, nextReleaseId, toolVersion.id)
    db.prepare('UPDATE agents SET current_version_id = ?, revision = revision + 1 WHERE id = ?')
      .run(nextReleaseId, release.agent_id)
  })())

  const rejected = await submit(host, workspaceId, '需要写入的任务')
  await host.advance()
  assert.equal(startsOf(env).length, 0)
  const failed = env.sql(db => db.prepare(
    'SELECT state, failure_phase, error_code FROM executions WHERE id = ?').get(rejected.execution_id))
  assert.deepEqual(failed, { state: 'Failed', failure_phase: 'preparation', error_code: 'WORKSPACE_EDIT_UNSUPPORTED' })
  assert.equal(env.sql(db => db.prepare('SELECT count(*) AS n FROM turn_workspaces').get().n), 0)
  assert.equal(env.sql(db => db.prepare('SELECT status FROM task_workspaces WHERE task_id = ?').get(rejected.task_id)).status, 'pending')

  // With controlled writes enabled the plan carries workspace_write for later engine verification.
  const enabled = env.open({ presets: [], workspaceWriteEnabled: true })
  const accepted = await submit(enabled, workspaceId, '受控写入任务')
  await enabled.advance()
  const start = startsOf(env).at(-1)
  assert.equal(start.execution_id, accepted.execution_id)
  assert.equal(start.plan.workspace.access_mode, 'workspace_write')
  const turn = env.sql(db => db.prepare(
    'SELECT access_mode, status FROM turn_workspaces WHERE execution_id = ?').get(accepted.execution_id))
  assert.deepEqual(turn, { access_mode: 'workspace_write', status: 'prepared' })
})

test('dispatch rechecks the pinned directory binding before provisioning a copy', async t => {
  const { env, base, defaultRoot } = await stagingFixture(t)
  const host = env.open()

  // Revoking trust after submission blocks dispatch with DIRECTORY_UNTRUSTED and seeds nothing.
  const revokedWorkspace = await createWorkspace(host)
  await seedWorkspace(defaultRoot, revokedWorkspace)
  const revokedTask = await submit(host, revokedWorkspace, '授权撤销')
  const revoked = await host.call('workspaces.trustDirectory', {
    workspace_id: revokedWorkspace, expected_revision: 1, decision: 'revoked',
  }, command('revoke-' + randomUUID()))
  assert.equal(revoked.ok, true, JSON.stringify(revoked.error))
  await host.advance()
  assert.equal(startsOf(env).length, 0)
  assert.deepEqual(env.sql(db => db.prepare(
    'SELECT state, failure_phase, error_code FROM executions WHERE id = ?').get(revokedTask.execution_id)),
  { state: 'Failed', failure_phase: 'preparation', error_code: 'DIRECTORY_UNTRUSTED' })
  assert.equal(env.sql(db => db.prepare('SELECT status FROM task_workspaces WHERE task_id = ?').get(revokedTask.task_id)).status, 'pending')

  // Replacing the binding version after submission blocks the pinned task with DIRECTORY_UNAVAILABLE.
  const reboundWorkspace = await createWorkspace(host)
  await seedWorkspace(defaultRoot, reboundWorkspace)
  const reboundTask = await submit(host, reboundWorkspace, '目录重绑')
  const selected = join(base, 'selected-' + randomUUID().slice(0, 8))
  await mkdir(selected)
  const grant = await host.call('directories.issueGrant', {
    path: selected, purpose: 'bind', workspace_id: reboundWorkspace,
  })
  assert.equal(grant.ok, true, JSON.stringify(grant.error))
  const bound = await host.call('workspaces.bindDirectory', {
    workspace_id: reboundWorkspace, expected_revision: 1, grant_id: grant.data.grant_id,
  }, command('rebind-' + randomUUID()))
  assert.equal(bound.ok, true, JSON.stringify(bound.error))
  await host.advance()
  assert.equal(startsOf(env).length, 0)
  assert.deepEqual(env.sql(db => db.prepare(
    'SELECT state, failure_phase, error_code FROM executions WHERE id = ?').get(reboundTask.execution_id)),
  { state: 'Failed', failure_phase: 'preparation', error_code: 'DIRECTORY_UNAVAILABLE' })
})

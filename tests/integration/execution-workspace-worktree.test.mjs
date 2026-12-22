// V211-T06 execution-level coverage: a Git repository bound as the workspace directory routes the
// task through a worktree copy end to end — trusted start plan, turn reference sealing, restore on
// failure and staging fallback for a dirty repository.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createNodeDirectoryHost } from '@mofang/storage/files'
import { createHostFixture } from '../support/host-fixture.mjs'
import { publishPiProfile } from '../support/pi-release.mjs'

const route = 'agnes-cn/agnes-2.5-flash'
const metadata = key => ({ idempotency_key: key, request_id: randomUUID() })
const command = key => ({ request_id: randomUUID(), idempotency_key: key })
const catalogReady = {
  runtime: { status: 'ready', version: '1.10.0' },
  gateway: { status: 'ready', routes: [{ route, routing: 'exact' }] },
}

function gitRun(cwd, args) {
  return execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.com', ...args], {
    cwd, encoding: 'utf8', windowsHide: true,
  })
}

function gitText(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true })
}

async function worktreeFixture(t) {
  const base = await mkdtemp(join(tmpdir(), 'mofang-worktree-host-'))
  t.after(() => rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {}))
  const defaultRoot = join(base, 'defaults')
  const env = await createHostFixture(t, {
    prefix: 'mofang-worktree-db-',
    start: Date.UTC(2026, 11, 21),
    probe: catalogReady,
    directoryHost: createNodeDirectoryHost({ root: defaultRoot }),
  })
  return { env, base, defaultRoot }
}

// Creates the workspace with its platform default directory and turns the directory into a clean
// Git repository; the platform ownership marker is ignored so the tree stays eligible.
async function createGitWorkspace(host, defaultRoot, name) {
  const created = await host.call('workspaces.create', {
    name, directory: { mode: 'default' },
  }, command('create-' + randomUUID()))
  assert.equal(created.ok, true, JSON.stringify(created.error))
  const workspaceId = created.data.workspace_id
  const source = join(defaultRoot, workspaceId)
  await writeFile(join(source, '.gitignore'), '.mofang-workspace.json\n')
  await writeFile(join(source, 'notes.md'), 'v1\n')
  gitRun(source, ['init', '-b', 'main'])
  gitRun(source, ['config', 'core.autocrlf', 'false'])
  gitRun(source, ['add', '-A'])
  gitRun(source, ['commit', '-m', 'init'])
  return { workspaceId, source }
}

test('a bound Git repository dispatches a worktree copy and seals turn references', async t => {
  const { env, defaultRoot } = await worktreeFixture(t)
  const host = env.open()
  publishPiProfile(env, host, { allowed_tools: ['fs.read'], approval_mode: 'none' })
  const { workspaceId, source } = await createGitWorkspace(host, defaultRoot, 'worktree-' + randomUUID().slice(0, 8))

  const summary = await host.catalog.getAgentRunSummary(host.session, { agent_id: 'pi' })
  const task = await host.call('tasks.submit', {
    workspace_id: workspaceId, agent_id: 'pi', expected_agent_version_id: summary.agent_version_id,
    model_binding_id: summary.model_candidates.find(entry => entry.selection.route === route).model_binding_id,
    goal: 'worktree 隔离执行', input_refs: [],
  }, metadata('submit-' + randomUUID()))
  assert.equal(task.ok, true, JSON.stringify(task.error))
  await host.advance()
  const [start] = env.outgoing.filter(item => item.command === 'start')
  const plan = start.plan.workspace
  assert.ok(plan, 'start plan carries the workspace layout')
  assert.equal(plan.mode, 'worktree')
  assert.equal(plan.access_mode, 'read_only')

  const pinned = env.sql(db => db.prepare(
    'SELECT status, mode, work_root FROM task_workspaces WHERE task_id = ?').get(task.data.task_id))
  assert.equal(pinned.status, 'ready')
  assert.equal(pinned.mode, 'worktree')
  assert.equal(pinned.work_root, plan.work_root)
  const turn = env.sql(db => db.prepare(
    'SELECT baseline_ref, status FROM turn_workspaces WHERE execution_id = ?').get(task.data.execution_id))
  assert.equal(turn.status, 'prepared')
  assert.match(turn.baseline_ref, /^[0-9a-f]{40}$/)
  // The worktree working files mirror the committed state; the bound repository stays untouched.
  assert.equal(await readFile(join(plan.work_root, 'notes.md'), 'utf8'), 'v1\n')
  assert.equal(gitText(source, ['status', '--porcelain']), '')
  const headBefore = gitText(source, ['rev-parse', 'HEAD']).trim()

  // A normal turn seals through the same T05 machinery as staging.
  host.execution.receive({
    kind: 'worker.report', version: 1, generation: start.generation, command_id: start.command_id,
    execution_id: start.execution_id, revision: start.revision, source_key: 'report-1',
    occurred_at: new Date(env.now()).toISOString(),
    run: { state: 'running' },
  })
  await writeFile(join(plan.work_root, 'notes.md'), 'v2\n')
  host.execution.receive({
    kind: 'worker.report', version: 1, generation: start.generation, command_id: start.command_id,
    execution_id: start.execution_id, revision: start.revision, source_key: 'report-2',
    occurred_at: new Date(env.now()).toISOString(),
    run: {
      state: 'finished',
      evidence: { outcome: 'normal', evidence: 'settled_with_final_answer', actual_route: route, candidate_text: '完成' },
    },
  })
  await host.advance()
  const sealed = env.sql(db => db.prepare(
    'SELECT status, sealed_ref, sealed_digest, settled_at FROM turn_workspaces WHERE execution_id = ?')
    .get(task.data.execution_id))
  assert.equal(sealed.status, 'sealed')
  assert.ok(sealed.settled_at !== null)
  const manifest = JSON.parse(await readFile(join(env.dataRoot, 'workspaces', sealed.sealed_ref), 'utf8'))
  assert.deepEqual(manifest.summary, { added: 0, modified: 1, deleted: 0, total: 1 })
  // The turn reference exists in the bound repository and the working tree/HEAD stay untouched.
  const refs = gitText(source, ['for-each-ref', '--format=%(refname)', `refs/mofang/tasks/${task.data.task_id}/`]).trim().split('\n')
  assert.ok(refs.some(ref => ref.endsWith('/current')))
  assert.ok(refs.some(ref => /\/turn-1-/.test(ref)))
  assert.equal(gitText(source, ['status', '--porcelain']), '')
  assert.equal(gitText(source, ['rev-parse', 'HEAD']).trim(), headBefore)
})

test('a failed worktree turn restores the baseline commit and retries reuse the copy', async t => {
  const { env, defaultRoot } = await worktreeFixture(t)
  const host = env.open()
  publishPiProfile(env, host, { allowed_tools: ['fs.read'], approval_mode: 'none' })
  const { workspaceId } = await createGitWorkspace(host, defaultRoot, 'worktree-retry-' + randomUUID().slice(0, 8))

  const summary = await host.catalog.getAgentRunSummary(host.session, { agent_id: 'pi' })
  const submit = async () => host.call('tasks.submit', {
    workspace_id: workspaceId, agent_id: 'pi', expected_agent_version_id: summary.agent_version_id,
    model_binding_id: summary.model_candidates.find(entry => entry.selection.route === route).model_binding_id,
    goal: '失败恢复', input_refs: [],
  }, metadata('submit-' + randomUUID()))
  const task = await submit()
  assert.equal(task.ok, true, JSON.stringify(task.error))
  await host.advance()
  const [first] = env.outgoing.filter(item => item.command === 'start')
  const plan = first.plan.workspace
  assert.equal(plan.mode, 'worktree')

  host.execution.receive({
    kind: 'worker.report', version: 1, generation: first.generation, command_id: first.command_id,
    execution_id: first.execution_id, revision: first.revision, source_key: 'report-r1',
    occurred_at: new Date(env.now()).toISOString(),
    run: { state: 'running' },
  })
  await writeFile(join(plan.work_root, 'notes.md'), 'dirty\n')
  await writeFile(join(plan.work_root, 'stray.txt'), 'stray')
  host.execution.receive({
    kind: 'worker.report', version: 1, generation: first.generation, command_id: first.command_id,
    execution_id: first.execution_id, revision: first.revision, source_key: 'report-r2',
    occurred_at: new Date(env.now()).toISOString(),
    run: { state: 'finished', evidence: { outcome: 'failed', evidence: 'owned_process_exited', exit_code: 1, signal: null } },
  })
  await host.advance()
  const restored = env.sql(db => db.prepare(
    'SELECT status, settled_at FROM turn_workspaces WHERE execution_id = ?').get(first.execution_id))
  assert.equal(restored.status, 'restored')
  assert.ok(restored.settled_at !== null)
  assert.equal(await readFile(join(plan.work_root, 'notes.md'), 'utf8'), 'v1\n')
  await assert.rejects(readFile(join(plan.work_root, 'stray.txt')))

  // A retried turn reuses the same worktree copy with a fresh baseline.
  await host.call('tasks.retry', { task_id: task.data.task_id }, metadata('retry-' + randomUUID()))
  await host.advance()
  const [second] = env.outgoing.filter(item => item.command === 'start').slice(-1)
  assert.equal(second.plan.workspace.mode, 'worktree')
  assert.equal(second.plan.workspace.work_root, plan.work_root)
})

test('a dirty bound repository falls back to staging at dispatch time', async t => {
  const { env, defaultRoot } = await worktreeFixture(t)
  const host = env.open()
  publishPiProfile(env, host, { allowed_tools: ['fs.read'], approval_mode: 'none' })
  const { workspaceId, source } = await createGitWorkspace(host, defaultRoot, 'dirty-' + randomUUID().slice(0, 8))
  // Uncommitted local change after the commit: staging keeps approved local files.
  await writeFile(join(source, 'notes.md'), 'local-edit\n')

  const summary = await host.catalog.getAgentRunSummary(host.session, { agent_id: 'pi' })
  const task = await host.call('tasks.submit', {
    workspace_id: workspaceId, agent_id: 'pi', expected_agent_version_id: summary.agent_version_id,
    model_binding_id: summary.model_candidates.find(entry => entry.selection.route === route).model_binding_id,
    goal: '脏仓库回退', input_refs: [],
  }, metadata('submit-' + randomUUID()))
  assert.equal(task.ok, true, JSON.stringify(task.error))
  await host.advance()
  const [start] = env.outgoing.filter(item => item.command === 'start')
  assert.equal(start.plan.workspace.mode, 'staging')
  // The staging copy carries the uncommitted content that the worktree cannot include.
  assert.equal(await readFile(join(start.plan.workspace.work_root, 'notes.md'), 'utf8'), 'local-edit\n')
})

test('a write-capable policy on a clean Git repository uses a staging copy with controlled writes', async t => {
  const { env, defaultRoot } = await worktreeFixture(t)
  const host = env.open({ workspaceWriteEnabled: true })
  const { workspaceId, source } = await createGitWorkspace(host, defaultRoot, 'write-' + randomUUID().slice(0, 8))

  const summary = await host.catalog.getAgentRunSummary(host.session, { agent_id: 'pi' })
  const task = await host.call('tasks.submit', {
    workspace_id: workspaceId, agent_id: 'pi', expected_agent_version_id: summary.agent_version_id,
    model_binding_id: summary.model_candidates.find(entry => entry.selection.route === route).model_binding_id,
    goal: '受控写入回退副本', input_refs: [],
  }, metadata('submit-' + randomUUID()))
  assert.equal(task.ok, true, JSON.stringify(task.error))
  await host.advance()
  const [start] = env.outgoing.filter(item => item.command === 'start')
  assert.equal(start.plan.workspace.mode, 'staging')
  assert.equal(start.plan.workspace.access_mode, 'workspace_write')
  const pinned = env.sql(db => db.prepare(
    'SELECT status, mode FROM task_workspaces WHERE task_id = ?').get(task.data.task_id))
  assert.deepEqual(pinned, { status: 'ready', mode: 'staging' })
  // The bound repository is untouched and keeps no task refs or worktree metadata.
  assert.equal(gitText(source, ['status', '--porcelain']), '')
  assert.equal(gitText(source, ['for-each-ref', '--format=%(refname)', `refs/mofang/tasks/${task.data.task_id}/`]).trim(), '')
})

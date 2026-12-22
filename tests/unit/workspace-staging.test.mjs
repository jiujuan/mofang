// V211-T04 runtime workspace plan validation: trusted roots, containment, access modes and
// synthetic not_started evidence from the Worker before any engine process launches.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout } from 'node:timers'
import { checkWorkspacePlan, createRuntimeWorker, workspaceWriteSupported } from '@mofang/runtime/runner'

async function tempDir(t, prefix) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), prefix)))
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {}))
  return dir
}

async function stagedLayout(t, accessMode = 'read_only') {
  const base = await tempDir(t, 'mofang-runtime-workspace-')
  const taskDir = join(base, 'tasks', randomUUID())
  const roots = {
    work_root: join(taskDir, 'copy'),
    execution_root: join(taskDir, 'turns', randomUUID(), 'execution'),
    inputs_root: join(taskDir, 'turns', randomUUID(), 'inputs'),
    output_root: join(taskDir, 'turns', randomUUID(), 'output'),
  }
  for (const root of Object.values(roots)) await mkdir(root, { recursive: true })
  return { base, roots, plan: { mode: 'staging', ...roots, access_mode: accessMode } }
}

test('workspace plans accept disjoint absolute roots and reject unsupported modes and layouts', async t => {
  const { roots, plan } = await stagedLayout(t)
  assert.equal(workspaceWriteSupported('pi', 'staging'), true)
  assert.equal(workspaceWriteSupported('pi', 'worktree'), false)
  assert.equal(workspaceWriteSupported('codex', 'staging'), false)
  assert.equal(workspaceWriteSupported('codex', 'worktree'), false)
  const checked = await checkWorkspacePlan('pi', plan)
  assert.equal(checked.ok, true)
  assert.deepEqual(checked.plan, plan)

  // Controlled writes are accepted only for Pi on a staging task copy.
  const write = await checkWorkspacePlan('pi', { ...plan, access_mode: 'workspace_write' })
  assert.deepEqual(write, { ok: true, plan: { ...plan, access_mode: 'workspace_write' } })
  assert.deepEqual(await checkWorkspacePlan('codex', { ...plan, access_mode: 'workspace_write' }),
    { ok: false, code: 'workspace_edit_unsupported' })
  const unknownMode = await checkWorkspacePlan('pi', { ...plan, access_mode: 'write_only' })
  assert.deepEqual(unknownMode, { ok: false, code: 'workspace_edit_unsupported' })
  const worktree = await checkWorkspacePlan('pi', { ...plan, mode: 'worktree' })
  assert.deepEqual(worktree, { ok: false, code: 'workspace_path_rejected' })

  // Relative, overlong, NUL-bearing and missing roots are rejected.
  for (const bad of [
    { ...plan, work_root: 'relative/copy' },
    { ...plan, execution_root: 'C:/' + 'a'.repeat(4096) },
    { ...plan, inputs_root: plan.inputs_root + '\0' },
    { ...plan, output_root: join(roots.work_root, 'missing') },
  ]) {
    assert.deepEqual(await checkWorkspacePlan('pi', bad), { ok: false, code: 'workspace_path_rejected' })
  }

  // A root nested inside another root lets one turn reach the copy or another turn's directory.
  const nested = { ...plan, execution_root: join(roots.work_root, 'nested-execution') }
  await mkdir(nested.execution_root)
  assert.deepEqual(await checkWorkspacePlan('pi', nested), { ok: false, code: 'workspace_path_rejected' })
  assert.deepEqual(await checkWorkspacePlan('codex', { ...plan, output_root: plan.work_root }),
    { ok: false, code: 'workspace_path_rejected' })

  // A symlinked root is rejected instead of following the link outside the trusted layout.
  const target = join(await tempDir(t, 'mofang-runtime-link-target-'), 'real')
  await mkdir(target)
  const linkedRoot = join(roots.work_root, '..', 'linked-output')
  let linked = true
  try {
    await symlink(target, linkedRoot, 'junction')
  } catch {
    try {
      await symlink(target, linkedRoot, 'dir')
    } catch {
      linked = false
    }
  }
  if (linked) {
    assert.deepEqual(await checkWorkspacePlan('pi', { ...plan, output_root: linkedRoot }),
      { ok: false, code: 'workspace_path_rejected' })
  }
  // A regular file at a root path is not a directory.
  const fileRoot = join(roots.work_root, '..', 'file-root')
  await writeFile(fileRoot, 'not a directory')
  assert.deepEqual(await checkWorkspacePlan('pi', { ...plan, output_root: fileRoot }),
    { ok: false, code: 'workspace_path_rejected' })
})

test('worker rejects unusable workspace plans with synthetic not_started evidence before opening an adapter', async t => {
  const { plan } = await stagedLayout(t, 'workspace_write')
  // Codex has no verified write sandbox, so its write plan is rejected before any adapter opens.
  const generation = randomUUID()
  const messages = []
  const opened = []
  const adapters = {
    pi: {
      runtime: 'pi',
      open(command, hooks) {
        opened.push(command)
        hooks.onPhase('running')
        return {
          done: Promise.resolve({
            evidence: { outcome: 'normal', evidence: 'settled_with_final_answer', actual_route: null, candidate_text: 'ok' },
            diagnostics: [], ownedExit: true,
          }),
          interrupt: () => Promise.resolve(true),
          close() { return this.done },
        }
      },
    },
    codex: { runtime: 'codex', open() { throw new Error('codex adapter must not open') } },
  }
  const worker = createRuntimeWorker(generation, message => { messages.push(message) }, {
    probe: async () => ({ runtime: { status: 'ready', version: '1.10.0' } }),
    adapters,
  })
  t.after(() => worker.close())
  const start = (workspace, runtime = 'pi') => ({
    kind: 'worker.command', version: 1, generation, command_id: randomUUID(), command: 'start',
    execution_id: randomUUID(), revision: 1,
    plan: {
      runtime, route: 'agnes-cn/agnes-2.5-flash', goal: '验证工作区计划',
      execution_timeout_ms: 300_000, approval_deadline_ms: 120_000, workspace,
    },
  })

  const rejected = start(plan, 'codex')
  const response = await worker.handle(rejected)
  assert.equal(response.ok, true)
  assert.equal(response.disposition, 'accepted')
  const deadline = Date.now() + 2_000
  while (!messages.some(message => message.kind === 'worker.report' && message.execution_id === rejected.execution_id &&
    message.run.state === 'finished') && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 5))
  }
  const failure = messages.find(message => message.kind === 'worker.report' && message.execution_id === rejected.execution_id &&
    message.run.state === 'finished')
  assert.deepEqual(failure.run.evidence, { outcome: 'failed', evidence: 'not_started', code: 'workspace_edit_unsupported' })
  assert.equal(opened.length, 0)

  // A valid plan is canonicalized and handed to the engine adapter unchanged in layout.
  const valid = await stagedLayout(t)
  const accepted = start(valid.plan)
  const acceptedResponse = await worker.handle(accepted)
  assert.equal(acceptedResponse.ok, true)
  const openedCommand = opened.find(command => command.execution_id === accepted.execution_id)
  assert.ok(openedCommand)
  assert.equal(openedCommand.plan.workspace.mode, 'staging')
  assert.equal(openedCommand.plan.workspace.access_mode, 'read_only')
  assert.equal(openedCommand.plan.workspace.work_root, valid.roots.work_root)
})

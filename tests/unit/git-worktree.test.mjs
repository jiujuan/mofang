// V211-T06 runtime worktree plan validation: linked-worktree metadata layout, gitdir isolation
// and the shared root/containment checks applied before any engine process launches.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { checkWorkspacePlan, checkWorktreePlan } from '@mofang/runtime/runner'

async function tempDir(t, prefix) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), prefix)))
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {}))
  return dir
}

// Builds the trusted layout the host would issue for a worktree copy: the worktree working files
// carry a `.git` file pointing at an administrative directory outside every engine-accessible root.
async function worktreeLayout(t, { gitdirInsideRoot = false, gitAsDirectory = false, omitGit = false } = {}) {
  const base = await tempDir(t, 'mofang-worktree-plan-')
  const workRoot = join(base, 'tasks', randomUUID(), 'worktree')
  const turnBase = join(base, 'tasks', randomUUID() + '-turns')
  const executionRoot = join(turnBase, 'execution')
  const inputsRoot = join(turnBase, 'inputs')
  const outputRoot = join(turnBase, 'output')
  for (const directory of [workRoot, executionRoot, inputsRoot, outputRoot]) {
    await mkdir(directory, { recursive: true })
  }
  const gitdir = gitdirInsideRoot ? join(workRoot, 'gitdir-inside') : join(base, 'gitdir')
  await mkdir(gitdir, { recursive: true })
  if (!omitGit) {
    if (gitAsDirectory) {
      await mkdir(join(workRoot, '.git'), { recursive: true })
    } else {
      await writeFile(join(workRoot, '.git'), `gitdir: ${gitdir}\n`, 'utf8')
    }
  }
  return {
    base, workRoot, executionRoot, inputsRoot, outputRoot, gitdir,
    plan: {
      mode: 'worktree', work_root: workRoot, execution_root: executionRoot,
      inputs_root: inputsRoot, output_root: outputRoot, access_mode: 'read_only',
    },
  }
}

test('a linked worktree plan with isolated gitdir passes validation', async t => {
  const { plan } = await worktreeLayout(t)
  const checked = await checkWorktreePlan('pi', plan)
  assert.equal(checked.ok, true)
  assert.equal(checked.ok && checked.plan.mode, 'worktree')
  assert.equal(checked.ok && checked.plan.work_root, plan.work_root)
  // The generic dispatcher accepts the same plan for both engines.
  for (const runtime of ['pi', 'codex']) {
    const dispatched = await checkWorkspacePlan(runtime, plan)
    assert.equal(dispatched.ok, true)
  }
})

test('a relative gitdir target resolves against the worktree root', async t => {
  const { workRoot, plan } = await worktreeLayout(t)
  // workRoot is <base>/tasks/<id>/worktree, so the gitdir at <base>/gitdir is three levels up.
  await rm(join(workRoot, '.git'))
  await writeFile(join(workRoot, '.git'), 'gitdir: ../../../gitdir\n', 'utf8')
  const checked = await checkWorktreePlan('pi', { ...plan, work_root: workRoot })
  assert.equal(checked.ok, true)
})

test('plans without linked-worktree metadata are rejected', async t => {
  const missing = await worktreeLayout(t, { omitGit: true })
  assert.equal((await checkWorktreePlan('pi', missing.plan)).ok, false)

  const directory = await worktreeLayout(t, { gitAsDirectory: true })
  assert.equal((await checkWorktreePlan('pi', directory.plan)).ok, false)
})

test('a gitdir inside an engine-accessible root is rejected', async t => {
  const inside = await worktreeLayout(t, { gitdirInsideRoot: true })
  assert.equal((await checkWorktreePlan('pi', inside.plan)).ok, false)

  // The reverse containment also matters: the gitdir must not contain an accessible root.
  const base = await tempDir(t, 'mofang-worktree-plan-')
  const outer = join(base, 'outer')
  const workRoot = join(outer, 'tasks', 't', 'worktree')
  const executionRoot = join(base, 'execution')
  const inputsRoot = join(base, 'inputs')
  const outputRoot = join(base, 'output')
  for (const directory of [workRoot, executionRoot, inputsRoot, outputRoot]) {
    await mkdir(directory, { recursive: true })
  }
  await writeFile(join(workRoot, '.git'), `gitdir: ${base}\n`, 'utf8')
  const contained = {
    mode: 'worktree', work_root: workRoot, execution_root: executionRoot,
    inputs_root: inputsRoot, output_root: outputRoot, access_mode: 'read_only',
  }
  assert.equal((await checkWorktreePlan('pi', contained)).ok, false)
})

test('overlapping roots, missing directories and broken .git links are rejected', async t => {
  const { workRoot, inputsRoot, gitdir, plan } = await worktreeLayout(t)
  // Overlapping execution root inside the worktree.
  assert.equal((await checkWorktreePlan('pi', {
    ...plan, execution_root: join(workRoot, 'execution'),
  })).ok, false)
  // Missing root.
  assert.equal((await checkWorktreePlan('pi', {
    ...plan, inputs_root: join(inputsRoot, 'absent'),
  })).ok, false)
  // .git pointing at a missing gitdir.
  await rm(join(workRoot, '.git'))
  await writeFile(join(workRoot, '.git'), `gitdir: ${join(gitdir, 'absent')}\n`, 'utf8')
  assert.equal((await checkWorktreePlan('pi', plan)).ok, false)
})

test('relative roots and symlinked roots are rejected', async t => {
  const linked = await worktreeLayout(t)
  const linkTarget = join(linked.workRoot, 'source')
  await mkdir(linkTarget, { recursive: true })
  await rm(linked.executionRoot, { recursive: true, force: true })
  // A junction is the privilege-free Windows equivalent of a linked directory.
  await symlink(linkTarget, linked.executionRoot, 'junction')
  assert.equal((await checkWorktreePlan('pi', linked.plan)).ok, false)

  const { plan } = await worktreeLayout(t)
  assert.equal((await checkWorktreePlan('pi', {
    ...plan, work_root: 'relative/path',
  })).ok, false)
})

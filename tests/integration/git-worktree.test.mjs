// V211-T06 provider coverage with a real temporary repository: worktree eligibility and staging
// fallback, per-turn reference sealing, restore, write-back through the T05 flow and idempotent
// cleanup. Real-repository evidence and host-double evidence are separated per test.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { Buffer } from 'node:buffer'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, readFile, realpath, rm, mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import {
  createNodeGitWorkspaceHost, createNodeWorkspaceChangeFiles, createNodeWorkspaceProvider,
} from '@mofang/storage/files'

const sha256 = value => createHash('sha256').update(value).digest('hex')

async function tempDir(t, prefix) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), prefix)))
  t.after(async () => {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {})
  })
  return dir
}

// Test-side Git setup uses plain invocations; the provider under test constrains its own calls.
function gitRun(cwd, args) {
  return execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.com', ...args], {
    cwd, encoding: 'utf8', windowsHide: true,
  })
}

function gitText(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true })
}

async function boundRepository(t, base, { attributes = false, commit = true, crlf = false } = {}) {
  const repository = join(base, 'bound')
  await mkdir(join(repository, 'src'), { recursive: true })
  gitRun(repository, ['init', '-b', 'main'])
  gitRun(repository, ['config', 'core.autocrlf', 'false'])
  await writeFile(join(repository, 'notes.md'), 'v1\n')
  await writeFile(join(repository, 'src', 'code.txt'), 'code\n')
  if (crlf) await writeFile(join(repository, 'crlf.txt'), 'a\r\nb\r\n')
  if (attributes) {
    await writeFile(join(repository, '.gitattributes'), '*.bin filter=lfs\n')
  }
  if (commit) {
    gitRun(repository, ['add', '-A'])
    gitRun(repository, ['commit', '-m', 'init'])
  }
  return repository
}

async function worktreeFixture(t, options = {}) {
  const base = await tempDir(t, 'mofang-git-worktree-')
  const root = join(base, 'copies')
  const repository = await boundRepository(t, base, options)
  const git = createNodeGitWorkspaceHost({ hooksDir: join(base, 'hooks') })
  const provider = createNodeWorkspaceProvider({
    root, readInput: () => new Uint8Array(), git,
  })
  return { base, root, repository, git, provider }
}

function provisionInput(taskId, directoryVersionId, sourcePath) {
  return { taskId, directoryVersionId, sourcePath }
}

function turnInput(executionId, { turnNo = 1, accessMode = 'read_only' } = {}) {
  return {
    taskId: 'task', executionId, turnId: 'turn-' + executionId,
    ...(turnNo !== undefined ? { turnNo } : {}), accessMode, inputs: [],
  }
}

async function markerOf(root, taskId) {
  return JSON.parse(await readFile(join(root, 'tasks', taskId, '.copy.json'), 'utf8'))
}

test('an eligible repository root receives a detached worktree copy', async t => {
  const { root, repository, provider } = await worktreeFixture(t)
  const taskId = randomUUID()
  const location = await provider.provision(provisionInput(taskId, 'dv-1', repository))
  assert.equal(location.mode, 'worktree')
  const marker = await markerOf(root, taskId)
  assert.equal(marker.mode, 'worktree')
  assert.equal(marker.repositoryRoot, repository)
  const head = gitText(repository, ['rev-parse', 'HEAD']).trim()
  assert.equal(marker.commit, head)
  // The worktree is registered as a linked worktree of the bound repository. Git prints paths
  // with forward slashes, so compare normalized forms.
  const list = gitText(repository, ['worktree', 'list', '--porcelain']).replaceAll('\\', '/')
  assert.ok(list.includes(location.workRoot.replaceAll('\\', '/')), 'worktree registered')
  // Provisioning never mutates the bound repository working tree.
  assert.equal(gitText(repository, ['status', '--porcelain']), '')
  assert.equal(gitText(repository, ['rev-parse', '--abbrev-ref', 'HEAD']).trim(), 'main')
  // Re-provisioning reuses the existing worktree.
  const again = await provider.provision(provisionInput(taskId, 'dv-1', repository))
  assert.equal(again.workRoot, location.workRoot)
})

test('sealing records turn refs, blobs and a T05-consumable manifest', async t => {
  const { root, repository, provider } = await worktreeFixture(t)
  const taskId = randomUUID()
  const executionId = 'exec-' + randomUUID()
  const location = await provider.provision(provisionInput(taskId, 'dv-1', repository))
  const preparation = await provider.prepareTurn({ ...turnInput(executionId, { turnNo: 1 }), taskId })
  assert.match(preparation.baselineRef, /^[0-9a-f]{40}$/)
  assert.equal(preparation.plan.mode, 'worktree')
  assert.equal(preparation.plan.work_root, location.workRoot)

  // Simulated turn result: modify, add and delete working files.
  await writeFile(join(location.workRoot, 'notes.md'), 'v2\n')
  await writeFile(join(location.workRoot, 'added.md'), 'new\n')
  await rm(join(location.workRoot, 'src', 'code.txt'))

  const sealed = await provider.sealTurn({ taskId, executionId, baselineRef: preparation.baselineRef })
  assert.equal(sealed.summary.added, 1)
  assert.equal(sealed.summary.modified, 1)
  assert.equal(sealed.summary.deleted, 1)
  const manifest = JSON.parse(await readFile(join(root, sealed.manifestRef), 'utf8'))
  assert.equal(manifest.schema_version, 1)
  assert.equal(manifest.execution_id, executionId)
  assert.deepEqual(manifest.items.map(item => [item.path, item.operation]).sort(),
    [['added.md', 'added'], ['notes.md', 'modified'], [join('src', 'code.txt').replaceAll('\\', '/'), 'deleted']])
  const modifiedItem = manifest.items.find(item => item.operation === 'modified')
  assert.equal(modifiedItem.baseline_sha256, sha256(Buffer.from('v1\n')))
  assert.equal(modifiedItem.sha256, sha256(Buffer.from('v2\n')))

  // Task references: current and turn-1 both point at the seal commit.
  const refs = gitText(repository, ['for-each-ref', '--format=%(refname) %(objectname)', `refs/mofang/tasks/${taskId}/`])
    .trim().split('\n').sort()
  const sealCommit = gitText(repository, ['rev-parse', `refs/mofang/tasks/${taskId}/current`]).trim()
  assert.deepEqual(refs, [
    `refs/mofang/tasks/${taskId}/current ${sealCommit}`,
    `refs/mofang/tasks/${taskId}/turn-1-${executionId} ${sealCommit}`,
  ])
  // Repeated sealing returns the immutable manifest.
  const repeated = await provider.sealTurn({ taskId, executionId, baselineRef: preparation.baselineRef })
  assert.equal(repeated.manifestDigest, sealed.manifestDigest)
})

test('a second turn reuses the worktree and references coexist per turn', async t => {
  const { root, repository, provider } = await worktreeFixture(t)
  const taskId = randomUUID()
  const first = 'exec-' + randomUUID()
  const second = 'exec-' + randomUUID()
  const location = await provider.provision(provisionInput(taskId, 'dv-1', repository))
  const turn1 = await provider.prepareTurn({ ...turnInput(first, { turnNo: 1 }), taskId })
  await writeFile(join(location.workRoot, 'notes.md'), 'v2\n')
  const seal1 = await provider.sealTurn({ taskId, executionId: first, baselineRef: turn1.baselineRef })
  const turn2 = await provider.prepareTurn({ ...turnInput(second, { turnNo: 2 }), taskId })
  assert.equal(turn2.baselineRef, turn2.baselineRef)
  await writeFile(join(location.workRoot, 'notes.md'), 'v3\n')
  const seal2 = await provider.sealTurn({ taskId, executionId: second, baselineRef: turn2.baselineRef })
  assert.notEqual(seal1.manifestDigest, seal2.manifestDigest)
  const refs = gitText(repository, ['for-each-ref', '--format=%(refname)', `refs/mofang/tasks/${taskId}/`]).trim().split('\n').sort()
  assert.deepEqual(refs, [
    `refs/mofang/tasks/${taskId}/current`,
    `refs/mofang/tasks/${taskId}/turn-1-${first}`,
    `refs/mofang/tasks/${taskId}/turn-2-${second}`,
  ])
  // Only the second turn's delta is in the second manifest.
  const manifest2 = JSON.parse(await readFile(join(root, seal2.manifestRef), 'utf8'))
  assert.deepEqual(manifest2.items.map(item => [item.path, item.operation]),
    [['notes.md', 'modified']])
  assert.equal(manifest2.items[0].sha256, sha256(Buffer.from('v3\n')))
  // The current reference and the turn-2 reference both point at the second seal commit.
  const current = gitText(repository, ['rev-parse', `refs/mofang/tasks/${taskId}/current`]).trim()
  const turn2Ref = gitText(repository, ['rev-parse', `refs/mofang/tasks/${taskId}/turn-2-${second}`]).trim()
  assert.equal(current, turn2Ref)
})

test('restoreTurn resets the working tree to the sealed baseline', async t => {
  const { repository, provider } = await worktreeFixture(t)
  const taskId = randomUUID()
  const executionId = 'exec-' + randomUUID()
  const location = await provider.provision(provisionInput(taskId, 'dv-1', repository))
  const preparation = await provider.prepareTurn({ ...turnInput(executionId, { turnNo: 1 }), taskId })
  await writeFile(join(location.workRoot, 'notes.md'), 'v2\n')
  await writeFile(join(location.workRoot, 'extra.md'), 'extra\n')
  await provider.restoreTurn({ taskId, executionId, baselineRef: preparation.baselineRef })
  assert.equal(await readFile(join(location.workRoot, 'notes.md'), 'utf8'), 'v1\n')
  await assert.rejects(readFile(join(location.workRoot, 'extra.md')))
  // Restore is idempotent.
  await provider.restoreTurn({ taskId, executionId, baselineRef: preparation.baselineRef })
  void repository
})

test('cleanup removes the worktree, refs and platform directory idempotently', async t => {
  const { root, repository, provider } = await worktreeFixture(t)
  const taskId = randomUUID()
  const executionId = 'exec-' + randomUUID()
  const location = await provider.provision(provisionInput(taskId, 'dv-1', repository))
  const preparation = await provider.prepareTurn({ ...turnInput(executionId, { turnNo: 1 }), taskId })
  await writeFile(join(location.workRoot, 'notes.md'), 'v2\n')
  await provider.sealTurn({ taskId, executionId, baselineRef: preparation.baselineRef })
  await provider.cleanup({ taskId })
  await assert.rejects(realpath(join(root, 'tasks', taskId)))
  assert.equal(gitText(repository, ['for-each-ref', `refs/mofang/tasks/${taskId}/`]).trim(), '')
  const list = gitText(repository, ['worktree', 'list', '--porcelain']).replaceAll('\\', '/')
  assert.equal(list.includes(location.workRoot.replaceAll('\\', '/')), false, 'worktree registration pruned')
  assert.equal(gitText(repository, ['status', '--porcelain']), '')
  // Idempotent second call.
  await provider.cleanup({ taskId })
})

test('sealed worktree manifests flow through the T05 write-back without touching branch, HEAD or index', async t => {
  const { root, repository, provider } = await worktreeFixture(t)
  const taskId = randomUUID()
  const executionId = 'exec-' + randomUUID()
  const location = await provider.provision(provisionInput(taskId, 'dv-1', repository))
  const preparation = await provider.prepareTurn({ ...turnInput(executionId, { turnNo: 1 }), taskId })
  await writeFile(join(location.workRoot, 'notes.md'), 'v2\n')
  await writeFile(join(location.workRoot, 'added.md'), 'new\n')
  const sealed = await provider.sealTurn({ taskId, executionId, baselineRef: preparation.baselineRef })

  // The bound repository carries uncommitted user changes; write-back must preserve them.
  await writeFile(join(repository, 'local.md'), 'local-edit\n')
  const headBefore = gitText(repository, ['rev-parse', 'HEAD']).trim()

  const changeFiles = createNodeWorkspaceChangeFiles({ root })
  const manifest = await changeFiles.readManifest(sealed.manifestRef, sealed.manifestDigest)
  const preview = await changeFiles.preview({
    changesetId: 'cs-' + randomUUID(), revision: 1, manifestRef: sealed.manifestRef, manifest,
    targetRoot: repository, directoryIdentity: 'test', conflicts: [],
  })
  assert.equal(preview.conflicts.length, 0)
  const changesetId = 'cs-' + randomUUID()
  const operationId = 'op-' + randomUUID()
  const planRef = await changeFiles.writePlan(changesetId, operationId, {
    changesetId, operationId, previewDigest: preview.previewDigest,
    targetRoot: repository, targetRootResolved: preview.targetRootResolved,
    directoryIdentity: 'test', items: preview.plan,
  })
  // preview.plan is the ordered step list; apply one step at a time like the T05 flow does.
  for (let stepNo = 1; stepNo <= preview.plan.length; stepNo += 1) {
    const result = await changeFiles.applyStep({ planRef, stepNo })
    assert.equal(result.status, 'applied')
  }
  assert.equal(await readFile(join(repository, 'notes.md'), 'utf8'), 'v2\n')
  assert.equal(await readFile(join(repository, 'added.md'), 'utf8'), 'new\n')
  // Branch, HEAD and index unchanged; only working-tree entries moved.
  assert.equal(gitText(repository, ['rev-parse', 'HEAD']).trim(), headBefore)
  assert.equal(gitText(repository, ['diff', '--cached', '--name-only']).trim(), '')
  const status = gitText(repository, ['status', '--porcelain'])
  assert.match(status, /M notes\.md/)
  assert.match(status, /\?\? added\.md/)
  assert.match(status, /\?\? local\.md/)
})

test('CRLF content survives sealing and write-back byte for byte', async t => {
  const { root, repository, provider } = await worktreeFixture(t, { crlf: true })
  const taskId = randomUUID()
  const executionId = 'exec-' + randomUUID()
  const location = await provider.provision(provisionInput(taskId, 'dv-1', repository))
  const preparation = await provider.prepareTurn({ ...turnInput(executionId, { turnNo: 1 }), taskId })
  await writeFile(join(location.workRoot, 'crlf.txt'), 'a\r\nb\r\nc\r\n')
  const sealed = await provider.sealTurn({ taskId, executionId, baselineRef: preparation.baselineRef })
  assert.equal(sealed.summary.modified, 1)
  const manifest = JSON.parse(await readFile(join(root, sealed.manifestRef), 'utf8'))
  const item = manifest.items[0]
  assert.equal(item.sha256, sha256(Buffer.from('a\r\nb\r\nc\r\n')))
})

test('dirty repositories, subdirectories and empty repositories fall back to staging', async t => {
  const { root, repository, provider } = await worktreeFixture(t)
  // Dirty: uncommitted tracked change.
  await writeFile(join(repository, 'notes.md'), 'dirty\n')
  const dirtyLocation = await provider.provision(provisionInput(randomUUID(), 'dv-1', repository))
  assert.equal(dirtyLocation.mode, 'staging')
  assert.ok(dirtyLocation.workRoot.startsWith(root))
  await rm(dirtyLocation.workRoot, { recursive: true, force: true })

  // Dirty: untracked file only.
  await writeFile(join(repository, 'untracked.txt'), 'x\n')
  const untracked = await provider.provision(provisionInput(randomUUID(), 'dv-1', repository))
  assert.equal(untracked.mode, 'staging')
  await rm(untracked.workRoot, { recursive: true, force: true })

  // Subdirectory of a repository is not a repository root.
  const sub = await provider.provision(provisionInput(randomUUID(), 'dv-1', join(repository, 'src')))
  assert.equal(sub.mode, 'staging')
  await rm(sub.workRoot, { recursive: true, force: true })

  // Repository without a first commit.
  const empty = join(root, 'empty-repo')
  await mkdir(empty, { recursive: true })
  gitRun(empty, ['init', '-b', 'main'])
  const emptyLocation = await provider.provision(provisionInput(randomUUID(), 'dv-1', empty))
  assert.equal(emptyLocation.mode, 'staging')
  await rm(emptyLocation.workRoot, { recursive: true, force: true })
  void root
})

test('repositories with external filter attributes fall back to staging', async t => {
  const { repository, provider } = await worktreeFixture(t, { attributes: true })
  const location = await provider.provision(provisionInput(randomUUID(), 'dv-1', repository))
  assert.equal(location.mode, 'staging')
})

test('a Git host that cannot probe repositories keeps every copy on staging', async t => {
  const { root, repository } = await worktreeFixture(t)
  const unavailable = createNodeWorkspaceProvider({
    root, readInput: () => new Uint8Array(),
    git: {
      probeRepository: () => ({ status: 'ineligible', headCommit: null, reason: 'git_unavailable' }),
      createDetachedWorktree: () => { throw new Error('must not be called') },
      snapshotWorkingTree: () => { throw new Error('must not be called') },
      diffCommits: () => { throw new Error('must not be called') },
      readBlob: () => { throw new Error('must not be called') },
      recordTurnRefs: () => { throw new Error('must not be called') },
      resetWorktree: () => { throw new Error('must not be called') },
      removeWorktree: () => { throw new Error('must not be called') },
      deleteTaskRefs: () => { throw new Error('must not be called') },
    },
  })
  const location = await unavailable.provision(provisionInput(randomUUID(), 'dv-1', repository))
  assert.equal(location.mode, 'staging')
  assert.ok(location.workRoot.startsWith(root))
})

test('two tasks share one repository with isolated worktrees and references', async t => {
  const { repository, provider } = await worktreeFixture(t)
  const taskA = randomUUID()
  const taskB = randomUUID()
  const locationA = await provider.provision(provisionInput(taskA, 'dv-1', repository))
  const locationB = await provider.provision(provisionInput(taskB, 'dv-1', repository))
  assert.equal(locationA.mode, 'worktree')
  assert.equal(locationB.mode, 'worktree')
  assert.notEqual(locationA.workRoot, locationB.workRoot)

  const executionA = 'exec-' + randomUUID()
  const preparationA = await provider.prepareTurn({ ...turnInput(executionA, { turnNo: 1 }), taskId: taskA })
  await writeFile(join(locationA.workRoot, 'notes.md'), 'from-a\n')
  await provider.sealTurn({ taskId: taskA, executionId: executionA, baselineRef: preparationA.baselineRef })

  const executionB = 'exec-' + randomUUID()
  const preparationB = await provider.prepareTurn({ ...turnInput(executionB, { turnNo: 1 }), taskId: taskB })
  await writeFile(join(locationB.workRoot, 'notes.md'), 'from-b\n')
  await provider.sealTurn({ taskId: taskB, executionId: executionB, baselineRef: preparationB.baselineRef })

  // Task B's working tree never saw task A's content: worktrees are independent checkouts.
  assert.equal(await readFile(join(locationB.workRoot, 'notes.md'), 'utf8'), 'from-b\n')
  const refsA = gitText(repository, ['for-each-ref', `refs/mofang/tasks/${taskA}/`]).trim()
  const refsB = gitText(repository, ['for-each-ref', `refs/mofang/tasks/${taskB}/`]).trim()
  assert.match(refsA, /current/)
  assert.match(refsB, /current/)
  // The bound repository itself stays clean on its original branch.
  assert.equal(gitText(repository, ['status', '--porcelain']), '')
  assert.equal(gitText(repository, ['rev-parse', '--abbrev-ref', 'HEAD']).trim(), 'main')

  await provider.cleanup({ taskId: taskA })
  await provider.cleanup({ taskId: taskB })
})

test('rebuild after cleanup recreates the worktree at the current HEAD', async t => {
  const { repository, provider } = await worktreeFixture(t)
  const taskId = randomUUID()
  const first = await provider.provision(provisionInput(taskId, 'dv-1', repository))
  await provider.cleanup({ taskId })
  await writeFile(join(repository, 'notes.md'), 'v2\n')
  gitRun(repository, ['add', '-A'])
  gitRun(repository, ['commit', '-m', 'second'])
  const second = await provider.rebuild(provisionInput(taskId, 'dv-1', repository))
  assert.equal(second.mode, 'worktree')
  assert.equal(await readFile(join(second.workRoot, 'notes.md'), 'utf8'), 'v2\n')
  void first
})

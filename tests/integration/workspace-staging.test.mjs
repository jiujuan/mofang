// V211-T04 provider coverage: private task copy seeding, ignore/limit rules, per-turn roots,
// sealing, restoring and cleanup through the Node workspace staging adapter.
import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { createHash, randomUUID } from 'node:crypto'
import { link, mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { test } from 'node:test'
import { createNodeWorkspaceStagingProvider } from '@mofang/storage/files'

const sha256 = value => createHash('sha256').update(value).digest('hex')

async function tempDir(t, prefix) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), prefix)))
  t.after(async () => {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {})
  })
  return dir
}

async function seedSource(base) {
  const source = join(base, 'source')
  await mkdir(join(source, 'sub'), { recursive: true })
  await mkdir(join(source, 'node_modules', 'pkg'), { recursive: true })
  await mkdir(join(source, '.git'), { recursive: true })
  await mkdir(join(source, 'ignored-dir'), { recursive: true })
  await writeFile(join(source, 'notes.md'), 'v1\n')
  await writeFile(join(source, 'sub', 'nested.txt'), 'nested')
  await writeFile(join(source, '.git', 'config'), 'git-secret')
  await writeFile(join(source, 'node_modules', 'pkg', 'index.js'), 'module.exports = 1')
  await writeFile(join(source, '.env'), 'TOKEN=secret')
  await writeFile(join(source, '.npmrc'), '//registry.example')
  await writeFile(join(source, '.mofang-workspace.json'), '{}')
  await writeFile(join(source, '.mofangignore'), '*.log\nignored-dir/\n')
  await writeFile(join(source, 'debug.log'), 'ignored by rule')
  await writeFile(join(source, 'ignored-dir', 'skip.txt'), 'ignored directory')
  const outside = join(base, 'outside.txt')
  await writeFile(outside, 'shared hard link')
  await link(outside, join(source, 'hardlinked.txt'))
  return { source, outside }
}

test('staging provider seeds a private task copy with ignore rules, limits and safe paths', async t => {
  const base = await tempDir(t, 'mofang-staging-provider-')
  const { source } = await seedSource(base)
  const root = join(base, 'workspaces')
  const provider = createNodeWorkspaceStagingProvider({
    root, readInput: () => { throw new Error('inputs are not read while seeding') },
  })
  const taskId = randomUUID()
  const first = await provider.provision({ taskId, directoryVersionId: 'dir-v1', sourcePath: source })
  const rootReal = await realpath(root)
  assert.equal(first.mode, 'staging')
  assert.equal(first.taskId, taskId)
  assert.equal(first.workRoot, join(rootReal, 'tasks', taskId, 'copy'))
  assert.deepEqual((await readdir(first.workRoot)).sort(), ['notes.md', 'sub'])
  assert.equal(await readFile(join(first.workRoot, 'notes.md'), 'utf8'), 'v1\n')
  assert.equal(await readFile(join(first.workRoot, 'sub', 'nested.txt'), 'utf8'), 'nested')
  // The source directory stays untouched by any later copy edit.
  await writeFile(join(first.workRoot, 'notes.md'), 'edited-in-copy')
  assert.equal(await readFile(join(source, 'notes.md'), 'utf8'), 'v1\n')

  // Seeding is idempotent while the pinned directory version matches.
  const again = await provider.provision({ taskId, directoryVersionId: 'dir-v1', sourcePath: source })
  assert.equal(again.workRoot, first.workRoot)
  assert.equal(await readFile(join(first.workRoot, 'notes.md'), 'utf8'), 'edited-in-copy')

  // A different pinned version rebuilds; explicit rebuild discards local copy edits.
  const versioned = await provider.provision({ taskId, directoryVersionId: 'dir-v2', sourcePath: source })
  assert.equal(versioned.workRoot, first.workRoot)
  assert.equal(await readFile(join(first.workRoot, 'notes.md'), 'utf8'), 'v1\n')
  await writeFile(join(first.workRoot, 'extra.txt'), 'extra')
  await provider.rebuild({ taskId, directoryVersionId: 'dir-v2', sourcePath: source })
  await assert.rejects(readFile(join(first.workRoot, 'extra.txt')), { code: 'ENOENT' })
  assert.equal(await readFile(join(first.workRoot, 'notes.md'), 'utf8'), 'v1\n')

  // Task identifiers are single path segments; traversal and reserved names fail closed.
  await assert.rejects(provider.provision({ taskId: '../escape', directoryVersionId: 'dir-v1', sourcePath: source }),
    error => error.code === 'WORKSPACE_PROVISION_FAILED')
  await assert.rejects(provider.provision({ taskId: 'CON', directoryVersionId: 'dir-v1', sourcePath: source }),
    error => error.code === 'WORKSPACE_PROVISION_FAILED')
  await assert.rejects(provider.provision({ taskId, directoryVersionId: 'dir-v1', sourcePath: join(base, 'missing') }),
    error => error.code === 'WORKSPACE_PROVISION_FAILED')
})

test('staging provider rejects links, special entries and oversized directories', async t => {
  const base = await tempDir(t, 'mofang-staging-limits-')
  const { source } = await seedSource(base)
  const root = join(base, 'workspaces')

  const tightFiles = createNodeWorkspaceStagingProvider({
    root, limits: { maxFiles: 1 }, readInput: () => new Uint8Array(),
  })
  await assert.rejects(
    tightFiles.provision({ taskId: randomUUID(), directoryVersionId: 'dir-v1', sourcePath: source }),
    error => error.code === 'WORKSPACE_LIMIT_EXCEEDED',
  )
  const tightBytes = createNodeWorkspaceStagingProvider({
    root, limits: { maxBytes: 4 }, readInput: () => new Uint8Array(),
  })
  await assert.rejects(
    tightBytes.provision({ taskId: randomUUID(), directoryVersionId: 'dir-v1', sourcePath: source }),
    error => error.code === 'WORKSPACE_LIMIT_EXCEEDED',
  )

  // A linked entry inside the source is rejected rather than followed outside the root.
  const linkedSource = join(base, 'linked-source')
  await mkdir(linkedSource)
  await writeFile(join(linkedSource, 'ok.txt'), 'ok')
  let linkCreated = false
  try {
    await symlink(join(base, 'outside.txt'), join(linkedSource, 'escape.txt'), 'file')
    linkCreated = true
  } catch {
    // Symlink creation may require privileges on Windows; junction test below still covers directory links.
  }
  if (!linkCreated) {
    try {
      await symlink(base, join(linkedSource, 'escape-dir'), 'junction')
      linkCreated = true
    } catch {
      linkCreated = false
    }
  }
  if (linkCreated) {
    const provider = createNodeWorkspaceStagingProvider({ root, readInput: () => new Uint8Array() })
    await assert.rejects(
      provider.provision({ taskId: randomUUID(), directoryVersionId: 'dir-v1', sourcePath: linkedSource }),
      error => error.code === 'WORKSPACE_PATH_REJECTED',
    )
  }
})

test('per-turn roots isolate read-only inputs and sealed changes can be restored', async t => {
  const base = await tempDir(t, 'mofang-staging-turns-')
  const { source } = await seedSource(base)
  const root = join(base, 'workspaces')
  const inputBody = 'attachment-body'
  const provider = createNodeWorkspaceStagingProvider({
    root,
    readInput: (objectRef, digest, sizeBytes) => {
      assert.equal(objectRef, 'obj-1')
      assert.equal(digest, sha256(inputBody))
      assert.equal(sizeBytes, Buffer.byteLength(inputBody))
      return Buffer.from(inputBody)
    },
  })
  const taskId = randomUUID()
  const executionId = randomUUID()
  const turnId = randomUUID()
  const { workRoot } = await provider.provision({ taskId, directoryVersionId: 'dir-v1', sourcePath: source })
  const prepared = await provider.prepareTurn({
    taskId, executionId, turnId, accessMode: 'read_only',
    inputs: [
      { name: 'notes.md', sha256: sha256(inputBody), sizeBytes: Buffer.byteLength(inputBody), objectRef: 'obj-1' },
      { name: 'notes.md', sha256: sha256(inputBody), sizeBytes: Buffer.byteLength(inputBody), objectRef: 'obj-1' },
    ],
  })
  assert.equal(prepared.baselineRef, 'bl-' + executionId)
  assert.deepEqual(prepared.plan, {
    mode: 'staging', work_root: workRoot,
    execution_root: join(root, 'tasks', taskId, 'turns', executionId, 'execution'),
    inputs_root: join(root, 'tasks', taskId, 'turns', executionId, 'inputs'),
    output_root: join(root, 'tasks', taskId, 'turns', executionId, 'output'),
    access_mode: 'read_only',
  })
  for (const name of ['home', 'temp', 'config']) {
    assert.equal((await stat(join(prepared.plan.execution_root, name))).isDirectory(), true)
  }
  const inputPath = join(prepared.plan.inputs_root, 'notes.md')
  assert.equal(await readFile(inputPath, 'utf8'), inputBody)
  assert.equal(await readFile(join(prepared.plan.inputs_root, '1-notes.md'), 'utf8'), inputBody)
  if (process.platform !== 'win32') assert.equal((await stat(inputPath)).mode & 0o777, 0o400)

  // Unsafe input names and unsupported write modes fail before any file is materialized.
  await assert.rejects(provider.prepareTurn({
    taskId, executionId: randomUUID(), turnId, accessMode: 'read_only',
    inputs: [{ name: '../escape.txt', sha256: sha256(inputBody), sizeBytes: 15, objectRef: 'obj-1' }],
  }), error => error.code === 'WORKSPACE_PATH_REJECTED')
  await assert.rejects(provider.prepareTurn({
    taskId, executionId: randomUUID(), turnId, accessMode: 'write_only',
    inputs: [],
  }), error => error.code === 'WORKSPACE_EDIT_UNSUPPORTED')

  // Writers edit the task copy; sealing records added, modified and deleted files with digests.
  await writeFile(join(prepared.plan.work_root, 'added.txt'), 'new file')
  await writeFile(join(prepared.plan.work_root, 'notes.md'), 'v2\n')
  await rm(join(prepared.plan.work_root, 'sub', 'nested.txt'))
  const sealed = await provider.sealTurn({ taskId, executionId, baselineRef: prepared.baselineRef })
  assert.deepEqual(sealed.summary, { added: 1, modified: 1, deleted: 1, total: 3 })
  assert.equal(sealed.manifestDigest, sha256(await readFile(join(root, sealed.manifestRef), 'utf8')))
  const manifest = JSON.parse(await readFile(join(root, sealed.manifestRef), 'utf8'))
  assert.equal(manifest.schema_version, 1)
  assert.equal(manifest.execution_id, executionId)
  assert.deepEqual(manifest.items.map(item => [item.path, item.operation]), [
    ['added.txt', 'added'], ['notes.md', 'modified'], ['sub/nested.txt', 'deleted'],
  ])
  assert.equal(manifest.items[0].sha256, sha256('new file'))
  assert.equal(manifest.items[1].baseline_sha256, sha256('v1\n'))
  assert.deepEqual(await provider.sealTurn({ taskId, executionId, baselineRef: prepared.baselineRef }), sealed)

  // Restoring puts the task copy back to the pre-turn baseline and drops turn edits.
  await provider.restoreTurn({ taskId, executionId, baselineRef: prepared.baselineRef })
  assert.equal(await readFile(join(prepared.plan.work_root, 'notes.md'), 'utf8'), 'v1\n')
  assert.equal(await readFile(join(prepared.plan.work_root, 'sub', 'nested.txt'), 'utf8'), 'nested')
  await assert.rejects(readFile(join(prepared.plan.work_root, 'added.txt')), { code: 'ENOENT' })

  // A second turn reuses the same copy but receives distinct per-turn roots.
  const nextExecution = randomUUID()
  const second = await provider.prepareTurn({ taskId, executionId: nextExecution, turnId: randomUUID(), accessMode: 'read_only', inputs: [] })
  assert.equal(second.plan.work_root, prepared.plan.work_root)
  assert.notEqual(second.plan.execution_root, prepared.plan.execution_root)
  assert.notEqual(second.plan.inputs_root, prepared.plan.inputs_root)
  assert.notEqual(second.plan.output_root, prepared.plan.output_root)
  assert.deepEqual(await readdir(second.plan.inputs_root), [])
})

test('cleanup is idempotent and orphan pruning keeps active and recent task directories', async t => {
  const base = await tempDir(t, 'mofang-staging-cleanup-')
  const { source } = await seedSource(base)
  const root = join(base, 'workspaces')
  const provider = createNodeWorkspaceStagingProvider({ root, readInput: () => new Uint8Array() })
  const activeTask = randomUUID()
  await provider.provision({ taskId: activeTask, directoryVersionId: 'dir-v1', sourcePath: source })

  const tasksRoot = join(root, 'tasks')
  const oldOrphan = join(tasksRoot, 'orphan-old')
  const freshOrphan = join(tasksRoot, 'orphan-fresh')
  await mkdir(oldOrphan)
  await writeFile(join(oldOrphan, 'stale.txt'), 'stale')
  await mkdir(freshOrphan)
  const past = new Date(Date.now() - 60_000)
  await utimes(oldOrphan, past, past)

  await provider.cleanup({ taskId: activeTask })
  await provider.cleanup({ taskId: activeTask })
  await assert.rejects(readFile(join(tasksRoot, activeTask, 'copy', 'notes.md')), { code: 'ENOENT' })

  // An orphaned directory with no database row is pruned only after its retention cutoff.
  const cutoff = Date.now() - 30_000
  await provider.pruneOrphans({ activeTaskIds: [activeTask], before: cutoff })
  await assert.rejects(stat(oldOrphan), { code: 'ENOENT' })
  assert.equal((await stat(freshOrphan)).isDirectory(), true)
})

// V211-T03 integration coverage: real Node directory host, trusted grant issuance and the Desktop
// chooseDirectory adapter (validation, cancellation, identity checks and path redaction).
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { mkdir, mkdtemp, rename, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { test } from 'node:test'
import { createNodeDirectoryHost } from '@mofang/storage/files'
import { createDirectoryHostAccess, readDirectoryIdentity } from '@mofang/desktop/main/directory-host'
import { createHostRpc } from '@mofang/desktop/main/host-rpc'
import { bindDirectoryOperation, createWorkspaceOperation, lookupRequestOperation } from '@mofang/contracts/public'
import { createHostFixture } from '../support/host-fixture.mjs'

const command = key => ({ request_id: randomUUID(), idempotency_key: key })
const signal = () => new globalThis.AbortController().signal

async function tempRoot(t, prefix) {
  // Windows runners can return 8.3 short names from tmpdir(); the directory host reports
  // canonical long paths, so keep fixture paths canonical for exact path assertions.
  const root = realpathSync.native(await mkdtemp(join(tmpdir(), prefix)))
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))
  return root
}

function connect(dispatch, session) {
  const generation = randomUUID()
  const rpc = createHostRpc(generation, request => {
    void dispatch(request, session, generation).then(reply => rpc.receive(reply))
  })
  return { rpc, call: (operation, input, metadata) => rpc.invoke(operation, input, metadata, signal()) }
}

test('node directory host reports stable identity, detects replacement and initializes verified defaults', async t => {
  const root = await tempRoot(t, 'mofang-node-dir-')
  const defaultRoot = join(root, 'workspaces-root')
  const host = createNodeDirectoryHost({ root: defaultRoot })
  const selected = join(root, 'selected')
  await mkdir(selected)

  const first = host.inspect(selected)
  assert.equal(first.status, 'available')
  assert.equal(first.identity.displayName, 'selected')
  assert.equal(first.identity.canonicalPath, selected)
  assert.deepEqual(host.inspect(selected), first)
  assert.equal(host.inspect(join(root, 'missing')).status, 'missing')
  await writeFile(join(root, 'file.txt'), 'not a directory')
  assert.equal(host.inspect(join(root, 'file.txt')).status, 'unavailable')

  // Replacing the directory object at the same path yields a different object identity.
  const moved = join(root, 'selected-old')
  await rename(selected, moved)
  assert.equal(host.inspect(selected).status, 'missing')
  await mkdir(selected)
  const replaced = host.inspect(selected)
  assert.equal(replaced.status, 'available')
  assert.notEqual(replaced.identity.objectId, first.identity.objectId)

  // Default directories are created with an ownership marker and reused idempotently.
  const created = host.ensureDefault('W-default', 'U-owner', '默认空间')
  assert.equal(created.status, 'available')
  assert.equal(created.identity.displayName, '默认空间')
  const target = join(defaultRoot, 'W-default')
  assert.equal(created.identity.canonicalPath, target)
  assert.deepEqual(host.ensureDefault('W-default', 'U-owner', '默认空间'), created)
  assert.equal((await stat(join(target, '.mofang-workspace.json'))).isFile(), true)
  if (process.platform !== 'win32') {
    assert.equal((await stat(target)).mode & 0o777, 0o700)
  }
  // A pre-existing unmarked directory or a different owner is never adopted.
  await mkdir(join(defaultRoot, 'W-unmarked'))
  assert.equal(host.ensureDefault('W-unmarked', 'U-owner', '未标记').status, 'unavailable')
  assert.equal(host.ensureDefault('W-default', 'U-other', '其他所有者').status, 'unavailable')
  assert.equal(host.ensureDefault('../escape', 'U-owner', '越界').status, 'unavailable')
})

test('composed host issues directory grants only through the trusted operation and creates default bindings', async t => {
  const root = await tempRoot(t, 'mofang-host-dir-')
  const defaultRoot = join(root, 'workspaces-root')
  const env = await createHostFixture(t, {
    prefix: 'mofang-directory-grant-',
    start: Date.UTC(2026, 11, 20),
    directoryHost: createNodeDirectoryHost({ root: defaultRoot }),
  })
  const host = env.open()
  const selected = join(root, 'selected')
  await mkdir(selected)

  // Internal grant issuance validates scope and ownership before issuing a one-time view.
  const malformed = await host.call('directories.issueGrant', { path: selected, purpose: 'bind' })
  assert.equal(malformed.error.code, 'MALFORMED_REQUEST')
  const createGrant = await host.call('directories.issueGrant', { path: selected, purpose: 'create' })
  assert.equal(createGrant.ok, true, JSON.stringify(createGrant.error))
  assert.equal(createGrant.data.display_name, 'selected')
  assert.equal(JSON.stringify(createGrant.data).includes(selected), false)

  const created = await host.call('workspaces.create', {
    name: '选定目录空间', directory: { grant_id: createGrant.data.grant_id },
  }, command('create-selected'))
  assert.equal(created.ok, true, JSON.stringify(created.error))
  assert.equal(created.data.directory.kind, 'selected')
  assert.equal(created.data.directory.trust, 'untrusted')
  assert.equal(created.data.directory.revision, 1)
  assert.equal(JSON.stringify(created.data).includes(selected), false)

  // Binding purpose requires an owned workspace and its grant is scoped to that workspace.
  const bindGrant = await host.call('directories.issueGrant',
    { path: selected, purpose: 'bind', workspace_id: created.data.workspace_id })
  assert.equal(bindGrant.ok, true, JSON.stringify(bindGrant.error))
  const replay = await host.call('workspaces.bindDirectory', {
    workspace_id: created.data.workspace_id, expected_revision: 1, grant_id: bindGrant.data.grant_id,
  }, command('bind-selected'))
  assert.equal(replay.ok, true, JSON.stringify(replay.error))
  assert.equal(replay.data.revision, 2)
  assert.equal(replay.data.directory.trust, 'untrusted')

  // Default directory creation uses the platform-managed root and starts trusted.
  const withDefault = await host.call('workspaces.create', {
    name: '默认目录空间', directory: { mode: 'default' },
  }, command('create-default'))
  assert.equal(withDefault.ok, true, JSON.stringify(withDefault.error))
  assert.equal(withDefault.data.directory.kind, 'default')
  assert.equal(withDefault.data.directory.trust, 'trusted')
  assert.equal((await stat(join(defaultRoot, withDefault.data.workspace_id, '.mofang-workspace.json'))).isFile(), true)
})

test('desktop chooseDirectory adapter validates callers, preserves cancel and never returns host paths', async t => {
  const root = await tempRoot(t, 'mofang-desktop-dir-')
  const selected = join(root, 'customer-files')
  await mkdir(selected)
  await writeFile(join(selected, 'notes.md'), '# 客户资料\n')
  const env = await createHostFixture(t, {
    prefix: 'mofang-desktop-dir-host-',
    start: Date.UTC(2026, 11, 20),
    directoryHost: createNodeDirectoryHost({ root: join(root, 'defaults') }),
  })
  const host = env.open()
  const { rpc, call } = connect(host.dispatch, host.session)
  const current = (aborted = false) => {
    if (!aborted) return { signal: signal(), isCurrent: () => true }
    const controller = new globalThis.AbortController()
    controller.abort()
    return { signal: controller.signal, isCurrent: () => true }
  }

  const identity = readDirectoryIdentity(selected)
  assert.equal(identity?.canonicalPath, selected)
  assert.equal(identity?.displayName, 'customer-files')
  assert.equal(readDirectoryIdentity(join(selected, 'notes.md')), undefined)
  assert.equal(readDirectoryIdentity(join(root, 'missing')), undefined)
  assert.equal(readDirectoryIdentity('relative/path'), undefined)

  let dialogs = 0
  const access = createDirectoryHostAccess({
    invoke: (operation, input, metadata, signal) => rpc.invoke(operation, input, metadata, signal),
    chooseDirectory: async () => { dialogs++; return selected },
  })
  const chosen = await access({ purpose: 'create' }, current())
  assert.equal(chosen.ok, true, JSON.stringify(chosen))
  assert.equal(chosen.data.display_name, 'customer-files')
  assert.equal(typeof chosen.data.grant_id, 'string')
  assert.equal(JSON.stringify(chosen).includes(selected), false)
  assert.equal(dialogs, 1)

  // A bind-purpose grant requires its workspace and stays scoped to that workspace.
  const workspace = await call(createWorkspaceOperation, { name: '绑定空间' }, command('create-bind'))
  assert.equal(workspace.ok, true, JSON.stringify(workspace.error))
  const bindAccess = createDirectoryHostAccess({
    invoke: (operation, input, metadata, signal) => rpc.invoke(operation, input, metadata, signal),
    chooseDirectory: async () => selected,
  })
  const bindGrant = await bindAccess({ purpose: 'bind', workspace_id: workspace.data.workspace_id }, current())
  assert.equal(bindGrant.ok, true, JSON.stringify(bindGrant.error))
  const bound = await call(bindDirectoryOperation, {
    workspace_id: workspace.data.workspace_id, expected_revision: 0, grant_id: bindGrant.data.grant_id,
  }, command('bind-access'))
  assert.equal(bound.ok, true, JSON.stringify(bound.error))
  assert.equal(bound.data.directory.trust, 'untrusted')

  // Cancelling returns null and creates no grant row.
  const before = env.sql(db => db.prepare('SELECT count(*) AS n FROM directory_grants').get().n)
  let cancelDialogs = 0
  const cancelled = createDirectoryHostAccess({
    invoke: (operation, input, metadata, signal) => rpc.invoke(operation, input, metadata, signal),
    chooseDirectory: async () => { cancelDialogs++; return undefined },
  })
  const cancelledResult = await cancelled({ purpose: 'create' }, current())
  assert.equal(cancelledResult.ok, true)
  assert.equal(cancelledResult.data, null)
  assert.equal(cancelDialogs, 1)
  assert.equal(env.sql(db => db.prepare('SELECT count(*) AS n FROM directory_grants').get().n), before)

  // Naked paths, missing scope, stale callers and non-directory selections are rejected without dialogs.
  for (const bad of [
    { purpose: 'create', path: selected },
    { purpose: 'bind' },
    { purpose: 'create', workspace_id: workspace.data.workspace_id },
    { purpose: 'create', canonical_path: selected },
  ]) {
    const rejected = await access(bad, current())
    assert.equal(rejected.ok, false)
    assert.equal(rejected.error.code, 'MALFORMED_REQUEST')
    assert.equal(JSON.stringify(rejected).includes(selected), false)
  }
  assert.equal(dialogs, 1)
  let staleDialogs = 0
  const stale = createDirectoryHostAccess({
    invoke: (operation, input, metadata, signal) => rpc.invoke(operation, input, metadata, signal),
    chooseDirectory: async () => { staleDialogs++; return selected },
  })
  const staleResult = await stale({ purpose: 'create' }, { signal: signal(), isCurrent: () => false })
  assert.equal(staleResult.ok, false)
  assert.equal(staleResult.error.code, 'ACCESS_DENIED')
  assert.equal(staleDialogs, 0)
  const missing = createDirectoryHostAccess({
    invoke: (operation, input, metadata, signal) => rpc.invoke(operation, input, metadata, signal),
    chooseDirectory: async () => join(root, 'missing'),
  })
  const missingResult = await missing({ purpose: 'create' }, current())
  assert.equal(missingResult.ok, false)
  assert.equal(missingResult.error.code, 'DIRECTORY_UNAVAILABLE')
  assert.equal(JSON.stringify(missingResult).includes(root), false)

  // A created grant can be replayed through lookup and consumed by workspace creation.
  const created = await call(createWorkspaceOperation, {
    name: '凭据空间', directory: { grant_id: chosen.data.grant_id },
  }, command('create-grant'))
  assert.equal(created.ok, true, JSON.stringify(created.error))
  const receipt = await call(lookupRequestOperation, { operation: 'workspaces.create', idempotency_key: 'create-grant' })
  assert.deepEqual(receipt.data, { status: 'found', resource: { operation: 'workspaces.create', workspace_id: created.data.workspace_id } })
})

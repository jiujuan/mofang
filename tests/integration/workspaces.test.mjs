import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, URL } from 'node:url'
import { test } from 'node:test'
import { createHostRpc } from '../../apps/desktop/src/main/host-rpc.ts'
import { isTrustedFrame } from '../../apps/desktop/src/main/trusted-frame.ts'
import { createDesktopDispatch } from '../../apps/platform-host/src/desktop-dispatch.ts'
import { createLocalIdentity, createPlatform } from '../../packages/platform-core/dist/index.js'
import { openStorage } from '../../packages/storage/dist/sqlite/index.js'
import {
  createWorkspaceOperation, getCapabilitiesOperation, listWorkspacesOperation, lookupRequestOperation, renameWorkspaceOperation,
} from '../../packages/contracts/dist/public/index.js'

const requireStorage = createRequire(new URL('../../packages/storage/package.json', import.meta.url))
const Database = requireStorage('better-sqlite3')
const migrations = fileURLToPath(new URL('../../apps/platform-host/dist/migrations/', import.meta.url))
const clock = () => 1797210000000
const signal = () => new globalThis.AbortController().signal
const command = key => ({ request_id: randomUUID(), idempotency_key: key })

async function fixture(t) {
  const folder = await mkdtemp(join(tmpdir(), 'mofang-workspaces-'))
  const filename = join(folder, 'test.sqlite')
  const databases = []
  t.after(async () => {
    for (const close of databases.reverse()) close()
    await rm(folder, { recursive: true, force: true })
  })
  function open() {
    const storage = openStorage(filename, migrations)
    databases.push(storage.close)
    const identity = createLocalIdentity({
      read: storage.identity, transaction: storage.transaction, clock, newId: randomUUID, verify: () => true,
    })
    const platform = createPlatform({ isInitialized: storage.isInitialized, workerState: () => 'ready' }, {
      transaction: storage.transaction, clock, newId: randomUUID,
      hash: content => createHash('sha256').update(content).digest('hex'),
    })
    return { storage, identity, platform, dispatch: createDesktopDispatch(platform, identity.authorize, randomUUID) }
  }
  function inspect() {
    const db = new Database(filename)
    db.pragma('foreign_keys = ON')
    databases.push(() => db.close())
    return db
  }
  const host = open()
  const installation = host.identity.prepare()
  const proof = { instanceId: installation.instanceId, credentialRef: randomUUID(),
    publicKey: 'P'.repeat(60), signature: '', pending: true }
  const session = host.identity.authenticate(randomUUID(), proof)
  assert.ok(session)
  return { open, inspect, session, proof, ...host }
}

function connect(dispatch, session, onReply = (rpc, reply) => rpc.receive(reply), timeout) {
  const generation = randomUUID()
  const rpc = createHostRpc(generation, request => {
    void dispatch(request, session, generation).then(reply => onReply(rpc, reply, request))
  }, timeout)
  return { rpc, call: (operation, input, metadata) => rpc.invoke(operation, input, metadata, signal()) }
}

test('workspace IPC persists Chinese names and revisions, deduplicates commands, and pages in stable order', async t => {
  const host = await fixture(t)
  const { call } = connect(host.dispatch, host.session)
  const caps = await call(getCapabilitiesOperation, {})
  assert.deepEqual(caps.data, { schema_version: 1, model_binding_selection: false, event_versions: [] })
  const first = command('create')
  const second = command('create')
  const [created, replay] = await Promise.all([
    call(createWorkspaceOperation, { name: '  产品研究  ' }, first),
    call(createWorkspaceOperation, { name: '产品研究' }, second),
  ])
  assert.equal(created.request_id, first.request_id)
  assert.equal(replay.request_id, second.request_id)
  assert.deepEqual(created.data, replay.data)
  assert.equal(created.data.name, '产品研究')
  const duplicate = await call(createWorkspaceOperation, { name: '产品研究' }, command('create-distinct'))
  const id = created.data.workspace_id
  assert.notEqual(duplicate.data.workspace_id, id)

  const rename = { workspace_id: id, name: '客户访谈', expected_revision: 1 }
  const renamed = await call(renameWorkspaceOperation, rename, command('rename'))
  assert.equal(renamed.data.revision, 2)
  assert.deepEqual((await call(renameWorkspaceOperation, rename, command('rename'))).data, renamed.data)
  assert.equal((await call(renameWorkspaceOperation, { ...rename, name: '另一个名称' }, command('rename'))).error.code, 'KEY_CONFLICT')
  assert.equal((await call(renameWorkspaceOperation, rename, command('stale'))).error.code, 'REVISION_CONFLICT')
  const firstPage = (await call(listWorkspacesOperation, { limit: 1 })).data
  assert.equal(firstPage.items.length, 1)
  assert.equal(firstPage.items[0].is_default, true)
  assert.equal(firstPage.next_cursor, firstPage.items[0].workspace_id)
  const nextPage = (await call(listWorkspacesOperation, { cursor: firstPage.next_cursor })).data
  assert.deepEqual(nextPage.items.map(item => item.workspace_id), [id, duplicate.data.workspace_id].sort())
  assert.ok(nextPage.items.every(item => item.task_count === 0 && item.delivered_count === 0))
  assert.equal(nextPage.next_cursor, null)

  host.storage.close()
  const restarted = host.open()
  const session = restarted.identity.authenticate(randomUUID(), host.proof)
  const resumed = connect(restarted.dispatch, session)
  const listed = (await resumed.call(listWorkspacesOperation, {})).data.items
  assert.equal(listed.filter(item => item.is_default).length, 1)
  assert.equal(listed.find(item => item.workspace_id === id).name, '客户访谈')
  assert.equal(listed.find(item => item.workspace_id === id).revision, 2)
})

test('a lost committed response is recoverable by its original key and reconnect does not resend the write', async t => {
  const host = await fixture(t)
  let writes = 0
  const disconnected = connect(host.dispatch, host.session, (rpc, _reply, request) => {
    assert.equal(request.operation, createWorkspaceOperation.name)
    writes++
    rpc.disconnect()
  })
  const result = await disconnected.call(createWorkspaceOperation, { name: '网络恢复' }, command('recover'))
  assert.equal(result.error.code, 'PLATFORM_UNAVAILABLE')
  assert.equal(result.error.next_action, 'lookup_request')
  assert.equal(disconnected.rpc.pendingCount, 0)
  assert.equal(writes, 1)

  const reconnected = connect(host.dispatch, host.session)
  const lookup = await reconnected.call(lookupRequestOperation, { operation: 'workspaces.create', idempotency_key: 'recover' })
  assert.equal(lookup.data.status, 'found')
  const items = (await reconnected.call(listWorkspacesOperation, {})).data.items
  assert.equal(items.length, 2)
  assert.equal(items[1].workspace_id, lookup.data.resource.workspace_id)
  assert.equal(writes, 1)
})

test('the Host rejects forged ownership, unregistered operations and receipts outside the current resource scope', async t => {
  const host = await fixture(t)
  const db = host.inspect()
  db.exec(`
    INSERT INTO users (id, login_name, display_name, credential_ref, status, created_at)
      VALUES ('other', 'other', 'Other', 'private', 'active', 1);
    INSERT INTO workspaces (id, owner_id, name, created_at, updated_at)
      VALUES ('other-space', 'other', 'other body', 1, 1);
    INSERT INTO requests (id, actor_id, operation, idempotency_key, request_hash, resource_id, receipt_json, accepted_at)
      VALUES ('other-req', 'other', 'workspaces.create', 'other-key', 'hash', 'other-space', '{}', 1);
  `)
  db.prepare(`INSERT INTO requests (id, actor_id, operation, idempotency_key, request_hash, resource_id, receipt_json, accepted_at)
    VALUES ('foreign-reference', ?, 'workspaces.create', 'foreign-reference', 'hash', 'other-space', '{}', 1)`).run(host.session.actorId)
  const { call } = connect(host.dispatch, host.session)
  assert.equal((await call(listWorkspacesOperation, {})).data.items.length, 1)
  assert.equal((await call(listWorkspacesOperation, { cursor: 'other-space' })).error.code, 'INVALID_CURSOR')
  for (const idempotency_key of ['other-key', 'foreign-reference']) {
    assert.deepEqual((await call(lookupRequestOperation, { operation: 'workspaces.create', idempotency_key })).data, { status: 'not_found' })
  }
  assert.equal((await call(lookupRequestOperation, { operation: 'tasks.submit', idempotency_key: 'task' })).error.code, 'CAPABILITY_REQUIRED')
  const generation = randomUUID()
  const envelope = { kind: 'desktop.request', version: 1, id: randomUUID(), generation, request_id: 'attempt' }
  const unknown = await host.dispatch({ ...envelope, operation: 'workspaces.delete', input: {} }, host.session, generation)
  assert.equal(unknown.response.error.code, 'CAPABILITY_REQUIRED')
  const forged = (await host.dispatch({ ...envelope, operation: 'workspaces.create', idempotency_key: 'forged',
    input: { name: 'forged body', owner_id: 'other' } }, host.session, generation)).response
  assert.equal(forged.error.code, 'MALFORMED_REQUEST')
  assert.doesNotMatch(JSON.stringify(forged), /forged body|other body|owner_id/)
  const rename = await call(renameWorkspaceOperation, { workspace_id: 'other-space', name: 'Unauthorized', expected_revision: 1 }, command('foreign'))
  assert.equal(rename.error.code, 'RESOURCE_NOT_FOUND')
  assert.equal(db.prepare("SELECT name FROM workspaces WHERE id = 'other-space'").get().name, 'other body')
  db.exec("DELETE FROM user_roles WHERE role = 'Member'")
  assert.equal((await call(listWorkspacesOperation, {})).error.code, 'SESSION_EXPIRED')
})

test('a request record insertion failure rolls back the workspace and exposes a safe diagnostic', async t => {
  const host = await fixture(t)
  const db = host.inspect()
  db.exec("CREATE TRIGGER reject_receipt BEFORE INSERT ON requests BEGIN SELECT RAISE(ABORT, 'private/test.sqlite stack body'); END")
  const { call } = connect(host.dispatch, host.session)
  const result = await call(createWorkspaceOperation, { name: 'private workspace body' }, command('rollback'))
  assert.equal(result.error.code, 'INTERNAL_ERROR')
  assert.equal(result.trace_id, result.error.diagnostic_id)
  assert.equal(result.error.next_action, 'lookup_request')
  assert.doesNotMatch(JSON.stringify(result), /private|stack|body|sqlite/)
  assert.equal(db.prepare('SELECT count(*) AS n FROM workspaces').get().n, 1)
  assert.equal(db.prepare('SELECT count(*) AS n FROM requests').get().n, 0)
})

test('reply correlation drops stale responses and frees pending entries on invalid output, timeout, and window destruction', async t => {
  const host = await fixture(t)
  let reply
  let delivered
  const transport = connect(host.dispatch, host.session, (_rpc, response) => { reply = response; delivered() }, 150)
  const { rpc, call } = transport
  const received = () => new Promise(resolve => { delivered = resolve })
  let ready = received()
  const response = call(listWorkspacesOperation, {})
  await ready
  assert.equal(rpc.pendingCount, 1)
  rpc.receive({ ...reply, generation: randomUUID() })
  rpc.receive({ ...reply, id: randomUUID() })
  rpc.receive({ ...reply, operation: 'platform.getCapabilities' })
  rpc.receive({ ...reply, response: { ...reply.response, request_id: 'wrong-attempt' } })
  assert.equal(rpc.pendingCount, 1)
  rpc.receive(reply)
  assert.equal((await response).ok, true)
  assert.equal(rpc.pendingCount, 0)

  ready = received()
  const invalid = call(listWorkspacesOperation, {})
  await ready
  rpc.receive({ ...reply, response: { ...reply.response, data: { items: ['invalid'], path: 'private.sqlite' } } })
  const invalidResponse = await invalid
  assert.equal(invalidResponse.error.code, 'INTERNAL_ERROR')
  assert.doesNotMatch(JSON.stringify(invalidResponse), /private.sqlite/)
  assert.equal(rpc.pendingCount, 0)
  const timeout = await call(createWorkspaceOperation, { name: '超时已受理' }, command('timeout'))
  assert.equal(timeout.error.code, 'PLATFORM_TIMEOUT')
  assert.equal(timeout.error.next_action, 'lookup_request')
  rpc.receive(reply)
  assert.equal(rpc.pendingCount, 0)

  const lifetime = new globalThis.AbortController()
  const pending = rpc.invoke(listWorkspacesOperation, {}, undefined, lifetime.signal)
  lifetime.abort()
  assert.equal((await pending).error.code, 'PLATFORM_UNAVAILABLE')
  assert.equal(rpc.pendingCount, 0)
})

test('Main gates registered operations to the allowed URL in its own live main frame', () => {
  const page = 'file:///renderer/index.html'
  const mainFrame = { url: page }
  const contents = { mainFrame, isDestroyed: () => false }
  const event = { sender: contents, senderFrame: mainFrame }
  assert.equal(isTrustedFrame(event, contents, page), true)
  assert.equal(isTrustedFrame({ ...event, sender: { ...contents } }, contents, page), false)
  assert.equal(isTrustedFrame({ ...event, senderFrame: { url: page } }, contents, page), false)
  assert.equal(isTrustedFrame({ ...event, senderFrame: null }, contents, page), false)
  assert.equal(isTrustedFrame(event, contents, page + '#other'), false)
  contents.isDestroyed = () => true
  assert.equal(isTrustedFrame(event, contents, page), false)
})

import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { createHash, randomUUID } from 'node:crypto'
import { readdirSync, rmSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { createHostRpc } from '@mofang/desktop/main/host-rpc'
import { isTrustedFrame } from '@mofang/desktop/main/trusted-frame'
import { createInputUploadAccess } from '@mofang/desktop/main/input-upload'
import { defaultInputRefTtlMs } from '@mofang/platform-core'
import {
  createWorkspaceOperation, getCapabilitiesOperation, listWorkspacesOperation, lookupRequestOperation, renameWorkspaceOperation,
  uploadInputsOperation,
} from '@mofang/contracts/public'
import { createHostFixture } from '../support/host-fixture.mjs'

const clock = () => 1797210000000
const signal = () => new globalThis.AbortController().signal
const command = key => ({ request_id: randomUUID(), idempotency_key: key })

async function fixture(t) {
  const env = await createHostFixture(t, {
    prefix: 'mofang-workspaces-',
    start: 1797210000000,
    probe: { runtime: { status: 'ready', version: '1.10.0' }, gateway: { status: 'ready', routes: [] } },
  })
  const host = env.open()
  return {
    ...env, ...host,
    folder: env.dataRoot,
    inspect: () => env.inspect(),
    open: () => env.open(),
  }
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
  assert.deepEqual(caps.data, { schema_version: 1, model_binding_selection: true, event_versions: [1] })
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
  assert.deepEqual((await call(lookupRequestOperation, { operation: 'tasks.submit', idempotency_key: 'task' })).data, { status: 'not_found' })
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

const b64 = value => Buffer.from(value).toString('base64')
const shaOf = value => createHash('sha256').update(value).digest('hex')

test('inputs.upload stores immutable private objects, binds owner and workspace, and replays by key', async t => {
  const host = await fixture(t)
  const { call } = connect(host.dispatch, host.session)
  const ws = (await call(createWorkspaceOperation, { name: '附件空间' }, command('ws'))).data.workspace_id
  const csv = 'name,score\n甲,90\nMARKER-UNIQUE-91\n'
  const markdown = '# 访谈提纲\n'
  const request = {
    workspace_id: ws,
    files: [
      { name: '  报价单.CSV  ', content_base64: b64(csv) },
      { name: '访谈提纲.md', content_base64: b64(markdown) },
    ],
  }
  const key = command('upload-one')
  const uploaded = await call(uploadInputsOperation, request, key)
  assert.equal(uploaded.ok, true, JSON.stringify(uploaded.error))
  const refs = uploaded.data.input_refs
  assert.equal(refs.length, 2)
  assert.deepEqual(refs.map(ref => [ref.workspace_id, ref.version, ref.name, ref.media_type, ref.size_bytes, ref.sha256]), [
    [ws, 1, '报价单.CSV', 'text/csv', Buffer.byteLength(csv), shaOf(csv)],
    [ws, 1, '访谈提纲.md', 'text/markdown', Buffer.byteLength(markdown), shaOf(markdown)],
  ])
  for (const ref of refs) {
    assert.match(ref.input_id, /^[a-f0-9-]{36}$/)
    assert.equal(ref.expires_at, new Date(clock() + defaultInputRefTtlMs).toISOString())
    assert.equal(Object.hasOwn(ref, 'object_ref'), false)
    assert.equal(Object.hasOwn(ref, 'path'), false)
  }
  // The receipt and persisted metadata never carry attachment bytes or contents.
  assert.doesNotMatch(JSON.stringify(uploaded), /MARKER-UNIQUE-91|name,score|访谈提纲\n/)

  const db = host.inspect()
  const rows = db.prepare('SELECT * FROM input_refs').all()
  assert.equal(rows.length, 2)
  for (const [index, ref] of refs.entries()) {
    const row = rows.find(entry => entry.id === ref.input_id)
    assert.ok(row)
    assert.equal(row.workspace_id, ws)
    assert.equal(row.owner_id, host.session.actorId)
    assert.match(row.object_ref, /^input-[a-f0-9-]{36}$/)
    assert.equal(row.purged_at, null)
    const body = index === 0 ? Buffer.from(csv) : Buffer.from(markdown)
    assert.deepEqual(Buffer.from(host.objects.read(row.object_ref, row.sha256, row.size_bytes)), body)
    assert.throws(() => host.objects.read(row.object_ref, 'b'.repeat(64), row.size_bytes))
  }
  assert.equal(readdirSync(join(host.folder, 'inputs')).length, 2)

  const replay = await call(uploadInputsOperation, request, key)
  assert.equal(replay.ok, true)
  assert.deepEqual(replay.data, uploaded.data)
  assert.equal(db.prepare('SELECT count(*) AS n FROM input_refs').get().n, 2)
  assert.equal(readdirSync(join(host.folder, 'inputs')).length, 2)
  assert.deepEqual((await call(lookupRequestOperation, { operation: 'inputs.upload', idempotency_key: 'upload-one' })).data,
    { status: 'found', resource: { operation: 'inputs.upload', workspace_id: ws } })

  const conflict = await call(uploadInputsOperation, {
    workspace_id: ws, files: [{ name: '另一个.txt', content_base64: b64('other') }],
  }, key)
  assert.equal(conflict.error.code, 'KEY_CONFLICT')

  const duplicate = await call(uploadInputsOperation, {
    workspace_id: ws, files: [{ name: '报价单.csv', content_base64: b64('x') }],
  }, command('upload-duplicate'))
  assert.equal(duplicate.error.code, 'INPUT_NAME_CONFLICT')
  assert.deepEqual(duplicate.error.field_errors, [{ field: 'files[0].name', code: 'duplicate_name' }])

  const foreign = await call(uploadInputsOperation, {
    workspace_id: randomUUID(), files: [{ name: 'foreign.txt', content_base64: b64('x') }],
  }, command('upload-foreign'))
  assert.equal(foreign.error.code, 'RESOURCE_NOT_FOUND')
  assert.equal(db.prepare('SELECT count(*) AS n FROM input_refs').get().n, 2)
  assert.equal(readdirSync(join(host.folder, 'inputs')).length, 2)

  const forged = await call(uploadInputsOperation, {
    workspace_id: ws, files: [{ name: 'ok.txt', content_base64: b64('x'), path: 'C:/secret/host.txt' }],
  }, command('upload-forged'))
  assert.equal(forged.error.code, 'MALFORMED_REQUEST')
  assert.doesNotMatch(JSON.stringify(forged), /secret|host\.txt/)
  assert.equal(db.prepare('SELECT count(*) AS n FROM input_refs').get().n, 2)
})

test('inputs.upload enforces count, byte, type, duplicate and content limits as an atomic batch', async t => {
  const host = await fixture(t)
  const { call } = connect(host.dispatch, host.session)
  const ws = (await call(createWorkspaceOperation, { name: '限制空间' }, command('ws'))).data.workspace_id
  const db = host.inspect()
  const upload = (files, key) => call(uploadInputsOperation, { workspace_id: ws, files }, command(key))
  const assertRejected = async (result, code, fieldErrors) => {
    assert.equal(result.ok, false)
    assert.equal(result.error.code, code)
    if (fieldErrors) assert.deepEqual(result.error.field_errors, fieldErrors)
    assert.equal(db.prepare('SELECT count(*) AS n FROM input_refs').get().n, 0)
    assert.equal(db.prepare('SELECT count(*) AS n FROM requests').get().n, 0)
  }

  const four = Array.from({ length: 4 }, (_, index) => ({ name: `doc-${index}.txt`, content_base64: b64('ok') }))
  const exactlyFour = await upload(four, 'four')
  assert.equal(exactlyFour.ok, true, JSON.stringify(exactlyFour.error))
  assert.equal(exactlyFour.data.input_refs.length, 4)
  db.exec('DELETE FROM input_refs; DELETE FROM requests;')
  for (const entry of readdirSync(join(host.folder, 'inputs'))) rmSync(join(host.folder, 'inputs', entry))
  assert.deepEqual(host.inputs.cleanupInputs(), { purged: [] })

  await assertRejected(await upload(fiveNames('a'), 'too-many'), 'INPUT_TOO_MANY',
    [{ field: 'files', code: 'too_many_files' }])
  await assertRejected(await upload([{ name: 'script.exe', content_base64: b64('MZ') }], 'type'),
    'INPUT_UNSUPPORTED_TYPE', [{ field: 'files[0].name', code: 'unsupported_type' }])
  await assertRejected(await upload([{ name: 'broken.txt', content_base64: '!!!' }], 'base64'),
    'INPUT_INVALID', [{ field: 'files[0].content_base64', code: 'invalid_base64' }])
  await assertRejected(await upload([{ name: '../secret.txt', content_base64: b64('x') }], 'name-path'),
    'INPUT_INVALID', [{ field: 'files[0].name', code: 'invalid_name' }])
  await assertRejected(await upload([{ name: 'C:/secret.txt', content_base64: b64('x') }], 'name-drive'),
    'INPUT_INVALID', [{ field: 'files[0].name', code: 'invalid_name' }])
  await assertRejected(await upload([{ name: 'sk-abcdefgh1234.txt', content_base64: b64('x') }], 'name-secret'),
    'INPUT_INVALID', [{ field: 'files[0].name', code: 'invalid_name' }])
  await assertRejected(await upload([{ name: 'fake.pdf', content_base64: b64('not a pdf') }], 'pdf'),
    'INPUT_INVALID', [{ field: 'files[0].content_base64', code: 'invalid_content' }])
  await assertRejected(await upload([{ name: 'bad.json', content_base64: b64('{not json') }], 'json'),
    'INPUT_INVALID', [{ field: 'files[0].content_base64', code: 'invalid_content' }])

  await assertRejected(await upload([{ name: 'a.txt', content_base64: '' }], 'empty'),
    'INPUT_INVALID', [{ field: 'files[0].content_base64', code: 'empty_file' }])
  assert.deepEqual(readdirSync(join(host.folder, 'inputs')), [])

  const duplicateBatch = await upload([
    { name: 'same.txt', content_base64: b64('a') },
    { name: 'SAME.txt', content_base64: b64('b') },
  ], 'duplicate-batch')
  assert.equal(duplicateBatch.error.code, 'INPUT_NAME_CONFLICT')
  assert.deepEqual(duplicateBatch.error.field_errors, [{ field: 'files[1].name', code: 'duplicate_name' }])
  assert.equal(db.prepare('SELECT count(*) AS n FROM input_refs').get().n, 0)
  assert.deepEqual(readdirSync(join(host.folder, 'inputs')), [])

  const tooLarge = await upload([{ name: 'big.txt', content_base64: Buffer.alloc(1024 * 1024 + 1, 0x61).toString('base64') }], 'big')
  assert.equal(tooLarge.error.code, 'INPUT_TOO_LARGE')
  assert.deepEqual(tooLarge.error.field_errors, [{ field: 'files[0]', code: 'file_too_large' }])
  assert.equal(db.prepare('SELECT count(*) AS n FROM input_refs').get().n, 0)
  assert.deepEqual(readdirSync(join(host.folder, 'inputs')), [])

  const totalLarge = await upload(['t1', 't2', 't3'].map(name =>
    ({ name: name + '.txt', content_base64: Buffer.alloc(700 * 1024, 0x61).toString('base64') })), 'total')
  assert.equal(totalLarge.error.code, 'INPUT_TOO_LARGE')
  assert.deepEqual(totalLarge.error.field_errors, [{ field: 'files', code: 'total_size_exceeded' }])
  assert.equal(db.prepare('SELECT count(*) AS n FROM input_refs').get().n, 0)
  assert.deepEqual(readdirSync(join(host.folder, 'inputs')), [])

  const exact = await upload([{ name: 'exact.txt', content_base64: Buffer.alloc(1024 * 1024, 0x61).toString('base64') }], 'exact')
  assert.equal(exact.ok, true, JSON.stringify(exact.error))
  assert.equal(exact.data.input_refs[0].size_bytes, 1024 * 1024)
  assert.equal(exact.data.input_refs[0].sha256, shaOf(Buffer.alloc(1024 * 1024, 0x61)))
})

test('expired unreferenced input objects are purged while active uploads stay available', async t => {
  const host = await fixture(t)
  const { call } = connect(host.dispatch, host.session)
  const ws = (await call(createWorkspaceOperation, { name: '清理空间' }, command('ws'))).data.workspace_id
  const uploaded = await call(uploadInputsOperation, {
    workspace_id: ws,
    files: [
      { name: 'expiring.txt', content_base64: b64('expire me') },
      { name: 'active.txt', content_base64: b64('keep me') },
    ],
  }, command('cleanup-upload'))
  assert.equal(uploaded.ok, true, JSON.stringify(uploaded.error))
  const [expiring, active] = uploaded.data.input_refs
  const db = host.inspect()
  const objectRefs = Object.fromEntries(db.prepare('SELECT id, object_ref FROM input_refs').all().map(row => [row.id, row.object_ref]))
  db.prepare('UPDATE input_refs SET created_at = ?, expires_at = ? WHERE id = ?')
    .run(clock() - 2000, clock() - 1, expiring.input_id)

  assert.deepEqual(host.inputs.cleanupInputs(), { purged: [expiring.input_id] })
  const rows = db.prepare('SELECT id, purged_at FROM input_refs ORDER BY id').all()
  assert.equal(rows.find(row => row.id === expiring.input_id).purged_at, clock())
  assert.equal(rows.find(row => row.id === active.input_id).purged_at, null)
  const stored = readdirSync(join(host.folder, 'inputs'))
  assert.equal(stored.includes(objectRefs[expiring.input_id]), false)
  assert.equal(stored.includes(objectRefs[active.input_id]), true)
  assert.deepEqual(Buffer.from(host.objects.read(objectRefs[active.input_id], active.sha256, active.size_bytes)),
    Buffer.from('keep me'))
  assert.deepEqual(host.inputs.cleanupInputs(), { purged: [] })
  assert.equal(db.prepare('SELECT count(*) AS n FROM input_refs WHERE purged_at IS NOT NULL').get().n, 1)
})

function fiveNames(content) {
  return Array.from({ length: 5 }, (_, index) => ({ name: `extra-${index}.txt`, content_base64: b64(content + index) }))
}

test('desktop file picker sends bounded bytes without leaking host paths or bypassing upload limits', async t => {
  const host = await fixture(t)
  const { rpc, call } = connect(host.dispatch, host.session)
  const ws = (await call(createWorkspaceOperation, { name: '选择附件空间' }, command('ws'))).data.workspace_id
  const picked = join(host.folder, 'picked')
  await mkdir(picked, { recursive: true })
  const smallPath = join(picked, 'sales.csv')
  await writeFile(smallPath, 'a,b\n1,2\n')
  const bigPath = join(picked, 'big.txt')
  await writeFile(bigPath, Buffer.alloc(1024 * 1024 + 1, 0x61))
  const access = createInputUploadAccess({
    invoke: (operation, input, metadata, signal) => rpc.invoke(operation, input, metadata, signal),
    chooseFiles: async () => [smallPath],
  })
  const current = () => ({ signal: signal(), isCurrent: () => true })

  const uploaded = await access({ workspace_id: ws }, current())
  assert.equal(uploaded.ok, true, JSON.stringify(uploaded))
  assert.equal(uploaded.data.length, 1)
  assert.deepEqual({
    name: uploaded.data[0].name, media_type: uploaded.data[0].media_type,
    size_bytes: uploaded.data[0].size_bytes, sha256: uploaded.data[0].sha256, version: uploaded.data[0].version,
  }, { name: 'sales.csv', media_type: 'text/csv', size_bytes: 8, sha256: shaOf('a,b\n1,2\n'), version: 1 })
  assert.equal(JSON.stringify(uploaded).includes(picked), false)

  const cancelled = createInputUploadAccess({
    invoke: (operation, input, metadata, signal) => rpc.invoke(operation, input, metadata, signal),
    chooseFiles: async () => [],
  })
  const cancelledResult = await cancelled({ workspace_id: ws }, current())
  assert.equal(cancelledResult.ok, true)
  assert.deepEqual(cancelledResult.data, [])

  const bigAccess = createInputUploadAccess({
    invoke: (operation, input, metadata, signal) => rpc.invoke(operation, input, metadata, signal),
    chooseFiles: async () => [bigPath],
  })
  const bigResult = await bigAccess({ workspace_id: ws }, current())
  assert.equal(bigResult.ok, false)
  assert.equal(bigResult.error.code, 'INPUT_TOO_LARGE')
  assert.deepEqual(bigResult.error.field_errors, [{ field: 'files[0]', code: 'file_too_large' }])

  const manyAccess = createInputUploadAccess({
    invoke: (operation, input, metadata, signal) => rpc.invoke(operation, input, metadata, signal),
    chooseFiles: async () => Array.from({ length: 5 }, () => smallPath),
  })
  assert.equal((await manyAccess({ workspace_id: ws }, current())).error.code, 'INPUT_TOO_MANY')

  const forged = await access({ workspace_id: ws, path: smallPath }, current())
  assert.equal(forged.error.code, 'MALFORMED_REQUEST')
  assert.equal(JSON.stringify(forged).includes(picked), false)
  const stale = await access({ workspace_id: ws }, { signal: signal(), isCurrent: () => false })
  assert.equal(stale.error.code, 'ACCESS_DENIED')
  let dialogs = 0
  const staleDialog = createInputUploadAccess({
    invoke: (operation, input, metadata, signal) => rpc.invoke(operation, input, metadata, signal),
    chooseFiles: async () => { dialogs++; return [smallPath] },
  })
  assert.equal((await staleDialog({ workspace_id: ws }, { signal: signal(), isCurrent: () => false })).error.code, 'ACCESS_DENIED')
  assert.equal(dialogs, 0)
})

test('workspace reads project current-device directory bindings and omit the field for unbound rows', async t => {
  const env = await createHostFixture(t, {
    prefix: 'mofang-workspaces-',
    start: 1797210000000,
    probe: { runtime: { status: 'ready', version: '1.10.0' }, gateway: { status: 'ready', routes: [] } },
  })
  // A stub host keeps probes available so trust projections stay stable in this read-focused test.
  const stubHost = {
    inspect: path => ({ status: 'available', identity: { canonicalPath: path, displayName: path.split('/').at(-1), volumeId: 'vol', objectId: path } }),
    ensureDefault: (workspaceId, _ownerId, displayName) => ({
      status: 'available',
      identity: { canonicalPath: `stub://${workspaceId}`, displayName, volumeId: 'vol', objectId: `stub://${workspaceId}` },
    }),
  }
  const host = env.open({ directoryHost: stubHost })
  const { call } = connect(host.dispatch, host.session)
  const created = await call(createWorkspaceOperation, { name: '目录空间' }, command('create-dir'))
  assert.equal(created.ok, true, JSON.stringify(created.error))
  const id = created.data.workspace_id
  // No binding exists yet: the directory projection stays absent and no host path leaks.
  assert.equal(created.data.directory, undefined)
  assert.equal(JSON.stringify(created.data).includes('canonical_path'), false)

  const db = env.inspect()
  const sentinelPath = 'C:/private-host-folder/secret-project'
  db.prepare(`INSERT INTO workspace_directory_versions
    (id, workspace_id, owner_id, device_id, kind, canonical_path, display_name, directory_identity, created_at)
    VALUES ('D-bound', ?, ?, 'local', 'selected', ?, '客户资料', 'v1:vol:C:/private-host-folder/secret-project', 1)`)
    .run(id, host.session.actorId, sentinelPath)
  db.prepare(`INSERT INTO workspace_directory_authorizations
    (directory_version_id, trust_state, trust_revision, availability, updated_at)
    VALUES ('D-bound', 'trusted', 1, 'available', 1)`).run()
  db.prepare(`INSERT INTO workspace_directories
    (workspace_id, owner_id, device_id, current_directory_version_id, isolation_policy, revision, created_at, updated_at)
    VALUES (?, ?, 'local', 'D-bound', 'serial', 3, 1, 1)`).run(id, host.session.actorId)
  // A workspace created before directory binding existed has no row and must still be readable.
  db.prepare(`INSERT INTO workspaces (id, owner_id, name, is_default, created_at, updated_at)
    VALUES ('W-legacy', ?, '旧空间', 0, 2, 2)`).run(host.session.actorId)

  const listed = (await call(listWorkspacesOperation, {})).data.items
  const bound = listed.find(item => item.workspace_id === id)
  assert.deepEqual(bound.directory, {
    directory_id: 'D-bound',
    display_name: '客户资料',
    kind: 'selected',
    trust: 'trusted',
    isolation_policy: 'serial',
    resolved_mode: 'staging',
    revision: 3,
  })
  const legacy = listed.find(item => item.workspace_id === 'W-legacy')
  assert.equal(legacy.directory, undefined)
  const serialized = JSON.stringify(listed)
  assert.equal(serialized.includes(sentinelPath), false)
  assert.equal(serialized.includes('canonical_path'), false)
  assert.equal(serialized.includes('work_root'), false)
  assert.equal(serialized.includes('fingerprint'), false)

  const renamed = await call(renameWorkspaceOperation, {
    workspace_id: id, name: '目录空间改名', expected_revision: created.data.revision,
  }, command('rename-dir'))
  assert.equal(renamed.ok, true, JSON.stringify(renamed.error))
  assert.deepEqual(renamed.data.directory, bound.directory)
  assert.equal(JSON.stringify(renamed.data).includes(sentinelPath), false)

  // Requesting the managed default directory initializes a trusted platform-managed binding at creation time.
  const withDirectory = await call(createWorkspaceOperation, {
    name: '待启用目录', directory: { mode: 'default' },
  }, command('create-with-directory'))
  assert.equal(withDirectory.ok, true, JSON.stringify(withDirectory.error))
  assert.equal(withDirectory.data.directory.kind, 'default')
  assert.equal(withDirectory.data.directory.trust, 'trusted')
  assert.equal(withDirectory.data.directory.revision, 1)
  assert.equal(db.prepare("SELECT count(*) AS n FROM workspaces WHERE name = '待启用目录'").get().n, 1)
})

test('archive cancels queued tasks, keeps running work and blocks new tasks until restored', async t => {
  const host = await fixture(t)
  host.setProbe({ runtime: { status: 'ready', version: '1.10.0' },
    gateway: { status: 'ready', routes: [{ route: 'agnes-cn/agnes-2.5-flash', routing: 'exact' }] } })
  const db = host.inspect()
  const { call } = connect(host.dispatch, host.session)
  const count = table => db.prepare('SELECT count(*) AS n FROM ' + table).get().n
  const created = await call(createWorkspaceOperation, { name: '归档空间' }, command('archive-ws'))
  assert.equal(created.ok, true, JSON.stringify(created.error))
  assert.equal(created.data.archived_at, null)
  const workspaceId = created.data.workspace_id
  const summary = await host.catalog.getAgentRunSummary(host.session, { agent_id: 'pi' })
  const submitInput = goal => ({
    workspace_id: workspaceId, agent_id: 'pi', expected_agent_version_id: summary.agent_version_id,
    model_binding_id: summary.model_candidates[0].model_binding_id, goal, input_refs: [],
  })

  const running = await host.tasks.submitTask(host.session, submitInput('运行中的任务'), command('running-task'))
  await host.execution.tick(host.session)
  assert.equal(host.starts.length, 1)
  const runningState = host.tasks.getTask(host.session, { task_id: running.task_id }).execution_state
  assert.notEqual(runningState, 'Queued')
  const queued = await host.tasks.submitTask(host.session, submitInput('排队中的任务'), command('queued-task'))
  assert.equal(host.tasks.getTask(host.session, { task_id: queued.task_id }).execution_state, 'Queued')
  assert.equal(host.starts.length, 1)

  const archiveInput = { workspace_id: workspaceId, expected_revision: created.data.revision }
  const archived = await host.call('workspaces.archive', archiveInput, command('archive-1'))
  assert.equal(archived.ok, true, JSON.stringify(archived.error))
  assert.equal(typeof archived.data.archived_at, 'string')
  assert.equal(archived.data.revision, created.data.revision + 1)
  const replay = await host.call('workspaces.archive', archiveInput, command('archive-1'))
  assert.equal(replay.ok, true, JSON.stringify(replay.error))
  assert.equal(replay.data.revision, archived.data.revision)
  const keyConflict = await host.call('workspaces.archive',
    { ...archiveInput, expected_revision: 99 }, command('archive-1'))
  assert.equal(keyConflict.error.code, 'KEY_CONFLICT')

  // 只有排队中的执行被取消；运行中的执行保留 Worker 命令并照常完成。
  assert.equal(host.tasks.getTask(host.session, { task_id: queued.task_id }).execution_state, 'Cancelled')
  assert.equal(host.tasks.getTask(host.session, { task_id: running.task_id }).execution_state, runningState)
  assert.equal(host.starts.length, 1)
  const listed = (await call(listWorkspacesOperation, {})).data.items
  assert.equal(listed.find(item => item.workspace_id === workspaceId).archived_at, archived.data.archived_at)
  const workerCommand = host.starts.at(-1)
  const report = { kind: 'worker.report', version: 1, generation: workerCommand.generation,
    command_id: workerCommand.command_id, execution_id: workerCommand.execution_id, revision: workerCommand.revision,
    source_key: 'archive-finish', occurred_at: new Date(host.now()).toISOString(), run: { state: 'finished', evidence: {
      outcome: 'normal', evidence: 'settled_with_final_answer',
      actual_route: summary.model_candidates[0].selection.route, candidate_text: '# 归档前开始的任务\n',
    } } }
  host.execution.receive(report)
  host.delivery.finishPending()
  const finished = host.tasks.getTask(host.session, { task_id: running.task_id })
  assert.equal(finished.task_result, 'delivered')
  assert.equal(finished.execution_state, 'Succeeded')

  // 归档空间的历史事件、交付清单与有效期内文件仍然可读。
  assert.ok(host.tasks.listSessionEvents(host.session, { session_id: running.session_id }).frames.length > 0)
  const deliveries = host.delivery.listDeliveries(host.session, { task_id: running.task_id })
  assert.equal(deliveries.items[0].status, 'verified')
  const artifact = deliveries.items[0].artifacts[0]
  assert.equal(artifact.availability, 'available')
  assert.equal(host.delivery.readArtifact(host.session, artifact.artifact_id).text, '# 归档前开始的任务\n')

  // 归档空间拒绝新建任务与续聊新轮，且零写入。
  const tables = ['requests', 'tasks', 'turns', 'executions']
  const beforeSubmit = tables.map(count)
  const blockedSubmit = await host.call('tasks.submit', submitInput('归档后新建'), command('blocked-submit'))
  assert.equal(blockedSubmit.error.code, 'WORKSPACE_ARCHIVED')
  assert.deepEqual(tables.map(count), beforeSubmit)
  const current = host.tasks.getTask(host.session, { task_id: running.task_id })
  const beforeContinue = tables.map(count)
  const blockedContinue = await host.call('tasks.continue', {
    task_id: current.task_id, session_id: current.session_id, expected_turn_id: current.turn_id,
    message: '归档后续聊', input_refs: [],
  }, command('blocked-continue'))
  assert.equal(blockedContinue.error.code, 'WORKSPACE_ARCHIVED')
  assert.deepEqual(tables.map(count), beforeContinue)

  const staleRestore = await host.call('workspaces.restore',
    { workspace_id: workspaceId, expected_revision: created.data.revision }, command('restore-stale'))
  assert.equal(staleRestore.error.code, 'REVISION_CONFLICT')
  const restored = await host.call('workspaces.restore',
    { workspace_id: workspaceId, expected_revision: archived.data.revision }, command('restore-1'))
  assert.equal(restored.ok, true, JSON.stringify(restored.error))
  assert.equal(restored.data.archived_at, null)
  assert.equal(restored.data.revision, archived.data.revision + 1)
  const afterRestore = await host.call('tasks.submit', submitInput('恢复后新建'), command('restored-submit'))
  assert.equal(afterRestore.ok, true, JSON.stringify(afterRestore.error))
  assert.equal(afterRestore.data.execution_state, 'Queued')

  // 同一修订号的并发归档只允许一个成功，另一个由修订号 CAS 拒绝。
  const raceRevision = restored.data.revision
  const raceInput = { workspace_id: workspaceId, expected_revision: raceRevision }
  const results = await Promise.all([
    host.call('workspaces.archive', raceInput, command('race-a')),
    host.call('workspaces.archive', raceInput, command('race-b')),
  ])
  const winners = results.filter(result => result.ok)
  const losers = results.filter(result => !result.ok)
  assert.equal(winners.length, 1)
  assert.equal(losers.length, 1)
  assert.ok(['REVISION_CONFLICT', 'WORKSPACE_STATE_CONFLICT'].includes(losers[0].error.code))
  assert.equal(winners[0].data.revision, raceRevision + 1)
})

test('archive and restore reject foreign workspaces without writing', async t => {
  const host = await fixture(t)
  const db = host.inspect()
  db.exec("INSERT INTO users (id, login_name, display_name, credential_ref, status, created_at) VALUES ('other', 'other', 'Other', 'private', 'active', 1)")
  db.prepare("INSERT INTO workspaces (id, owner_id, name, created_at, updated_at) VALUES ('other-space', 'other', 'other', 1, 1)").run()
  const before = db.prepare('SELECT revision, archived_at FROM workspaces WHERE id = ?').get('other-space')
  assert.equal(db.prepare('SELECT count(*) AS n FROM requests').get().n, 0)
  for (const [operation, key] of [['workspaces.archive', 'foreign-archive'], ['workspaces.restore', 'foreign-restore']]) {
    const result = await host.call(operation, { workspace_id: 'other-space', expected_revision: 1 }, command(key))
    assert.equal(result.ok, false)
    assert.equal(result.error.code, 'RESOURCE_NOT_FOUND')
  }
  assert.deepEqual(db.prepare('SELECT revision, archived_at FROM workspaces WHERE id = ?').get('other-space'), before)
  assert.equal(db.prepare('SELECT count(*) AS n FROM requests').get().n, 0)
})

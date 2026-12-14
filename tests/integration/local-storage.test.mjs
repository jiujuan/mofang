import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { createPublicKey, randomUUID, verify } from 'node:crypto'
import { once } from 'node:events'
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, URL } from 'node:url'
import { test } from 'node:test'
import { Worker } from 'node:worker_threads'
import { answerLocalChallenge } from '../../apps/desktop/src/main/local-credential.ts'
import { localProofPayload } from '../../packages/contracts/dist/internal/index.js'
import { createLocalIdentity } from '../../packages/platform-core/dist/index.js'
import { openStorage } from '../../packages/storage/dist/sqlite/index.js'

const requireStorage = createRequire(new URL('../../packages/storage/package.json', import.meta.url))
const Database = requireStorage('better-sqlite3')
const migrations = fileURLToPath(new URL('../../apps/platform-host/dist/migrations/', import.meta.url))
const now = 1797210000000

async function profile(t) {
  const folder = await mkdtemp(join(tmpdir(), 'mofang-local-storage-'))
  const filename = join(folder, 'mofang.sqlite')
  const cleanups = []
  const cleanup = callback => cleanups.push(callback)
  t.after(async () => {
    for (const dispose of cleanups.reverse()) await dispose()
    await rm(folder, { recursive: true, force: true })
  })
  return {
    folder, filename, credential: join(folder, 'local-credential.bin'), cleanup,
    setup: (path = filename) => setup(cleanup, path),
    connect: (path = filename) => connect(cleanup, path),
  }
}

function setup(cleanup, filename) {
  const storage = openStorage(filename, migrations)
  cleanup(storage.close)
  return {
    storage,
    identity: createLocalIdentity({
      read: storage.identity, transaction: storage.transaction, clock: () => now, newId: randomUUID,
      verify(id, proof) {
        const key = createPublicKey({ key: Buffer.from(proof.publicKey, 'base64'), format: 'der', type: 'spki' })
        return verify(null, Buffer.from(localProofPayload(id, proof)), key, Buffer.from(proof.signature, 'base64'))
      },
    }),
  }
}

function connect(cleanup, filename) {
  const db = new Database(filename)
  db.pragma('foreign_keys = ON')
  cleanup(() => db.close())
  return db
}

// Keep temporary credentials opaque to disk while injecting a deterministic protection service.
function protection() {
  const records = new Map()
  return {
    available: async () => true,
    async encrypt(plaintext) {
      const token = randomUUID()
      records.set(token, plaintext)
      return Buffer.from(token)
    },
    async decrypt(ciphertext) {
      const result = records.get(ciphertext.toString())
      if (!result) throw new Error('Cannot decrypt test credential')
      return { result, shouldReEncrypt: false }
    },
  }
}

const challenge = installation => ({ kind: 'local.challenge', version: 1, id: randomUUID(), installation })
const count = (db, table) => db.prepare('SELECT count(*) AS n FROM ' + table).get().n

test('upgrades a 0000-only database and recovers pending credentials across both commit boundaries', async t => {
  const { folder, filename, credential, setup, connect } = await profile(t)
  const legacyMigrations = join(folder, 'legacy')
  await mkdir(join(legacyMigrations, 'meta'), { recursive: true })
  const journal = JSON.parse(await readFile(join(migrations, 'meta', '_journal.json'), 'utf8'))
  await writeFile(join(legacyMigrations, 'meta', '_journal.json'), JSON.stringify({ ...journal, entries: journal.entries.slice(0, 1) }))
  await copyFile(join(migrations, '0000_identity.sql'), join(legacyMigrations, '0000_identity.sql'))
  openStorage(filename, legacyMigrations).close()

  const vault = protection()
  const first = setup()
  const installation = first.identity.prepare()
  const pending = await answerLocalChallenge(credential, challenge(installation), vault)
  assert.equal(pending.request.proof.pending, true)
  first.storage.close()

  const second = setup()
  assert.deepEqual(second.identity.prepare(), installation)
  const retry = challenge(second.identity.prepare())
  const recovered = await answerLocalChallenge(credential, retry, vault)
  assert.equal(recovered.request.proof.credentialRef, pending.request.proof.credentialRef)
  assert.equal(second.identity.authenticate(retry.id, pending.request.proof), null, 'Old signatures cannot be replayed')
  const session = second.identity.authenticate(retry.id, recovered.request.proof)
  assert.ok(session)
  second.storage.close()

  const third = setup()
  const resume = challenge(third.identity.prepare())
  assert.equal(resume.installation.bound, true)
  const acknowledged = await answerLocalChallenge(credential, resume, vault)
  assert.equal(acknowledged.request.proof.pending, true)
  assert.deepEqual(third.identity.authenticate(resume.id, acknowledged.request.proof), session)
  await acknowledged.confirm()
  const confirmed = challenge(third.identity.prepare())
  const loaded = await answerLocalChallenge(credential, confirmed, vault)
  assert.equal(loaded.request.proof.pending, false)
  assert.deepEqual(third.identity.authenticate(confirmed.id, loaded.request.proof), session)
  assert.deepEqual(third.identity.authorize(session, 'Admin'), { actorId: session.actorId, instanceId: session.instanceId })
  assert.equal(third.storage.workspaces.findDefault(session.actorId)?.name, '默认空间')

  const db = connect()
  for (const table of ['users', 'platform_state', 'local_identity', 'workspaces']) assert.equal(count(db, table), 1)
  assert.equal(count(db, 'user_roles'), 2)
  assert.equal(count(db, '__drizzle_migrations'), 2)
  const tables = db.pragma('table_list').filter(table => table.schema === 'main' && !table.name.startsWith('sqlite_') &&
    table.name !== '__drizzle_migrations')
  assert.equal(tables.length, 21)
  assert.ok(tables.every(table => table.strict === 1))
  assert.deepEqual(db.pragma('foreign_key_check'), [])
})

test('two SQLite writers racing to initialize can bind only one credential', { timeout: 10000 }, async t => {
  const { filename, cleanup, connect } = await profile(t)
  openStorage(filename, migrations).close()
  const gate = new Int32Array(new SharedArrayBuffer(4))
  const source = [
    "const { parentPort, workerData } = require('node:worker_threads')",
    "const { randomUUID, generateKeyPairSync } = require('node:crypto')",
    ';(async () => {',
    '  const { openStorage } = await import(workerData.storageModule)',
    '  const { createLocalIdentity } = await import(workerData.coreModule)',
    '  const storage = openStorage(workerData.filename, workerData.migrations)',
    '  const identity = createLocalIdentity({ read: storage.identity, transaction: storage.transaction,',
    '    clock: Date.now, newId: randomUUID, verify: () => true })',
    "  const { publicKey } = generateKeyPairSync('ed25519')",
    "  parentPort.postMessage('ready')",
    '  Atomics.wait(workerData.gate, 0, 0)',
    '  const installation = identity.prepare()',
    '  const session = identity.authenticate(randomUUID(), {',
    '    instanceId: installation.instanceId, credentialRef: randomUUID(), pending: true,',
    "    publicKey: publicKey.export({ type: 'spki', format: 'der' }).toString('base64'), signature: '' })",
    '  storage.close()',
    '  parentPort.postMessage({ installation, session })',
    '})()',
  ].join('\n')
  const workerData = {
    filename, migrations, gate,
    storageModule: new URL('../../packages/storage/dist/sqlite/index.js', import.meta.url).href,
    coreModule: new URL('../../packages/platform-core/dist/index.js', import.meta.url).href,
  }
  const writers = [new Worker(source, { eval: true, workerData }), new Worker(source, { eval: true, workerData })]
  cleanup(() => Promise.all(writers.map(writer => writer.terminate())))
  await Promise.all(writers.map(writer => once(writer, 'message')))
  const replies = Promise.all(writers.map(writer => once(writer, 'message')))
  Atomics.store(gate, 0, 1)
  Atomics.notify(gate, 0)
  const [[left], [right]] = await replies
  assert.equal(left.installation.instanceId, right.installation.instanceId)
  assert.equal([left, right].filter(reply => reply.session).length, 1)
  const db = connect()
  assert.equal(count(db, 'users'), 1)
  assert.equal(count(db, 'workspaces'), 1)
  assert.equal(count(db, 'user_roles'), 2)
})

test('a failure creating the default workspace rolls back binding and async writers lose their context', async t => {
  const { credential, setup, connect } = await profile(t)
  const { storage, identity } = setup()
  const db = connect()
  const nonce = challenge(identity.prepare())
  const { request } = await answerLocalChallenge(credential, nonce, protection())
  db.exec("CREATE TRIGGER reject_default BEFORE INSERT ON workspaces BEGIN SELECT RAISE(ABORT, 'injected failure'); END")
  assert.throws(() => identity.authenticate(nonce.id, request.proof), /injected failure/)
  for (const table of ['users', 'user_roles', 'platform_state', 'workspaces']) assert.equal(count(db, table), 0)
  assert.deepEqual(identity.prepare(), nonce.installation)

  let context
  assert.throws(() => storage.transaction(async transaction => {
    context = transaction
    await Promise.resolve()
    transaction.identity.account()
  }), /must be synchronous/)
  assert.throws(() => context.identity.account(), /context expired/)

  db.exec('DROP TRIGGER reject_default')
  assert.ok(identity.authenticate(nonce.id, request.proof))
  assert.equal(count(db, 'workspaces'), 1)
})

test('cannot claim a legacy account or use an unavailable, corrupt, or foreign credential', async t => {
  const { filename, credential, setup, connect } = await profile(t)
  const storage = openStorage(filename, migrations)
  storage.close()
  const db = connect()
  db.exec("INSERT INTO users (id,login_name,display_name,credential_ref,status,created_at) VALUES ('legacy','legacy','Legacy','external','active',1)")
  db.exec("INSERT INTO platform_state (singleton,instance_id,first_admin_id,initialized_at) VALUES (1,'old','legacy',1)")
  const legacy = setup()
  assert.equal(legacy.identity.prepare(), null)
  assert.equal(count(db, 'users'), 1)
  assert.equal(count(db, 'local_identity'), 0)

  const fresh = setup(filename + '-fresh')
  const nonce = challenge(fresh.identity.prepare())
  const vault = protection()
  await assert.rejects(() => answerLocalChallenge(credential, nonce, { ...vault, available: async () => false }), /unavailable/)
  await assert.rejects(() => readFile(credential), { code: 'ENOENT' })
  const foreign = challenge({ instanceId: randomUUID(), bound: false })
  const unrelated = await answerLocalChallenge(credential, foreign, vault)
  await assert.rejects(() => answerLocalChallenge(credential, nonce, vault), /does not match/)
  assert.equal(fresh.identity.authenticate(foreign.id, unrelated.request.proof), null)
  await writeFile(credential, 'invalid test ciphertext')
  await assert.rejects(() => answerLocalChallenge(credential, nonce, vault), /Cannot decrypt/)
  assert.equal((await readFile(credential, 'utf8')), 'invalid test ciphertext')
  assert.equal(fresh.storage.isInitialized(), false)
})

test('bound accounts reject a mismatched key and recheck role, auth version, epoch, and disabled status', async t => {
  const { credential, setup, connect } = await profile(t)
  const { identity } = setup()
  const db = connect()
  const initial = challenge(identity.prepare())
  const vault = protection()
  const bound = await answerLocalChallenge(credential, initial, vault)
  const session = identity.authenticate(initial.id, bound.request.proof)
  assert.ok(session)
  await bound.confirm()

  const next = challenge(identity.prepare())
  const other = await answerLocalChallenge(credential + '.other', challenge(initial.installation), vault)
  assert.equal(identity.authenticate(other.request.id, other.request.proof), null)
  const resume = await answerLocalChallenge(credential, next, vault)
  db.exec("DELETE FROM user_roles WHERE role = 'Admin'")
  assert.ok(identity.authorize(session))
  assert.equal(identity.authorize(session, 'Admin'), null)
  db.exec("DELETE FROM user_roles WHERE role = 'Member'")
  assert.equal(identity.authorize(session), null)
  db.exec("INSERT INTO user_roles SELECT id, 'Member', id, 1 FROM users")

  db.exec('UPDATE users SET auth_version = auth_version + 1')
  assert.equal(identity.authorize(session), null)
  const updated = identity.authenticate(next.id, resume.request.proof)
  assert.ok(updated)
  db.exec('UPDATE platform_state SET security_epoch = security_epoch + 1')
  assert.equal(identity.authorize(updated), null)
  const afterEpoch = identity.authenticate(next.id, resume.request.proof)
  assert.ok(afterEpoch)
  db.exec("UPDATE users SET status = 'disabled'")
  assert.equal(identity.authorize(afterEpoch), null)
  assert.equal(identity.authenticate(next.id, resume.request.proof), null)
  assert.equal(count(db, 'workspaces'), 1)
})

test('opening a database with stored foreign key violations fails before serving reads', async t => {
  const { filename, connect } = await profile(t)
  openStorage(filename, migrations).close()
  const db = connect()
  db.pragma('foreign_keys = OFF')
  db.exec("INSERT INTO workspaces (id, owner_id, name, created_at, updated_at) VALUES ('orphan', 'missing', 'Orphan', 1, 1)")
  assert.throws(() => openStorage(filename, migrations), /foreign key check failed/)
  assert.equal(count(db, 'workspaces'), 1)
  db.exec("DELETE FROM workspaces WHERE id = 'orphan'")
  openStorage(filename, migrations).close()
})

test('a failed migration rolls back its DDL and leaves the database available for retry', async t => {
  const { folder, filename, connect } = await profile(t)
  openStorage(filename, migrations).close()
  const invalidMigrations = join(folder, 'invalid-migrations')
  await mkdir(join(invalidMigrations, 'meta'), { recursive: true })
  const journal = JSON.parse(await readFile(join(migrations, 'meta', '_journal.json'), 'utf8'))
  for (const { tag } of journal.entries) {
    await copyFile(join(migrations, tag + '.sql'), join(invalidMigrations, tag + '.sql'))
  }
  const last = journal.entries.at(-1)
  journal.entries.push({ ...last, idx: last.idx + 1, when: last.when + 1, tag: '0002_invalid' })
  await writeFile(join(invalidMigrations, 'meta', '_journal.json'), JSON.stringify(journal))
  await writeFile(join(invalidMigrations, '0002_invalid.sql'), 'CREATE TABLE injected (id TEXT);\n' +
    '--> statement-breakpoint\nINSERT INTO missing_table (id) VALUES (1);')
  assert.throws(() => openStorage(filename, invalidMigrations), /missing_table/)
  const db = connect()
  assert.equal(count(db, '__drizzle_migrations'), 2)
  assert.equal(db.prepare("SELECT name FROM sqlite_schema WHERE name = 'injected'").get(), undefined)
  openStorage(filename, migrations).close()
})

test('business tables enforce ownership, scheduling, deduplication, and delivery provenance', async t => {
  const { setup, connect, credential } = await profile(t)
  const { identity, storage } = setup()
  const nonce = challenge(identity.prepare())
  const { request } = await answerLocalChallenge(credential, nonce, protection())
  const { actorId } = identity.authenticate(nonce.id, request.proof)
  const workspaceId = storage.workspaces.findDefault(actorId).id
  const db = connect()
  const foreignKey = { code: 'SQLITE_CONSTRAINT_FOREIGNKEY' }
  const unique = { code: 'SQLITE_CONSTRAINT_UNIQUE' }

  db.exec(`
    INSERT INTO users (id, login_name, display_name, credential_ref, status, created_at)
      VALUES ('other', 'other', 'Other', 'other-credential', 'active', 1);
    INSERT INTO workspaces (id, owner_id, name, created_at, updated_at) VALUES ('other-space', 'other', 'Other', 1, 1);
  `)
  const publishAgent = db.prepare('INSERT INTO agents (id, owner_id, status, created_at) VALUES (?, ?, ?, 1)')
  publishAgent.run('agent', actorId, 'draft')
  publishAgent.run('other-agent', 'other', 'draft')
  db.prepare(`INSERT INTO agent_versions
    (id, agent_id, version_no, name, spec_json, delivery_spec_json, digest, published_by, published_at)
    VALUES ('version', 'agent', 1, 'Agent', '{}', '{}', 'digest', ?, 1)`).run(actorId)
  const activate = db.prepare("UPDATE agents SET status = 'active', current_version_id = 'version' WHERE id = ?")
  assert.throws(() => activate.run('other-agent'), foreignKey)
  activate.run('agent')

  const addWorkspace = db.prepare("INSERT INTO workspaces (id, owner_id, name, is_default, created_at, updated_at) VALUES ('duplicate', ?, 'Default', 1, 1, 1)")
  assert.throws(() => addWorkspace.run(actorId), unique)
  const addRequest = db.prepare(`INSERT INTO requests
    (id, actor_id, operation, idempotency_key, request_hash, resource_id, receipt_json, accepted_at)
    VALUES (?, ?, 'tasks.submit', ?, 'hash', ?, '{}', 1)`)
  addRequest.run('request-1', actorId, 'intent-1', 'task-1')
  addRequest.run('request-2', actorId, 'intent-2', 'task-2')
  addRequest.run('other-request', 'other', 'intent-1', 'other-task')
  assert.throws(() => addRequest.run('duplicate', actorId, 'intent-1', 'task'), unique)
  const addTask = db.prepare(`INSERT INTO tasks (id, request_id, owner_id, workspace_id, agent_version_id, goal,
    diagnostic_id, accepted_at, updated_at) VALUES (?, ?, ?, ?, 'version', 'Goal', ?, 1, 1)`)
  assert.throws(() => addTask.run('invalid', 'request-1', actorId, 'other-space', 'diag'), foreignKey)
  assert.throws(() => addTask.run('invalid', 'other-request', actorId, workspaceId, 'diag'), foreignKey)
  addTask.run('task-1', 'request-1', actorId, workspaceId, 'diag-1')
  addTask.run('task-2', 'request-2', actorId, workspaceId, 'diag-2')
  db.exec(`INSERT INTO sessions (id, task_id, created_at) VALUES ('session-1', 'task-1', 1), ('session-2', 'task-2', 1)`)

  const addExecution = db.prepare('INSERT INTO executions (id, task_id, session_id, state, created_at) VALUES (?, ?, ?, ?, 1)')
  addExecution.run('execution-1', 'task-1', 'session-1', 'Running')
  assert.throws(() => addExecution.run('duplicate', 'task-1', 'session-1', 'Queued'), unique)
  assert.throws(() => addExecution.run('invalid', 'task-2', 'session-1', 'Queued'), foreignKey)
  addExecution.run('execution-2', 'task-2', 'session-2', 'Queued')
  const occupy = db.prepare("UPDATE executions SET state = ? WHERE id = 'execution-2'")
  for (const state of ['Starting', 'Recovering', 'Unknown', 'NeedsAttention', 'Finalizing']) {
    assert.throws(() => occupy.run(state), unique)
  }
  db.exec("UPDATE executions SET state = 'Succeeded' WHERE id = 'execution-1'")
  occupy.run('Recovering')

  const addEvent = db.prepare(`INSERT INTO events (id, session_id, execution_id, sequence, task_revision, event_type,
    source, source_key, payload_json, occurred_at, received_at) VALUES (?, ?, ?, ?, 1, 'file', 'collector', ?, '{}', 1, 1)`)
  addEvent.run('event-1', 'session-1', 'execution-1', 1, 'file-1')
  addEvent.run('event-2', 'session-2', 'execution-2', 1, 'file-1')
  assert.throws(() => addEvent.run('duplicate', 'session-1', 'execution-1', 1, 'another'), unique)
  assert.throws(() => addEvent.run('duplicate', 'session-1', 'execution-1', 2, 'file-1'), unique)
  assert.throws(() => addEvent.run('invalid', 'session-1', 'execution-2', 2, 'another'), foreignKey)

  const addCommand = db.prepare(`INSERT INTO commands (id, execution_id, kind, dedupe_key, payload_json, created_at)
    VALUES (?, 'execution-1', 'start', ?, '{}', 1)`)
  addCommand.run('command', 'start-1')
  assert.throws(() => addCommand.run('duplicate', 'start-2'), unique)
  const addReceipt = db.prepare(`INSERT INTO receipts (id, command_id, execution_id, generation, source_key, evidence_json, received_at)
    VALUES (?, 'command', ?, 'generation', 'ack', '{}', 1)`)
  addReceipt.run('receipt', 'execution-1')
  assert.throws(() => addReceipt.run('duplicate', 'execution-1'), unique)
  assert.throws(() => addReceipt.run('invalid', 'execution-2'), foreignKey)

  db.exec(`INSERT INTO delivery_items (id, task_id, item_key, required, min_count, max_count, rule_json)
    VALUES ('item', 'task-1', 'result', 1, 1, 1, '{}')`)
  const digest = 'a'.repeat(64)
  const addAttempt = db.prepare(`INSERT INTO delivery_attempts (id, task_id, item_id, execution_id, source_event_id,
    source_file_id, source_ref, sha256, attempt_no, retry_of, trigger_kind, status, created_at)
    VALUES (?, 'task-1', 'item', 'execution-1', ?, 'file-1', 'source', ?, ?, ?, ?, ?, 1)`)
  assert.throws(() => addAttempt.run('invalid', 'event-2', digest, 1, null, 'initial', 'failed'), foreignKey)
  addAttempt.run('initial', 'event-1', digest, 1, null, 'initial', 'failed')
  assert.throws(() => addAttempt.run('duplicate', 'event-1', digest, 1, null, 'initial', 'queued'), unique)
  assert.throws(() => addAttempt.run('invalid', 'event-1', 'b'.repeat(64), 2, 'initial', 'manual', 'queued'), foreignKey)
  addAttempt.run('retry', 'event-1', digest, 2, 'initial', 'manual', 'verified')
  const addArtifact = db.prepare(`INSERT INTO artifacts (id, attempt_id, execution_id, item_id, source_file_id, source_event_id,
    sha256, name, media_type, size_bytes, object_ref, validation_json, availability, registered_at)
    VALUES (?, ?, 'execution-1', 'item', 'file-1', 'event-1', ?, 'result.md', 'text/markdown', 1, ?, '{}', 'available', 1)`)
  assert.throws(() => addArtifact.run('invalid', 'retry', 'b'.repeat(64), 'object-1'), foreignKey)
  addArtifact.run('artifact', 'retry', digest, 'object-1')
  assert.throws(() => addArtifact.run('duplicate', 'initial', digest, 'object-2'), unique)
  assert.deepEqual(db.pragma('foreign_key_check'), [])
})

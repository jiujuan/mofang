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
import { answerLocalChallenge } from '@mofang/desktop/main/local-credential'
import { localProofPayload } from '@mofang/contracts/internal'
import { createLocalIdentity } from '@mofang/platform-core'
import { projectDeliverySummary } from '@mofang/platform-core/delivery/delivery-policy'
import {
  planApprovalCancellation, planApprovalInvalidation, planBulkApprovalExpiry, planSingleApprovalExpiry,
} from '@mofang/platform-core/governance/approval-policy'
import { openStorage } from '@mofang/storage/sqlite'
import { migrationExpectations, migrationsDir as migrations } from '../support/migration-schema.mjs'

const requireStorage = createRequire(new URL('../../packages/storage/package.json', import.meta.url))
const Database = requireStorage('better-sqlite3')
const { migrations: migrationCount, tables: expectedSchema } = await migrationExpectations()
const tableCount = expectedSchema.size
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
  assert.deepEqual(third.identity.authorize(session, 'workbench.use'), {
    actorId: session.actorId, instanceId: session.instanceId, activeRole: 'Member',
  })
  assert.equal(third.identity.authorize(session, 'agents.manage'), null)
  assert.equal(third.storage.workspaces.findDefault(session.actorId)?.name, '默认空间')

  const db = connect()
  for (const table of ['users', 'platform_state', 'local_identity', 'workspaces']) assert.equal(count(db, table), 1)
  assert.equal(count(db, 'user_roles'), 4)
  assert.equal(count(db, '__drizzle_migrations'), migrationCount)
  const tables = db.pragma('table_list').filter(table => table.schema === 'main' && !table.name.startsWith('sqlite_') &&
    table.name !== '__drizzle_migrations')
  assert.equal(tables.length, tableCount)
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
    storageModule: import.meta.resolve('@mofang/storage/sqlite'),
    coreModule: import.meta.resolve('@mofang/platform-core'),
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
  assert.equal(count(db, 'user_roles'), 4)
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
  assert.ok(identity.authorize(session))
  assert.ok(identity.authorize(session, 'workbench.use'))
  assert.equal(identity.authorize(session, 'agents.manage'), null)
  db.exec("DELETE FROM user_roles WHERE role = 'Member'")
  assert.equal(identity.authorize(session), null, 'Active role must still be held')
  db.exec("INSERT INTO user_roles SELECT id, 'Member', id, 1 FROM users")
  db.exec("DELETE FROM user_roles WHERE role = 'Admin'")
  assert.ok(identity.authorize(session))
  db.exec("INSERT INTO user_roles SELECT id, 'Admin', id, 1 FROM users")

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
  assert.equal(count(db, '__drizzle_migrations'), migrationCount)
  assert.equal(db.prepare("SELECT name FROM sqlite_schema WHERE name = 'injected'").get(), undefined)
  openStorage(filename, migrations).close()
})

test('migrates a v0.1 single-turn database into turn 1 while preserving identifiers, provenance and constraints', async t => {
  const { folder, filename, setup, connect } = await profile(t)
  const legacyMigrations = join(folder, 'legacy-v01')
  await mkdir(join(legacyMigrations, 'meta'), { recursive: true })
  const journal = JSON.parse(await readFile(join(migrations, 'meta', '_journal.json'), 'utf8'))
  const legacyEntries = journal.entries.slice(0, 3)
  await writeFile(join(legacyMigrations, 'meta', '_journal.json'), JSON.stringify({ ...journal, entries: legacyEntries }))
  for (const { tag } of legacyEntries) {
    await copyFile(join(migrations, tag + '.sql'), join(legacyMigrations, tag + '.sql'))
  }
  openStorage(filename, legacyMigrations).close()

  const digest = 'a'.repeat(64)
  const db = connect()
  db.exec(`
    INSERT INTO users (id, login_name, display_name, credential_ref, status, created_at)
      VALUES ('U-1', 'owner', 'Owner', 'cred-1', 'active', 100);
    INSERT INTO workspaces (id, owner_id, name, is_default, created_at, updated_at)
      VALUES ('W-1', 'U-1', '默认空间', 1, 100, 100);
    INSERT INTO agents (id, owner_id, status, created_at) VALUES ('A-1', 'U-1', 'draft', 100);
    INSERT INTO agent_versions (id, agent_id, version_no, name, spec_json, delivery_spec_json, digest, published_by, published_at)
      VALUES ('AV-1', 'A-1', 1, 'Pi', '{}', '{}', 'digest-1', 'U-1', 100);
    UPDATE agents SET status = 'active', current_version_id = 'AV-1' WHERE id = 'A-1';
    INSERT INTO requests (id, actor_id, operation, idempotency_key, request_hash, resource_id, receipt_json, accepted_at)
      VALUES ('REQ-1', 'U-1', 'tasks.submit', 'key-1', 'hash-1', 'T-1', '{}', 1000);
    INSERT INTO tasks (id, request_id, owner_id, workspace_id, agent_version_id, goal, instructions, result,
      diagnostic_id, revision, accepted_at, updated_at)
      VALUES ('T-1', 'REQ-1', 'U-1', 'W-1', 'AV-1', '目标', '说明', 'delivered', 'DIAG-1', 3, 1000, 2000);
    INSERT INTO sessions (id, task_id, last_sequence, replay_floor, created_at)
      VALUES ('S-1', 'T-1', 2, 1, 1000);
    INSERT INTO executions (id, task_id, session_id, attempt_no, state, runtime_outcome, failure_phase,
      revision, created_at, started_at, runtime_ended_at, finished_at)
      VALUES ('E-1', 'T-1', 'S-1', 1, 'Succeeded', 'normal', NULL, 4, 1000, 1100, 1500, 2000);
    INSERT INTO commands (id, execution_id, kind, dedupe_key, phase, payload_json, revision, created_at)
      VALUES ('CMD-1', 'E-1', 'start', 'initial', 'accepted', '{}', 1, 1000);
    INSERT INTO snapshots (id, execution_id, kind, sequence, schema_version, content_json, digest, captured_at)
      VALUES ('SN-SPEC', 'E-1', 'spec', 1, 1, '{"binding":{},"selection":{}}', 'd1', 1000),
        ('SN-CTX', 'E-1', 'context', 1, 1,
          '{"actor_id":"U-1","instance_id":"I-1","workspace_id":"W-1","auth_version":1,"security_epoch":1,"input_refs":[]}',
          'd2', 1000),
        ('SN-ENV', 'E-1', 'environment', 1, 1, '{"runtime":"pi"}', 'd3', 1100);
    INSERT INTO events (id, session_id, execution_id, sequence, task_revision, event_version, event_type,
      source, source_key, payload_json, occurred_at, received_at)
      VALUES ('EV-1', 'S-1', 'E-1', 1, 1, 1, 'task.accepted', 'platform', 'EV-1', '{"execution_state":"Queued"}', 1000, 1000),
        ('EV-2', 'S-1', 'E-1', 2, 3, 1, 'delivery.updated', 'collector', 'EV-2',
          '{"item":{},"artifact_ids":["AR-1"]}', 2000, 2000);
    INSERT INTO delivery_items (id, task_id, item_key, required, min_count, max_count, rule_json, status, revision)
      VALUES ('DI-1', 'T-1', 'result', 1, 1, 1, '{}', 'verified', 1);
    INSERT INTO delivery_attempts (id, task_id, item_id, execution_id, source_event_id, source_file_id,
      source_ref, sha256, attempt_no, trigger_kind, status, created_at)
      VALUES ('DA-1', 'T-1', 'DI-1', 'E-1', 'EV-2', 'FILE-1', 'source-ref', '${digest}', 1, 'initial', 'verified', 2000);
    INSERT INTO artifacts (id, attempt_id, execution_id, item_id, source_file_id, source_event_id, sha256,
      name, media_type, size_bytes, object_ref, validation_json, availability, registered_at)
      VALUES ('AR-1', 'DA-1', 'E-1', 'DI-1', 'FILE-1', 'EV-2', '${digest}', 'result.md', 'text/markdown', 12,
        'object-1', '{}', 'available', 2000);
  `)
  const before = {
    task: db.prepare("SELECT * FROM tasks WHERE id = 'T-1'").get(),
    session: db.prepare("SELECT * FROM sessions WHERE id = 'S-1'").get(),
    execution: db.prepare("SELECT * FROM executions WHERE id = 'E-1'").get(),
    artifact: db.prepare("SELECT * FROM artifacts WHERE id = 'AR-1'").get(),
    attempt: db.prepare("SELECT * FROM delivery_attempts WHERE id = 'DA-1'").get(),
    snapshots: db.prepare("SELECT * FROM snapshots WHERE execution_id = 'E-1' ORDER BY id").all(),
  }
  db.close()

  openStorage(filename, migrations).close()
  openStorage(filename, migrations).close()

  const upgraded = connect()
  assert.equal(count(upgraded, '__drizzle_migrations'), migrationCount)
  assert.equal(count(upgraded, 'user_roles'), 4)
  assert.deepEqual(upgraded.pragma('foreign_key_check'), [])
  const tables = upgraded.pragma('table_list').filter(table => table.schema === 'main' && !table.name.startsWith('sqlite_') &&
    table.name !== '__drizzle_migrations')
  assert.equal(tables.length, tableCount)
  assert.ok(tables.every(table => table.strict === 1))
  assert.deepEqual(upgraded.prepare("SELECT * FROM tasks WHERE id = 'T-1'").get(), before.task)
  assert.deepEqual(upgraded.prepare("SELECT * FROM sessions WHERE id = 'S-1'").get(), before.session)
  assert.deepEqual(upgraded.prepare("SELECT * FROM artifacts WHERE id = 'AR-1'").get(), before.artifact)
  assert.deepEqual(upgraded.prepare("SELECT * FROM delivery_attempts WHERE id = 'DA-1'").get(), before.attempt)
  assert.equal(upgraded.prepare("SELECT execution_id FROM delivery_items WHERE id = 'DI-1'").get().execution_id, 'E-1')
  assert.deepEqual(upgraded.prepare("SELECT * FROM snapshots WHERE execution_id = 'E-1' ORDER BY id").all(), before.snapshots)
  const execution = upgraded.prepare("SELECT * FROM executions WHERE id = 'E-1'").get()
  const { turn_id: migratedTurnId, ...migratedExecution } = execution
  assert.deepEqual(migratedExecution, before.execution)
  assert.equal(migratedTurnId, 'T-1-turn-1')
  assert.deepEqual(upgraded.prepare('SELECT * FROM turns ORDER BY id').all(), [{
    id: 'T-1-turn-1', task_id: 'T-1', session_id: 'S-1', turn_no: 1, request_id: 'REQ-1',
    status: 'delivered', created_at: 1000,
  }])
  assert.deepEqual(upgraded.prepare('SELECT * FROM messages ORDER BY id').all(), [{
    id: 'T-1-turn-1-user', session_id: 'S-1', turn_id: 'T-1-turn-1', role: 'user', kind: 'answer',
    content: '目标\n说明', sequence: 1, created_at: 1000,
  }])
  assert.equal(count(upgraded, 'turn_inputs'), 0)
  assert.deepEqual(upgraded.prepare('SELECT id, turn_id, sequence, payload_json FROM events ORDER BY sequence').all(), [
    { id: 'EV-1', turn_id: 'T-1-turn-1', sequence: 1, payload_json: '{"execution_state":"Queued"}' },
    { id: 'EV-2', turn_id: 'T-1-turn-1', sequence: 2, payload_json: '{"item":{},"artifact_ids":["AR-1"]}' },
  ])
  const indexes = new Set(upgraded.prepare("SELECT name FROM sqlite_schema WHERE type = 'index' AND name NOT LIKE 'sqlite_%'")
    .all().map(row => row.name))
  for (const name of [
    'turns_by_task', 'turns_session_id_turn_no_unique', 'messages_by_session', 'input_usage',
    'execution_queue', 'executions_turn_id_attempt_no_unique', 'one_active_attempt', 'one_live_lease',
    'stale_leases', 'occupied_slot',
    'one_fixed_snapshot', 'tasks_recent', 'events_session_id_sequence_unique',
  ]) assert.equal(indexes.has(name), true, name)
  assert.equal(indexes.has('one_occupied_execution_slot'), false)

  // Replaying the migration backfills must not duplicate turns, messages or inputs.
  const migrationSql = await readFile(
    fileURLToPath(new URL('../../packages/storage/src/sqlite/migrations/0003_turns_and_context_v2.sql', import.meta.url)), 'utf8')
  const backfills = migrationSql.split('--> statement-breakpoint')
    .map(statement => statement.trim())
    .filter(statement => /^INSERT OR IGNORE INTO `(turns|messages|turn_inputs)`/.test(statement))
  assert.equal(backfills.length, 3)
  for (const statement of backfills) upgraded.exec(statement)
  assert.equal(count(upgraded, 'turns'), 1)
  assert.equal(count(upgraded, 'messages'), 1)
  assert.equal(count(upgraded, 'turn_inputs'), 0)

  const unique = { code: 'SQLITE_CONSTRAINT_UNIQUE' }
  const foreignKey = { code: 'SQLITE_CONSTRAINT_FOREIGNKEY' }
  assert.throws(() => upgraded.prepare(`INSERT INTO turns (id, task_id, session_id, turn_no, request_id, created_at)
    VALUES ('turn-dup', 'T-1', 'S-1', 1, 'REQ-1', 1)`).run(), unique)
  assert.throws(() => upgraded.prepare(`INSERT INTO messages (id, session_id, turn_id, role, content, sequence, created_at)
    VALUES ('message-dup', 'S-1', 'T-1-turn-1', 'user', 'x', 3, 1)`).run(), unique)
  assert.throws(() => upgraded.prepare(`INSERT INTO executions (id, task_id, session_id, turn_id, state, created_at)
    VALUES ('E-2', 'T-1', 'S-1', 'T-1-turn-1', 'Queued', 1)`).run(), unique)
  assert.throws(() => upgraded.prepare(`INSERT INTO events (id, session_id, execution_id, turn_id, sequence, task_revision,
    event_type, source, source_key, payload_json, occurred_at, received_at)
    VALUES ('EV-3', 'S-1', 'E-1', 'missing-turn', 3, 1, 'file', 'collector', 'file-1', '{}', 1, 1)`).run(), foreignKey)
  upgraded.close()

  const host = setup()
  const read = host.storage.transaction(tx => {
    const row = tx.tasks.findOwned('U-1', 'T-1')
    return {
      turnId: row.turn.id,
      turnNo: row.turn.turnNo,
      executionId: row.execution.id,
      turns: tx.turns.list('T-1').map(turn => [turn.id, turn.turnNo, turn.executionId]),
      messages: tx.turns.messages('S-1').map(message => [message.id, message.role, message.content]),
    }
  })
  assert.deepEqual(read, {
    turnId: 'T-1-turn-1', turnNo: 1, executionId: 'E-1',
    turns: [['T-1-turn-1', 1, 'E-1']],
    messages: [['T-1-turn-1-user', 'user', '目标\n说明']],
  })
  host.storage.close()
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

  addRequest.run('request-3', actorId, 'intent-3', 'task-1')
  addRequest.run('request-4', actorId, 'intent-4', 'task-1')
  const addTurn = db.prepare(`INSERT INTO turns (id, task_id, session_id, turn_no, request_id, status, created_at)
    VALUES (?, ?, ?, ?, ?, ?, 1)`)
  assert.throws(() => addTurn.run('turn-invalid', 'task-2', 'session-1', 1, 'request-2', 'pending'), foreignKey)
  assert.throws(() => addTurn.run('turn-invalid', 'task-1', 'session-1', 1, 'missing-request', 'pending'), foreignKey)
  assert.throws(() => addTurn.run('turn-invalid', 'task-1', 'session-1', 0, 'request-1', 'pending'),
    { code: 'SQLITE_CONSTRAINT_CHECK' })
  assert.throws(() => addTurn.run('turn-invalid', 'task-1', 'session-1', 1, 'request-1', 'unknown'),
    { code: 'SQLITE_CONSTRAINT_CHECK' })
  addTurn.run('turn-1', 'task-1', 'session-1', 1, 'request-1', 'pending')
  addTurn.run('turn-2', 'task-2', 'session-2', 1, 'request-2', 'pending')
  addTurn.run('turn-1b', 'task-1', 'session-1', 2, 'request-3', 'pending')
  assert.throws(() => addTurn.run('turn-duplicate', 'task-1', 'session-1', 1, 'other-request', 'pending'), unique)
  assert.throws(() => addTurn.run('turn-duplicate', 'task-1', 'session-1', 2, 'other-request', 'pending'), unique)

  const addMessage = db.prepare(`INSERT INTO messages (id, session_id, turn_id, role, content, sequence, created_at)
    VALUES (?, ?, ?, ?, ?, ?, 1)`)
  assert.throws(() => addMessage.run('message-invalid', 'session-1', 'turn-2', 'user', 'x', 1), foreignKey)
  assert.throws(() => addMessage.run('message-invalid', 'session-1', 'turn-1', 'system', 'x', 1),
    { code: 'SQLITE_CONSTRAINT_CHECK' })
  assert.throws(() => addMessage.run('message-invalid', 'session-1', 'turn-1', 'user', 'x', 0),
    { code: 'SQLITE_CONSTRAINT_CHECK' })
  addMessage.run('message-1', 'session-1', 'turn-1', 'user', 'Goal', 1)
  addMessage.run('message-2', 'session-1', 'turn-1', 'assistant', 'Answer', 2)
  addMessage.run('message-3', 'session-1', 'turn-1b', 'user', 'Follow up', 3)
  assert.throws(() => addMessage.run('message-dup', 'session-1', 'turn-1', 'user', 'x', 4), unique)
  assert.throws(() => addMessage.run('message-dup', 'session-1', 'turn-1b', 'user', 'x', 1), unique)

  const digest = 'a'.repeat(64)
  const addInputRef = db.prepare(`INSERT INTO input_refs
    (id, workspace_id, owner_id, version, name, object_ref, media_type, size_bytes, sha256, created_at, expires_at)
    VALUES (?, ?, ?, 1, ?, ?, 'text/csv', 5, ?, 1, 100)`)
  for (const id of ['input-1', 'input-2', 'input-3', 'input-4']) addInputRef.run(id, workspaceId, actorId, id + '.csv', 'object-' + id, digest)
  addInputRef.run('input-other', 'other-space', 'other', 'other.csv', 'object-other', digest)
  assert.throws(() => addInputRef.run('input-bad-digest', workspaceId, actorId, 'bad.csv', 'object-bad', 'not-a-digest'),
    { code: 'SQLITE_CONSTRAINT_CHECK' })
  assert.throws(() => addInputRef.run('input-dup-object', workspaceId, actorId, 'dup.csv', 'object-input-1', digest), unique)
  const addInput = db.prepare(`INSERT INTO turn_inputs (turn_id, task_id, workspace_id, input_id, position, name_key, sha256)
    VALUES (?, ?, ?, ?, ?, ?, ?)`)
  assert.throws(() => addInput.run('turn-2', 'task-1', workspaceId, 'input-1', 0, 'report.csv', digest), foreignKey)
  assert.throws(() => addInput.run('turn-1', 'task-1', 'other-space', 'input-1', 0, 'report.csv', digest), foreignKey)
  assert.throws(() => addInput.run('turn-1', 'task-1', workspaceId, 'input-other', 0, 'report.csv', digest), foreignKey)
  assert.throws(() => addInput.run('turn-1', 'task-1', workspaceId, 'input-missing', 0, 'report.csv', digest), foreignKey)
  assert.throws(() => addInput.run('turn-1', 'task-1', workspaceId, 'input-1', -1, 'report.csv', digest),
    { code: 'SQLITE_CONSTRAINT_CHECK' })
  assert.throws(() => addInput.run('turn-1', 'task-1', workspaceId, 'input-1', 0, 'report.csv', 'not-a-digest'),
    { code: 'SQLITE_CONSTRAINT_CHECK' })
  assert.throws(() => addInput.run('turn-1', 'task-1', workspaceId, 'input-1', 0, null, digest),
    { code: 'SQLITE_CONSTRAINT_NOTNULL' })
  assert.throws(() => addInput.run('turn-1', 'task-1', workspaceId, 'input-1', 0, 'report.csv', null),
    { code: 'SQLITE_CONSTRAINT_NOTNULL' })
  addInput.run('turn-1', 'task-1', workspaceId, 'input-1', 0, 'report.csv', digest)
  addInput.run('turn-1', 'task-1', workspaceId, 'input-2', 1, 'other.csv', digest)
  assert.throws(() => addInput.run('turn-1', 'task-1', workspaceId, 'input-3', 0, 'third.csv', digest), unique)
  assert.throws(() => addInput.run('turn-1', 'task-1', workspaceId, 'input-3', 2, 'report.csv', digest), unique)

  const addExecution = db.prepare(`INSERT INTO executions (id, task_id, session_id, turn_id, state, created_at)
    VALUES (?, ?, ?, ?, ?, 1)`)
  addExecution.run('execution-1', 'task-1', 'session-1', 'turn-1', 'Running')
  assert.throws(() => addExecution.run('duplicate', 'task-1', 'session-1', 'turn-1', 'Queued'), unique)
  assert.throws(() => addExecution.run('invalid', 'task-2', 'session-1', 'turn-2', 'Queued'), foreignKey)
  assert.throws(() => addExecution.run('invalid', 'task-1', 'session-1', 'turn-2', 'Queued'), foreignKey)
  addExecution.run('execution-2', 'task-2', 'session-2', 'turn-2', 'Queued')
  // A task is no longer one-to-one with executions: each turn owns its own execution attempt.
  addExecution.run('execution-1b', 'task-1', 'session-1', 'turn-1b', 'Succeeded')
  const addReview = db.prepare(`INSERT INTO reviews
    (id, execution_id, reviewer_id, expected_revision, evidence_json, conclusion, reason, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, 1)`)
  assert.throws(() => addReview.run('review-bad-exec', 'execution-missing', actorId, 1, '{"refs":[]}', 'failed', 'reason'), foreignKey)
  assert.throws(() => addReview.run('review-bad-user', 'execution-1', 'missing-user', 1, '{"refs":[]}', 'failed', 'reason'), foreignKey)
  assert.throws(() => addReview.run('review-bad-rev', 'execution-1', actorId, 0, '{"refs":[]}', 'failed', 'reason'),
    { code: 'SQLITE_CONSTRAINT_CHECK' })
  assert.throws(() => addReview.run('review-bad-conclusion', 'execution-1', actorId, 1, '{"refs":[]}', 'delivered', 'reason'),
    { code: 'SQLITE_CONSTRAINT_CHECK' })
  assert.throws(() => addReview.run('review-bad-json', 'execution-1', actorId, 1, 'not-json', 'failed', 'reason'),
    { code: 'SQLITE_CONSTRAINT_CHECK' })
  assert.throws(() => addReview.run('review-bad-reason', 'execution-1', actorId, 1, '{"refs":[]}', 'failed', '   '),
    { code: 'SQLITE_CONSTRAINT_CHECK' })
  addReview.run('review-1', 'execution-1', actorId, 1, '{"refs":[{"id":"event-1","kind":"event"}]}', 'failed', 'confirmed')
  assert.throws(() => addReview.run('review-1', 'execution-1', actorId, 1, '{"refs":[]}', 'failed', 'confirmed'),
    { code: 'SQLITE_CONSTRAINT_PRIMARYKEY' })
  // Multiple executions may occupy runtime capacity; slots are limited by leases instead of one global index.
  const occupy = db.prepare("UPDATE executions SET state = ? WHERE id = 'execution-2'")
  for (const state of ['Starting', 'Recovering', 'Unknown', 'NeedsAttention', 'Finalizing']) occupy.run(state)
  occupy.run('Queued')
  const addLease = db.prepare(`INSERT INTO leases (id, execution_id, worker_id, epoch, claimed_at, heartbeat_at, expires_at)
    VALUES (?, ?, 'worker', ?, 1, 1, 10)`)
  const addHold = db.prepare('INSERT INTO slot_holds (lease_id, scope_kind, scope_id, slot_no) VALUES (?, ?, ?, ?)')
  addLease.run('lease-1', 'execution-1', 1)
  addLease.run('lease-2', 'execution-2', 1)
  assert.throws(() => addLease.run('lease-dup', 'execution-1', 2), unique)
  assert.throws(() => addLease.run('lease-epoch', 'execution-1', 1), unique)
  assert.throws(() => addLease.run('lease-foreign', 'missing-execution', 1), foreignKey)
  addHold.run('lease-1', 'system', 'local', 1)
  addHold.run('lease-1', 'workspace', workspaceId, 1)
  addHold.run('lease-1', 'engine', 'pi', 1)
  assert.throws(() => addHold.run('lease-1', 'system', 'local', 1), unique)
  assert.throws(() => addHold.run('lease-2', 'system', 'local', 1), unique)
  assert.throws(() => addHold.run('lease-2', 'workspace', 'other-space', 0), { code: 'SQLITE_CONSTRAINT_CHECK' })
  assert.throws(() => addHold.run('lease-2', 'cluster', 'local', 1), { code: 'SQLITE_CONSTRAINT_CHECK' })
  db.exec("UPDATE slot_holds SET released_at = 5 WHERE lease_id = 'lease-1' AND scope_kind = 'system'")
  addHold.run('lease-2', 'system', 'local', 1)
  db.exec("UPDATE leases SET released_at = 5 WHERE id = 'lease-1'")
  addLease.run('lease-3', 'execution-1', 2)
  db.exec("UPDATE executions SET state = 'Succeeded' WHERE id = 'execution-1'")
  occupy.run('Recovering')

  const addSnapshot = db.prepare(`INSERT INTO snapshots (id, execution_id, kind, sequence, schema_version, content_json, digest, captured_at)
    VALUES (?, ?, ?, 1, ?, '{}', 'digest', 1)`)
  addSnapshot.run('snapshot-spec-1', 'execution-1', 'spec', 1)
  addSnapshot.run('snapshot-context-1', 'execution-1', 'context', 2)
  addSnapshot.run('snapshot-context-1b', 'execution-1b', 'context', 2)
  assert.throws(() => addSnapshot.run('snapshot-context-dup', 'execution-1', 'context', 2), unique)
  addSnapshot.run('snapshot-context-2', 'execution-2', 'context', 2)

  const addEvent = db.prepare(`INSERT INTO events (id, session_id, execution_id, turn_id, sequence, task_revision, event_type,
    source, source_key, payload_json, occurred_at, received_at) VALUES (?, ?, ?, ?, ?, 1, 'file', 'collector', ?, '{}', 1, 1)`)
  addEvent.run('event-1', 'session-1', 'execution-1', 'turn-1', 1, 'file-1')
  addEvent.run('event-2', 'session-2', 'execution-2', 'turn-2', 1, 'file-1')
  assert.throws(() => addEvent.run('duplicate', 'session-1', 'execution-1', 'turn-1', 1, 'another'), unique)
  assert.throws(() => addEvent.run('duplicate', 'session-1', 'execution-1', 'turn-1', 2, 'file-1'), unique)
  assert.throws(() => addEvent.run('invalid', 'session-1', 'execution-2', 'turn-2', 2, 'another'), foreignKey)
  assert.throws(() => addEvent.run('invalid', 'session-1', 'execution-1', 'turn-2', 2, 'another'), foreignKey)

  const addCommand = db.prepare(`INSERT INTO commands (id, execution_id, kind, dedupe_key, payload_json, created_at)
    VALUES (?, 'execution-1', 'start', ?, '{}', 1)`)
  addCommand.run('command', 'start-1')
  assert.throws(() => addCommand.run('duplicate', 'start-2'), unique)
  const addReceipt = db.prepare(`INSERT INTO receipts (id, command_id, execution_id, generation, source_key, evidence_json, received_at)
    VALUES (?, 'command', ?, 'generation', 'ack', '{}', 1)`)
  addReceipt.run('receipt', 'execution-1')
  assert.throws(() => addReceipt.run('duplicate', 'execution-1'), unique)
  assert.throws(() => addReceipt.run('invalid', 'execution-2'), foreignKey)

  db.exec(`INSERT INTO delivery_items (id, task_id, execution_id, item_key, required, min_count, max_count, rule_json)
    VALUES ('item', 'task-1', 'execution-1', 'result', 1, 1, 1, '{}')`)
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

  storage.transaction(tx => {
    tx.turns.addTurn({
      id: 'turn-3', taskId: 'task-1', sessionId: 'session-1', turnNo: 3, requestId: 'request-4', createdAt: 2,
      messages: [{ id: 'message-4', role: 'user', content: 'Third turn', sequence: 4, createdAt: 2 }],
      inputs: [{ taskId: 'task-1', workspaceId, inputId: 'input-4', position: 0, nameKey: 'third.csv', sha256: digest }],
    })
  })
  assert.deepEqual(storage.transaction(tx => tx.turns.list('task-1').map(turn => [turn.turnNo, turn.executionId])),
    [[1, 'execution-1'], [2, 'execution-1b'], [3, null]])
  assert.deepEqual(storage.transaction(tx => tx.turns.messages('session-1', 3).map(message => [message.id, message.sequence])),
    [['message-4', 4]])
  assert.equal(count(db, 'turn_inputs'), 3)
  assert.deepEqual(db.pragma('foreign_key_check'), [])
})

test('retry schema allows later attempts while keeping one active attempt per turn and event attempt numbers', async t => {
  const { setup, connect } = await profile(t)
  const { storage } = setup()
  storage.close()
  const db = connect()
  const unique = { code: 'SQLITE_CONSTRAINT_UNIQUE' }
  const check = { code: 'SQLITE_CONSTRAINT_CHECK' }
  db.exec(`
    INSERT INTO users (id, login_name, display_name, credential_ref, status, created_at)
      VALUES ('U', 'owner', 'Owner', 'cred', 'active', 1);
    INSERT INTO workspaces (id, owner_id, name, is_default, created_at, updated_at)
      VALUES ('W', 'U', '空间', 1, 1, 1);
    INSERT INTO agents (id, owner_id, status, created_at) VALUES ('A', 'U', 'draft', 1);
    INSERT INTO agent_versions (id, agent_id, version_no, name, spec_json, delivery_spec_json, digest, published_by, published_at)
      VALUES ('AV', 'A', 1, 'Pi', '{}', '{}', 'digest', 'U', 1);
    INSERT INTO requests (id, actor_id, operation, idempotency_key, request_hash, resource_id, receipt_json, accepted_at)
      VALUES ('REQ', 'U', 'tasks.submit', 'key', 'hash', 'T', '{}', 1);
    INSERT INTO tasks (id, request_id, owner_id, workspace_id, agent_version_id, goal, result, diagnostic_id,
      revision, accepted_at, updated_at)
      VALUES ('T', 'REQ', 'U', 'W', 'AV', '目标', 'pending', 'DIAG', 1, 1, 1);
    INSERT INTO sessions (id, task_id, last_sequence, replay_floor, created_at) VALUES ('S', 'T', 1, 1, 1);
    INSERT INTO turns (id, task_id, session_id, turn_no, request_id, status, created_at)
      VALUES ('U1', 'T', 'S', 1, 'REQ', 'pending', 1);
  `)
  const insertExecution = (id, attemptNo, state, failurePhase = null) => db.prepare(`INSERT INTO executions
    (id, task_id, session_id, turn_id, attempt_no, state, failure_phase, created_at)
    VALUES (?, 'T', 'S', 'U1', ?, ?, ?, 1)`).run(id, attemptNo, state, failurePhase)
  insertExecution('E1', 1, 'Queued')
  // One turn may not hold two unsettled attempts, and attempt numbers stay unique and positive.
  assert.throws(() => insertExecution('E2', 2, 'Queued'), unique)
  assert.throws(() => insertExecution('E0', 0, 'Queued'), check)
  db.prepare("UPDATE executions SET state = 'Failed', failure_phase = 'execution' WHERE id = 'E1'").run()
  insertExecution('E2', 2, 'Queued')
  assert.throws(() => insertExecution('E2-dup', 2, 'Queued'), unique)
  assert.throws(() => insertExecution('E3', 3, 'Running'), unique)
  db.prepare("UPDATE executions SET state = 'Cancelled' WHERE id = 'E2'").run()
  insertExecution('E3', 3, 'Running')
  assert.equal(count(db, 'executions'), 3)
  assert.equal(db.prepare("SELECT max(attempt_no) AS n FROM executions WHERE turn_id = 'U1'").get().n, 3)

  const insertEvent = db.prepare(`INSERT INTO events (id, session_id, execution_id, turn_id, sequence, task_revision,
    event_type, source, source_key, payload_json, occurred_at, received_at)
    VALUES (?, 'S', ?, 'U1', ?, 1, 'execution.state_changed', 'platform', ?, '{}', 1, 1)`)
  insertEvent.run('EV1', 'E1', 1, 'EV1')
  insertEvent.run('EV2', 'E2', 2, 'EV2')
  assert.equal(db.prepare("SELECT attempt_no FROM events WHERE id = 'EV1'").get().attempt_no, 1)
  assert.equal(db.prepare("SELECT attempt_no FROM events WHERE id = 'EV2'").get().attempt_no, 1)
  db.prepare("UPDATE events SET attempt_no = 3 WHERE id = 'EV2'").run()
  assert.equal(db.prepare("SELECT attempt_no FROM events WHERE id = 'EV2'").get().attempt_no, 3)
  db.close()
})

test('directory repositories persist versions, authorizations, pointers, grants, task pins and changeset revisions', async t => {
  const { setup, connect } = await profile(t)
  const { storage } = setup()
  const db = connect()
  db.exec(`
    INSERT INTO users (id, login_name, display_name, credential_ref, status, created_at)
      VALUES ('U', 'owner', 'Owner', 'cred', 'active', 1);
    INSERT INTO workspaces (id, owner_id, name, is_default, created_at, updated_at)
      VALUES ('W', 'U', '空间', 1, 1, 1);
    INSERT INTO agents (id, owner_id, status, created_at) VALUES ('A', 'U', 'draft', 1);
    INSERT INTO agent_versions (id, agent_id, version_no, name, spec_json, delivery_spec_json, digest, published_by, published_at)
      VALUES ('AV', 'A', 1, 'Pi', '{}', '{}', 'digest', 'U', 1);
    INSERT INTO requests (id, actor_id, operation, idempotency_key, request_hash, resource_id, receipt_json, accepted_at)
      VALUES ('REQ', 'U', 'tasks.submit', 'key', 'hash', 'T', '{}', 1);
    INSERT INTO tasks (id, request_id, owner_id, workspace_id, agent_version_id, goal, result, diagnostic_id,
      revision, accepted_at, updated_at)
      VALUES ('T', 'REQ', 'U', 'W', 'AV', '目标', 'pending', 'DIAG', 1, 1, 1);
    INSERT INTO sessions (id, task_id, last_sequence, replay_floor, created_at) VALUES ('S', 'T', 1, 1, 1);
    INSERT INTO turns (id, task_id, session_id, turn_no, request_id, status, created_at)
      VALUES ('U1', 'T', 'S', 1, 'REQ', 'pending', 1);
    INSERT INTO executions (id, task_id, session_id, turn_id, attempt_no, state, created_at)
      VALUES ('E', 'T', 'S', 'U1', 1, 'Queued', 1);
  `)
  const pointer = storage.transaction(tx => {
    tx.directories.addVersion({
      id: 'D', workspaceId: 'W', ownerId: 'U', deviceId: 'local', kind: 'selected',
      canonicalPath: 'test-host-path', displayName: '资料', directoryIdentity: 'v1:vol:obj', createdAt: 1000,
    })
    tx.directories.addAuthorization({
      directoryVersionId: 'D', trustState: 'untrusted', trustRevision: 1, availability: 'available', updatedAt: 1000,
    })
    return tx.directories.addPointer({
      workspaceId: 'W', ownerId: 'U', deviceId: 'local', currentDirectoryVersionId: 'D',
      isolationPolicy: 'parallel', revision: 1, createdAt: 1000, updatedAt: 1000,
    })
  })
  assert.equal(pointer.revision, 1)
  assert.equal(storage.transaction(tx => tx.directories.findPointer('U', 'W', 'local'))?.currentDirectoryVersionId, 'D')
  assert.equal(storage.transaction(tx => tx.directories.findVersion('U', 'D'))?.canonicalPath, 'test-host-path')
  assert.equal(storage.transaction(tx => tx.directories.findAuthorization('D'))?.trustState, 'untrusted')
  assert.equal(storage.transaction(tx => tx.directories.listPointersByDevice('local')).length, 1)
  assert.equal(storage.transaction(tx => tx.directories.findPointerByWorkspace('U', 'W')).length, 1)
  const trusted = storage.transaction(tx => tx.directories.updateAuthorization('D', 1, {
    trustState: 'trusted', trustRevision: 2, updatedAt: 2000,
  }))
  assert.deepEqual([trusted?.trustState, trusted?.trustRevision], ['trusted', 2])
  assert.equal(storage.transaction(tx => tx.directories.updateAuthorization('D', 1, {
    trustState: 'untrusted', updatedAt: 3000,
  })), undefined)
  const moved = storage.transaction(tx => tx.directories.updatePointer('U', 'W', 'local', 1, {
    isolationPolicy: 'serial', updatedAt: 2000,
  }))
  assert.deepEqual([moved?.isolationPolicy, moved?.revision], ['serial', 2])
  assert.equal(storage.transaction(tx => tx.directories.updatePointer('U', 'W', 'local', 1, {
    updatedAt: 3000,
  })), undefined)

  const grant = {
    tokenHash: 'a'.repeat(64), ownerId: 'U', deviceId: 'local', sessionRef: 'instance:credential',
    purpose: 'bind', targetWorkspaceId: 'W', canonicalPath: 'test-host-path', directoryIdentity: 'v1:vol:obj',
    displayName: '资料库', expiresAt: 2000, consumedAt: null, createdAt: 1000,
  }
  storage.transaction(tx => tx.directories.addGrant(grant))
  assert.equal(storage.transaction(tx => tx.directories.findGrant(grant.tokenHash))?.displayName, '资料库')
  assert.equal(storage.transaction(tx => tx.directories.consumeGrant(grant.tokenHash, 1500)), true)
  assert.equal(storage.transaction(tx => tx.directories.consumeGrant(grant.tokenHash, 1600)), false)
  assert.equal(storage.transaction(tx => tx.directories.findGrant(grant.tokenHash))?.consumedAt, 1500)

  storage.transaction(tx => tx.taskWorkspaces.add({
    taskId: 'T', directoryVersionId: 'D', trustRevision: 1, mode: 'staging', workRoot: 'test-work-root',
    baseRef: 'base-1', status: 'pending', errorCode: null, createdAt: 1000, updatedAt: 1000, cleanedAt: null,
  }))
  assert.equal(storage.transaction(tx => tx.taskWorkspaces.find('T'))?.status, 'pending')
  const ready = storage.transaction(tx => tx.taskWorkspaces.update('T', {
    status: 'ready', updatedAt: 2000,
  }))
  assert.deepEqual([ready?.status, ready?.mode, ready?.updatedAt], ['ready', 'staging', 2000])

  storage.transaction(tx => tx.workspaceChanges.add({
    id: 'CS', executionId: 'E', taskId: 'T', turnId: 'U1', status: 'pending',
    summaryJson: JSON.stringify({ added: 1, modified: 0, deleted: 0, total: 1 }), conflictsJson: null,
    revision: 1, appliedAt: null, createdAt: 1000, updatedAt: 1000,
  }))
  assert.equal(storage.transaction(tx => tx.workspaceChanges.findByExecution('E'))?.id, 'CS')
  assert.equal(storage.transaction(tx => tx.workspaceChanges.find('CS'))?.status, 'pending')
  const applied = storage.transaction(tx => tx.workspaceChanges.update('CS', 1, {
    status: 'applied', appliedAt: 2000, updatedAt: 2000,
  }))
  assert.deepEqual([applied?.status, applied?.revision, applied?.appliedAt], ['applied', 2, 2000])
  assert.equal(storage.transaction(tx => tx.workspaceChanges.update('CS', 1, { status: 'failed', updatedAt: 3000 })), undefined)
  assert.deepEqual(db.pragma('foreign_key_check'), [])
})

test('openStorage uses WAL, a busy timeout and synchronous NORMAL before migrating', async t => {
  const { filename, cleanup } = await profile(t)
  const storage = openStorage(filename, migrations)
  cleanup(storage.close)
  const reader = new Database(filename, { readonly: true })
  cleanup(() => reader.close())
  assert.equal(reader.pragma('journal_mode', { simple: true }), 'wal')
  assert.equal(reader.pragma('table_list').some(table => table.name === 'tool_decisions'), true)

  // Another connection holds a write lock; a short writer waits for the busy timeout instead of failing.
  const blocker = new Worker(`
    const { workerData, parentPort } = require('node:worker_threads')
    const Database = require(workerData.driver)
    const db = new Database(workerData.filename)
    db.exec('BEGIN IMMEDIATE')
    parentPort.postMessage('locked')
    setTimeout(() => { db.exec('COMMIT'); db.close() }, 120)
  `, { eval: true, workerData: { driver: requireStorage.resolve('better-sqlite3'), filename } })
  cleanup(() => blocker.terminate())
  await once(blocker, 'message')
  const started = Date.now()
  storage.transaction(() => {})
  assert.ok(Date.now() - started >= 80)
})

test('approval lifecycle methods preserve current revision and field semantics', async t => {
  const { setup, connect } = await profile(t)
  const { storage } = setup()
  const db = connect()
  db.exec(`
    INSERT INTO users (id, login_name, display_name, credential_ref, status, created_at)
      VALUES ('U', 'owner', 'Owner', 'cred', 'active', 1);
    INSERT INTO workspaces (id, owner_id, name, is_default, created_at, updated_at)
      VALUES ('W', 'U', '空间', 1, 1, 1);
    INSERT INTO agents (id, owner_id, status, created_at) VALUES ('A', 'U', 'draft', 1);
    INSERT INTO agent_versions (id, agent_id, version_no, name, spec_json, delivery_spec_json, digest, published_by, published_at)
      VALUES ('AV', 'A', 1, 'Pi', '{}', '{}', 'digest', 'U', 1);
    INSERT INTO requests (id, actor_id, operation, idempotency_key, request_hash, resource_id, receipt_json, accepted_at)
      VALUES ('REQ', 'U', 'tasks.submit', 'key', 'hash', 'T', '{}', 1);
    INSERT INTO tasks (id, request_id, owner_id, workspace_id, agent_version_id, goal, result, diagnostic_id,
      revision, accepted_at, updated_at)
      VALUES ('T', 'REQ', 'U', 'W', 'AV', '目标', 'pending', 'DIAG', 1, 1, 1);
    INSERT INTO sessions (id, task_id, last_sequence, replay_floor, created_at) VALUES ('S', 'T', 1, 1, 1);
    INSERT INTO turns (id, task_id, session_id, turn_no, request_id, status, created_at)
      VALUES ('TU', 'T', 'S', 1, 'REQ', 'pending', 1);
    INSERT INTO executions (id, task_id, session_id, turn_id, state, created_at)
      VALUES ('E', 'T', 'S', 'TU', 'Running', 1);
  `)

  const seedPending = (id, overrides = {}) => storage.transaction(tx => tx.approvals.create({
    id, executionId: 'E', commandId: 'CMD-' + id, generation: 'gen-' + id, requestId: 'req-' + id,
    toolName: 'fs.write', riskLevel: 'low', argumentsHash: 'a'.repeat(64), argumentSummary: 'write summary',
    requesterId: 'U', requestedAt: now - 10_000, expiresAt: now + 60_000, ...overrides,
  }))
  const pick = row => row && ({
    status: row.status, revision: row.revision, decidedAt: row.decidedAt, decisionReason: row.decisionReason,
  })

  // Bulk expiry leaves decided_at / decision_reason empty and does not bump revision.
  const bulkId = 'AP-EXPIRE-BULK'
  seedPending(bulkId, { expiresAt: now })
  const expiredBatch = storage.transaction(tx => tx.approvals.transitionPending(planBulkApprovalExpiry(now)))
  assert.deepEqual(pick(expiredBatch.find(row => row.id === bulkId)), {
    status: 'Expired', revision: 1, decidedAt: null, decisionReason: null,
  })

  const singleId = 'AP-EXPIRE-ONE'
  seedPending(singleId)
  const expiredOne = storage.transaction(tx => tx.approvals.transitionPending(planSingleApprovalExpiry(singleId, now)))
  assert.deepEqual(expiredOne.map(pick), [{
    status: 'Expired', revision: 1, decidedAt: now, decisionReason: 'approval_timed_out',
  }])
  assert.deepEqual(storage.transaction(tx => tx.approvals.transitionPending(planSingleApprovalExpiry(singleId, now + 1))), [])

  const cancelId = 'AP-CANCEL'
  seedPending(cancelId)
  const cancelledBatch = storage.transaction(tx => tx.approvals.transitionPending(planApprovalCancellation('E', now)))
  assert.deepEqual(cancelledBatch.map(row => row.id), [cancelId])
  assert.deepEqual(pick(cancelledBatch[0]), {
    status: 'Cancelled', revision: 1, decidedAt: now, decisionReason: 'execution_stopped',
  })

  const invalidateId = 'AP-INVALIDATE'
  seedPending(invalidateId)
  const invalidated = storage.transaction(tx => tx.approvals.transitionPending(
    planApprovalInvalidation(invalidateId, now, 'binding_changed'),
  ))
  assert.deepEqual(invalidated.map(pick), [{
    status: 'Invalidated', revision: 1, decidedAt: now, decisionReason: 'binding_changed',
  }])
  assert.deepEqual(storage.transaction(tx => tx.approvals.transitionPending(
    planApprovalInvalidation(invalidateId, now + 1, 'other_reason'),
  )), [])

  const claimId = 'AP-CLAIM'
  seedPending(claimId)
  const claims = storage.transaction(tx => [
    tx.approvals.claim({ id: 'CON-1', approvalId: claimId, revision: 1, now }),
    tx.approvals.claim({ id: 'CON-2', approvalId: claimId, revision: 1, now: now + 1 }),
  ])
  assert.deepEqual(claims, ['claimed', 'unavailable'])

  // decide requires expiresAt > notExpiredAfter, increments revision once and writes patch fields verbatim.
  const decideId = 'AP-DECIDE'
  seedPending(decideId, { expiresAt: now + 500 })
  const notExpiredPatch = { status: 'Approved', decidedAt: now + 20, decidedBy: 'U', decisionReason: 'approval_granted' }
  assert.equal(storage.transaction(tx => tx.approvals.decide({
    approvalId: decideId, expectedRevision: 1, notExpiredAfter: now + 500, patch: notExpiredPatch,
  })), undefined)
  assert.deepEqual(pick(storage.transaction(tx => tx.approvals.get(decideId))), {
    status: 'Pending', revision: 1, decidedAt: null, decisionReason: null,
  })
  const decided = storage.transaction(tx => tx.approvals.decide({
    approvalId: decideId, expectedRevision: 1, notExpiredAfter: now, patch: notExpiredPatch,
  }))
  assert.deepEqual(pick(decided), {
    status: 'Approved', revision: 2, decidedAt: now + 20, decisionReason: 'approval_granted',
  })
})

test('deliveries summary baseline', async t => {
  const { setup, connect } = await profile(t)
  const { storage } = setup()
  const db = connect()
  db.exec(`
    INSERT INTO users (id, login_name, display_name, credential_ref, status, created_at)
      VALUES ('U', 'owner', 'Owner', 'cred', 'active', 1);
    INSERT INTO workspaces (id, owner_id, name, is_default, created_at, updated_at)
      VALUES ('W', 'U', '空间', 1, 1, 1);
    INSERT INTO agents (id, owner_id, status, created_at) VALUES ('A', 'U', 'draft', 1);
    INSERT INTO agent_versions (id, agent_id, version_no, name, spec_json, delivery_spec_json, digest, published_by, published_at)
      VALUES ('AV', 'A', 1, 'Pi', '{}', '{}', 'digest', 'U', 1);
    INSERT INTO requests (id, actor_id, operation, idempotency_key, request_hash, resource_id, receipt_json, accepted_at)
      VALUES ('REQ-T', 'U', 'tasks.submit', 'key-task', 'hash', 'T', '{}', 1);
    INSERT INTO tasks (id, request_id, owner_id, workspace_id, agent_version_id, goal, result, diagnostic_id,
      revision, accepted_at, updated_at)
      VALUES ('T', 'REQ-T', 'U', 'W', 'AV', '目标', 'delivery_failed', 'DIAG', 1, 1, 1);
    INSERT INTO sessions (id, task_id, last_sequence, replay_floor, created_at) VALUES ('S', 'T', 0, 1, 1);
  `)

  const cases = [
    ['persist', 'candidate_persistence_failed'],
    ['publish', 'publish_failed'],
    ['other', 'other_code'],
    ['artifact', 'publish_failed'],
  ]
  const insertRequest = db.prepare(`INSERT INTO requests
    (id, actor_id, operation, idempotency_key, request_hash, resource_id, receipt_json, accepted_at)
    VALUES (?, 'U', 'tasks.continue', ?, 'hash', 'T', '{}', 1)`)
  const insertTurn = db.prepare(`INSERT INTO turns
    (id, task_id, session_id, turn_no, request_id, status, created_at)
    VALUES (?, 'T', 'S', ?, ?, 'delivery_failed', 1)`)
  const insertExecution = db.prepare(`INSERT INTO executions
    (id, task_id, session_id, turn_id, attempt_no, state, failure_phase, error_code, created_at)
    VALUES (?, 'T', 'S', ?, 1, 'Failed', 'delivery', ?, 1)`)
  const insertItem = db.prepare(`INSERT INTO delivery_items
    (id, task_id, execution_id, item_key, required, min_count, max_count, rule_json, status, reason_code)
    VALUES (?, 'T', ?, 'result', 1, 1, 1, '{}', 'pending', 'item_original_reason')`)

  cases.forEach(([suffix, errorCode], index) => {
    const turnNo = index + 1
    const requestId = 'REQ-' + suffix
    const turnId = 'TURN-' + suffix
    const executionId = 'E-' + suffix
    insertRequest.run(requestId, 'key-' + suffix)
    insertTurn.run(turnId, turnNo, requestId)
    insertExecution.run(executionId, turnId, errorCode)
    insertItem.run('DI-' + suffix, executionId)
  })

  // The available-artifact case otherwise satisfies every retry condition (publish_failed + Failed + delivery).
  const digest = 'b'.repeat(64)
  db.exec(`
    INSERT INTO snapshots (id, execution_id, kind, sequence, schema_version, content_json, digest, captured_at)
      VALUES ('SN-CTX-ART', 'E-artifact', 'context', 1, 1, '{}', 'digest-ctx', 1);
    INSERT INTO events (id, session_id, execution_id, turn_id, sequence, task_revision, event_type,
      source, source_key, payload_json, occurred_at, received_at)
      VALUES ('EV-ART', 'S', 'E-artifact', 'TURN-artifact', 1, 1, 'runtime.finished', 'adapter', 'EV-ART', '{}', 1, 1);
    INSERT INTO delivery_attempts (id, task_id, item_id, execution_id, source_event_id, source_file_id,
      source_ref, sha256, attempt_no, retry_of, trigger_kind, status, created_at)
      VALUES ('DA-ART', 'T', 'DI-artifact', 'E-artifact', 'EV-ART', 'FILE-ART', 'source-art',
        '${digest}', 1, NULL, 'initial', 'verified', 1);
    INSERT INTO artifacts (id, attempt_id, execution_id, item_id, source_file_id, source_event_id,
      sha256, name, media_type, size_bytes, object_ref, validation_json, availability, registered_at)
      VALUES ('AR-ART', 'DA-ART', 'E-artifact', 'DI-artifact', 'FILE-ART', 'EV-ART', '${digest}',
        'result.md', 'text/markdown', 12, 'object-art', '{}', 'available', 1);
  `)

  const summaryOf = executionId => storage.transaction(tx =>
    tx.deliveries.itemsForExecution(executionId).map(projectDeliverySummary))
    .map(item => ({ status: item.status, reason_code: item.reason_code, allowed_actions: item.allowed_actions }))
  assert.deepEqual(summaryOf('E-persist'), [{
    status: 'invalid', reason_code: 'candidate_persistence_failed', allowed_actions: [],
  }])
  assert.deepEqual(summaryOf('E-publish'), [{
    status: 'transfer_failed', reason_code: 'publish_failed', allowed_actions: ['retry_delivery'],
  }])
  assert.deepEqual(summaryOf('E-other'), [{
    status: 'transfer_failed', reason_code: 'other_code', allowed_actions: [],
  }])
  assert.deepEqual(summaryOf('E-artifact'), [{
    status: 'transfer_failed', reason_code: 'publish_failed', allowed_actions: ['preview', 'save_as'],
  }])
})

test('delivery write ports enforce item CAS and attempt status fences', async t => {
  const { setup, connect } = await profile(t)
  const { storage } = setup()
  const db = connect()
  const digest = 'c'.repeat(64)
  db.exec(`
    INSERT INTO users (id, login_name, display_name, credential_ref, status, created_at)
      VALUES ('U', 'owner', 'Owner', 'cred', 'active', 1);
    INSERT INTO workspaces (id, owner_id, name, is_default, created_at, updated_at)
      VALUES ('W', 'U', '空间', 1, 1, 1);
    INSERT INTO agents (id, owner_id, status, created_at) VALUES ('A', 'U', 'draft', 1);
    INSERT INTO agent_versions (id, agent_id, version_no, name, spec_json, delivery_spec_json, digest, published_by, published_at)
      VALUES ('AV', 'A', 1, 'Pi', '{}', '{}', 'digest', 'U', 1);
    INSERT INTO requests (id, actor_id, operation, idempotency_key, request_hash, resource_id, receipt_json, accepted_at)
      VALUES ('REQ', 'U', 'tasks.submit', 'key', 'hash', 'T', '{}', 1);
    INSERT INTO tasks (id, request_id, owner_id, workspace_id, agent_version_id, goal, result, diagnostic_id,
      revision, accepted_at, updated_at)
      VALUES ('T', 'REQ', 'U', 'W', 'AV', '目标', 'delivery_failed', 'DIAG', 1, 1, 1);
    INSERT INTO sessions (id, task_id, last_sequence, replay_floor, created_at) VALUES ('S', 'T', 0, 1, 1);
    INSERT INTO turns (id, task_id, session_id, turn_no, request_id, status, created_at)
      VALUES ('TU', 'T', 'S', 1, 'REQ', 'delivery_failed', 1);
    INSERT INTO executions (id, task_id, session_id, turn_id, attempt_no, state, failure_phase, error_code, created_at)
      VALUES ('E', 'T', 'S', 'TU', 1, 'Failed', 'delivery', 'publish_failed', 1);
    INSERT INTO events (id, session_id, execution_id, turn_id, sequence, task_revision, event_type,
      source, source_key, payload_json, occurred_at, received_at)
      VALUES ('EV', 'S', 'E', 'TU', 1, 1, 'runtime.finished', 'adapter', 'EV', '{}', 1, 1);
    INSERT INTO delivery_items (id, task_id, execution_id, item_key, required, min_count, max_count, rule_json, status, reason_code)
      VALUES ('DI-1', 'T', 'E', 'result', 1, 1, 1, '{}', 'pending', NULL),
             ('DI-2', 'T', 'E', 'extra-a', 0, 0, 1, '{}', 'pending', NULL),
             ('DI-3', 'T', 'E', 'extra-b', 0, 0, 1, '{}', 'pending', NULL);
    INSERT INTO delivery_attempts (id, task_id, item_id, execution_id, source_event_id, source_file_id,
      source_ref, sha256, attempt_no, trigger_kind, status, created_at)
      VALUES ('DA-1', 'T', 'DI-1', 'E', 'EV', 'FILE-1', 'source-1', '${digest}', 1, 'initial', 'uploading', 1),
             ('DA-2', 'T', 'DI-2', 'E', 'EV', 'FILE-2', 'source-2', '${digest}', 1, 'initial', 'failed', 1),
             ('DA-3', 'T', 'DI-3', 'E', 'EV', 'FILE-3', 'source-3', '${digest}', 1, 'initial', 'uploading', 1);
  `)
  const itemRow = id => db.prepare('SELECT status, reason_code, revision FROM delivery_items WHERE id = ?').get(id)
  const attemptRow = id => db.prepare(
    'SELECT status, error_code, finished_at FROM delivery_attempts WHERE id = ?',
  ).get(id)

  // itemRecord exposes revision for CAS callers.
  assert.equal(storage.transaction(tx => tx.deliveries.item('E', 'DI-1')).revision, 1)

  // setItem succeeds only with the current revision and bumps revision once.
  assert.equal(storage.transaction(tx => tx.deliveries.setItem({
    itemId: 'DI-1', expectedRevision: 2, status: 'transferring', reasonCode: null,
  })), false)
  assert.deepEqual(itemRow('DI-1'), { status: 'pending', reason_code: null, revision: 1 })
  assert.equal(storage.transaction(tx => tx.deliveries.setItem({
    itemId: 'DI-1', expectedRevision: 1, status: 'transferring', reasonCode: null,
  })), true)
  assert.deepEqual(itemRow('DI-1'), { status: 'transferring', reason_code: null, revision: 2 })
  assert.equal(storage.transaction(tx => tx.deliveries.setItem({
    itemId: 'DI-1', expectedRevision: 1, status: 'verified', reasonCode: null,
  })), false)
  assert.deepEqual(itemRow('DI-1'), { status: 'transferring', reason_code: null, revision: 2 })

  // failItem rejects stale revisions and commits when the revision matches.
  assert.equal(storage.transaction(tx => tx.deliveries.failItem({
    itemId: 'DI-1', expectedRevision: 1, failure: { status: 'invalid', reason: 'invalid_delivery_name' },
  })), false)
  assert.deepEqual(itemRow('DI-1'), { status: 'transferring', reason_code: null, revision: 2 })
  assert.equal(storage.transaction(tx => tx.deliveries.failItem({
    itemId: 'DI-1', expectedRevision: 2, failure: { status: 'invalid', reason: 'invalid_delivery_name' },
  })), true)
  assert.deepEqual(itemRow('DI-1'), { status: 'invalid', reason_code: 'invalid_delivery_name', revision: 3 })

  // verify fences on attempt status: failed attempt with ['uploading'] returns false with no artifact or item write.
  const artifact = { id: 'AR-1', sizeBytes: 12, name: 'result.md', mediaType: 'text/markdown', now: 5000 }
  const validation = { utf8: true, digest_verified: true, size_verified: false }
  assert.equal(storage.transaction(tx => tx.deliveries.verify(
    { id: 'DA-2', taskId: 'T', itemId: 'DI-2', executionId: 'E', sourceFileId: 'FILE-2', sourceEventId: 'EV', sha256: digest },
    artifact, { expectedStatuses: ['uploading'], validation },
  )), false)
  assert.equal(db.prepare('SELECT count(*) AS n FROM artifacts').get().n, 0)
  assert.equal(attemptRow('DA-2').status, 'failed')
  assert.deepEqual(itemRow('DI-2'), { status: 'pending', reason_code: null, revision: 1 })

  // verify with empty expectedStatuses is a no-op false.
  assert.equal(storage.transaction(tx => tx.deliveries.verify(
    { id: 'DA-1', taskId: 'T', itemId: 'DI-1', executionId: 'E', sourceFileId: 'FILE-1', sourceEventId: 'EV', sha256: digest },
    artifact, { expectedStatuses: [], validation },
  )), false)
  assert.equal(db.prepare('SELECT count(*) AS n FROM artifacts').get().n, 0)

  // verify with matching attempt status writes attempt, artifact with planned validationJson, and verified item.
  assert.equal(storage.transaction(tx => tx.deliveries.verify(
    { id: 'DA-1', taskId: 'T', itemId: 'DI-1', executionId: 'E', sourceFileId: 'FILE-1', sourceEventId: 'EV', sha256: digest },
    artifact, { expectedStatuses: ['uploading'], validation },
  )), true)
  assert.deepEqual(attemptRow('DA-1'), { status: 'verified', error_code: null, finished_at: 5000 })
  assert.deepEqual(itemRow('DI-1'), { status: 'verified', reason_code: null, revision: 4 })
  const storedArtifact = db.prepare('SELECT object_ref, validation_json, availability, registered_at FROM artifacts WHERE id = ?').get('AR-1')
  assert.deepEqual(storedArtifact, {
    object_ref: 'source-1', validation_json: JSON.stringify(validation), availability: 'available', registered_at: 5000,
  })
  assert.equal(storage.transaction(tx => tx.deliveries.verify(
    { id: 'DA-1', taskId: 'T', itemId: 'DI-1', executionId: 'E', sourceFileId: 'FILE-1', sourceEventId: 'EV', sha256: digest },
    artifact, { expectedStatuses: ['uploading'], validation },
  )), false)
  assert.equal(db.prepare('SELECT count(*) AS n FROM artifacts').get().n, 1)

  // fail fences on attempt status when expectedStatuses is given and updates item on hit.
  assert.equal(storage.transaction(tx => tx.deliveries.fail(
    { id: 'DA-2', itemId: 'DI-2' }, { status: 'transfer_failed', reason: 'publish_failed' }, 6000, ['uploading'],
  )), false)
  assert.deepEqual(attemptRow('DA-2'), { status: 'failed', error_code: null, finished_at: null })
  assert.deepEqual(itemRow('DI-2'), { status: 'pending', reason_code: null, revision: 1 })
  assert.equal(storage.transaction(tx => tx.deliveries.fail(
    { id: 'DA-3', itemId: 'DI-3' }, { status: 'transfer_failed', reason: 'publish_failed' }, 6000, ['queued', 'uploading'],
  )), true)
  assert.deepEqual(attemptRow('DA-3'), { status: 'failed', error_code: 'publish_failed', finished_at: 6000 })
  assert.deepEqual(itemRow('DI-3'), { status: 'transfer_failed', reason_code: 'publish_failed', revision: 2 })
  assert.equal(storage.transaction(tx => tx.deliveries.fail(
    { id: 'DA-3', itemId: 'DI-3' }, { status: 'invalid', reason: 'other' }, 7000, ['uploading'],
  )), false)
  assert.deepEqual(itemRow('DI-3'), { status: 'transfer_failed', reason_code: 'publish_failed', revision: 2 })
})

test('executions markCommand returns CAS hit status without throwing on stale phase', async t => {
  const { setup, connect } = await profile(t)
  const { storage } = setup()
  const db = connect()
  db.exec(`
    INSERT INTO users (id, login_name, display_name, credential_ref, status, created_at)
      VALUES ('U', 'owner', 'Owner', 'cred', 'active', 1);
    INSERT INTO workspaces (id, owner_id, name, is_default, created_at, updated_at)
      VALUES ('W', 'U', '空间', 1, 1, 1);
    INSERT INTO agents (id, owner_id, status, created_at) VALUES ('A', 'U', 'draft', 1);
    INSERT INTO agent_versions (id, agent_id, version_no, name, spec_json, delivery_spec_json, digest, published_by, published_at)
      VALUES ('AV', 'A', 1, 'Pi', '{}', '{}', 'digest', 'U', 1);
    INSERT INTO requests (id, actor_id, operation, idempotency_key, request_hash, resource_id, receipt_json, accepted_at)
      VALUES ('REQ', 'U', 'tasks.submit', 'key', 'hash', 'T', '{}', 1);
    INSERT INTO tasks (id, request_id, owner_id, workspace_id, agent_version_id, goal, result, diagnostic_id,
      revision, accepted_at, updated_at)
      VALUES ('T', 'REQ', 'U', 'W', 'AV', '目标', 'pending', 'DIAG', 1, 1, 1);
    INSERT INTO sessions (id, task_id, last_sequence, replay_floor, created_at) VALUES ('S', 'T', 0, 1, 1);
    INSERT INTO turns (id, task_id, session_id, turn_no, request_id, status, created_at)
      VALUES ('TU', 'T', 'S', 1, 'REQ', 'pending', 1);
    INSERT INTO executions (id, task_id, session_id, turn_id, state, created_at)
      VALUES ('E', 'T', 'S', 'TU', 'Running', 1);
    INSERT INTO commands (id, execution_id, kind, dedupe_key, phase, payload_json, revision, created_at)
      VALUES ('CMD-INT', 'E', 'interrupt', 'stop', 'pending', '{"reason":"user_request"}', 1, 1);
  `)

  const first = storage.transaction(tx =>
    tx.executions.markCommand('CMD-INT', 'sending', 'pending', { generation: 'g-1', now: 100 }))
  assert.equal(first, true)
  const readRow = () => db.prepare('SELECT phase, generation, sent_at AS sentAt FROM commands WHERE id = ?').get('CMD-INT')
  assert.deepEqual(readRow(), { phase: 'sending', generation: 'g-1', sentAt: 100 })

  const second = storage.transaction(tx =>
    tx.executions.markCommand('CMD-INT', 'sending', 'pending', { generation: 'g-2', now: 200 }))
  assert.equal(second, false)
  assert.deepEqual(readRow(), { phase: 'sending', generation: 'g-1', sentAt: 100 })
})

test('lease renew and release fence on optional expectedEpoch and release once', async t => {
  const { setup, connect } = await profile(t)
  const { storage } = setup()
  const db = connect()
  db.exec(`
    INSERT INTO users (id, login_name, display_name, credential_ref, status, created_at)
      VALUES ('U', 'owner', 'Owner', 'cred', 'active', 1);
    INSERT INTO workspaces (id, owner_id, name, is_default, created_at, updated_at)
      VALUES ('W', 'U', '空间', 1, 1, 1);
    INSERT INTO agents (id, owner_id, status, created_at) VALUES ('A', 'U', 'draft', 1);
    INSERT INTO agent_versions (id, agent_id, version_no, name, spec_json, delivery_spec_json, digest, published_by, published_at)
      VALUES ('AV', 'A', 1, 'Pi', '{}', '{}', 'digest', 'U', 1);
    INSERT INTO requests (id, actor_id, operation, idempotency_key, request_hash, resource_id, receipt_json, accepted_at)
      VALUES ('REQ', 'U', 'tasks.submit', 'key', 'hash', 'T', '{}', 1);
    INSERT INTO tasks (id, request_id, owner_id, workspace_id, agent_version_id, goal, result, diagnostic_id,
      revision, accepted_at, updated_at)
      VALUES ('T', 'REQ', 'U', 'W', 'AV', '目标', 'pending', 'DIAG', 1, 1, 1);
    INSERT INTO sessions (id, task_id, last_sequence, replay_floor, created_at) VALUES ('S', 'T', 0, 1, 1);
    INSERT INTO turns (id, task_id, session_id, turn_no, request_id, status, created_at)
      VALUES ('TU', 'T', 'S', 1, 'REQ', 'pending', 1);
    INSERT INTO executions (id, task_id, session_id, turn_id, state, created_at)
      VALUES ('E', 'T', 'S', 'TU', 'Running', 1);
    INSERT INTO leases (id, execution_id, worker_id, epoch, claimed_at, heartbeat_at, expires_at)
      VALUES ('L-EPOCH', 'E', 'worker-1', 3, 100, 200, 1000);
    INSERT INTO slot_holds (lease_id, scope_kind, scope_id, slot_no) VALUES ('L-EPOCH', 'system', 'local', 1);
  `)
  const readLease = () => storage.transaction(tx => tx.leases.find('L-EPOCH'))
  const readHold = () => storage.transaction(tx => tx.leases.holds('L-EPOCH'))[0]

  assert.equal(storage.transaction(tx => tx.leases.release('E', now, 2)), false)
  assert.equal(readLease().releasedAt, null)
  assert.equal(readHold().releasedAt, null)
  assert.equal(storage.transaction(tx => tx.leases.renew('E', now, now + 5_000, 2)), false)
  assert.equal(readLease().heartbeatAt, 200)
  assert.equal(readLease().expiresAt, 1000)

  assert.equal(storage.transaction(tx => tx.leases.renew('E', now, now + 5_000, 3)), true)
  assert.equal(readLease().heartbeatAt, now)
  assert.equal(readLease().expiresAt, now + 5_000)
  assert.equal(readLease().releasedAt, null)

  assert.equal(storage.transaction(tx => tx.leases.release('E', now + 10, 3)), true)
  assert.equal(readLease().releasedAt, now + 10)
  assert.equal(readHold().releasedAt, now + 10)
  assert.equal(storage.transaction(tx => tx.leases.current('E')), undefined)
  assert.equal(storage.transaction(tx => tx.leases.release('E', now + 20, 3)), false)
})

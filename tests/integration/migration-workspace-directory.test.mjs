// Migration coverage for workspace directory tables, rebuilt leases/executions and legacy data preservation.
import assert from 'node:assert/strict'
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { openStorage } from '@mofang/storage/sqlite'
import { migrationExpectations, migrationsDir as migrations } from '../support/migration-schema.mjs'

const requireStorage = createRequire(resolve('packages/storage/package.json'))
const Database = requireStorage('better-sqlite3')
const { migrations: migrationCount, tables: expectedSchema } = await migrationExpectations()
const tableCount = expectedSchema.size

async function tempDatabase(t) {
  const folder = await mkdtemp(join(tmpdir(), 'mofang-workspace-migration-'))
  const cleanups = []
  t.after(async () => {
    for (const cleanup of cleanups.reverse()) await cleanup()
    await rm(folder, { recursive: true, force: true })
  })
  return { folder, filename: join(folder, 'test.sqlite'), cleanup: callback => cleanups.push(callback) }
}

function connect(filename, cleanup) {
  const db = new Database(filename)
  db.pragma('foreign_keys = ON')
  cleanup(() => db.close())
  return db
}

async function legacyMigrations(folder, count) {
  const target = join(folder, `migrations-${count}`)
  await mkdir(join(target, 'meta'), { recursive: true })
  const journal = JSON.parse(await readFile(join(migrations, 'meta', '_journal.json'), 'utf8'))
  const entries = journal.entries.slice(0, count)
  await writeFile(join(target, 'meta', '_journal.json'), JSON.stringify({ ...journal, entries }))
  for (const { tag } of entries) await copyFile(join(migrations, tag + '.sql'), join(target, tag + '.sql'))
  return target
}

const digest = 'a'.repeat(64)

function seedLegacyData(db) {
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
      VALUES ('REQ-1', 'U-1', 'tasks.submit', 'key-1', 'hash-1', 'T-1', '{"task_id":"T-1"}', 1000);
    INSERT INTO tasks (id, request_id, owner_id, workspace_id, agent_version_id, goal, instructions, result,
      diagnostic_id, revision, accepted_at, updated_at)
      VALUES ('T-1', 'REQ-1', 'U-1', 'W-1', 'AV-1', '目标', '说明', 'delivered', 'DIAG-1', 3, 1000, 2000);
    INSERT INTO sessions (id, task_id, last_sequence, replay_floor, created_at)
      VALUES ('S-1', 'T-1', 2, 1, 1000);
    INSERT INTO turns (id, task_id, session_id, turn_no, request_id, status, created_at)
      VALUES ('U-1', 'T-1', 'S-1', 1, 'REQ-1', 'delivered', 1000);
    INSERT INTO executions (id, task_id, session_id, turn_id, attempt_no, state, runtime_outcome, failure_phase,
      revision, created_at, started_at, runtime_ended_at, finished_at)
      VALUES ('E-1', 'T-1', 'S-1', 'U-1', 1, 'Succeeded', 'normal', NULL, 4, 1000, 1100, 1500, 2000);
    INSERT INTO leases (id, execution_id, worker_id, epoch, claimed_at, heartbeat_at, expires_at)
      VALUES ('L-1', 'E-1', 'worker', 1, 1000, 1000, 2000);
    INSERT INTO slot_holds (lease_id, scope_kind, scope_id, slot_no)
      VALUES ('L-1', 'system', 'local', 1), ('L-1', 'workspace', 'W-1', 1), ('L-1', 'engine', 'pi', 1);
  `)
}

test('a fresh database creates the workspace directory tables with strict checks and constraints', async t => {
  const { filename, cleanup } = await tempDatabase(t)
  openStorage(filename, migrations).close()
  const db = connect(filename, cleanup)
  assert.equal(db.pragma('integrity_check', { simple: true }), 'ok')
  assert.deepEqual(db.pragma('foreign_key_check'), [])
  const tables = db.pragma('table_list').filter(table => table.schema === 'main' &&
    !table.name.startsWith('sqlite_') && table.name !== '__drizzle_migrations')
  assert.equal(tables.length, tableCount)
  assert.ok(tables.every(table => table.strict === 1), 'every table remains STRICT')
  for (const name of ['workspace_directory_versions', 'workspace_directory_authorizations', 'workspace_directories',
    'directory_grants', 'task_workspaces', 'workspace_changesets']) {
    assert.equal(tables.some(table => table.name === name), true, name)
  }
  assert.equal(db.prepare('SELECT count(*) AS n FROM __drizzle_migrations').get().n, migrationCount)

  db.exec(`
    INSERT INTO users (id, login_name, display_name, credential_ref, status, created_at)
      VALUES ('U-1', 'owner', 'Owner', 'cred-1', 'active', 1),
             ('U-2', 'other', 'Other', 'cred-2', 'active', 1);
    INSERT INTO workspaces (id, owner_id, name, is_default, created_at, updated_at)
      VALUES ('W-1', 'U-1', '空间一', 1, 1, 1), ('W-2', 'U-2', '空间二', 0, 1, 1);
    INSERT INTO agents (id, owner_id, status, created_at) VALUES ('A-1', 'U-1', 'draft', 1);
    INSERT INTO agent_versions (id, agent_id, version_no, name, spec_json, delivery_spec_json, digest, published_by, published_at)
      VALUES ('AV-1', 'A-1', 1, 'Pi', '{}', '{}', 'digest-1', 'U-1', 1);
    UPDATE agents SET status = 'active', current_version_id = 'AV-1' WHERE id = 'A-1';
    INSERT INTO requests (id, actor_id, operation, idempotency_key, request_hash, resource_id, receipt_json, accepted_at)
      VALUES ('REQ-1', 'U-1', 'tasks.submit', 'key-1', 'hash-1', 'T-1', '{}', 1),
             ('REQ-2', 'U-1', 'tasks.submit', 'key-2', 'hash-2', 'T-2', '{}', 1);
    INSERT INTO tasks (id, request_id, owner_id, workspace_id, agent_version_id, goal, result, diagnostic_id,
      revision, accepted_at, updated_at)
      VALUES ('T-1', 'REQ-1', 'U-1', 'W-1', 'AV-1', '目标', 'pending', 'DIAG-1', 1, 1, 1),
             ('T-2', 'REQ-2', 'U-1', 'W-1', 'AV-1', '目标二', 'pending', 'DIAG-2', 1, 1, 1);
    INSERT INTO sessions (id, task_id, last_sequence, replay_floor, created_at) VALUES ('S-1', 'T-1', 1, 1, 1), ('S-2', 'T-2', 1, 1, 1);
    INSERT INTO turns (id, task_id, session_id, turn_no, request_id, status, created_at)
      VALUES ('U-1', 'T-1', 'S-1', 1, 'REQ-1', 'pending', 1), ('U-2', 'T-2', 'S-2', 1, 'REQ-2', 'pending', 1);
    INSERT INTO executions (id, task_id, session_id, turn_id, attempt_no, state, failure_phase, created_at)
      VALUES ('E-1', 'T-1', 'S-1', 'U-1', 1, 'Failed', 'preparation', 1), ('E-2', 'T-2', 'S-2', 'U-2', 1, 'Queued', NULL, 1);
  `)

  // Directory versions require a matching workspace owner and a known kind.
  const addVersion = db.prepare(`INSERT INTO workspace_directory_versions
    (id, workspace_id, owner_id, device_id, kind, canonical_path, display_name, directory_identity, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)`)
  addVersion.run('D-1', 'W-1', 'U-1', 'local', 'default', 'test-path-a', '目录一', 'v1:vol:obj-a')
  addVersion.run('D-2', 'W-2', 'U-2', 'local', 'selected', 'test-path-b', '目录二', 'v1:vol:obj-b')
  assert.throws(() => addVersion.run('D-bad-owner', 'W-1', 'U-2', 'other-device', 'default', 'p', 'n', 'f'),
    { code: 'SQLITE_CONSTRAINT_FOREIGNKEY' })
  assert.throws(() => addVersion.run('D-bad-kind', 'W-1', 'U-1', 'other', 'managed', 'p', 'n', 'f'),
    { code: 'SQLITE_CONSTRAINT_CHECK' })

  // Authorizations enforce the trust vocabulary and positive trust revisions.
  const addAuthorization = db.prepare(`INSERT INTO workspace_directory_authorizations
    (directory_version_id, trust_state, availability, updated_at) VALUES (?, ?, ?, 1)`)
  addAuthorization.run('D-1', 'trusted', 'available')
  addAuthorization.run('D-2', 'untrusted', 'available')
  assert.throws(() => addAuthorization.run('D-1', 'untrusted', 'available'),
    { code: 'SQLITE_CONSTRAINT_PRIMARYKEY' })
  assert.throws(() => addAuthorization.run('D-2', 'missing', 'available'), { code: 'SQLITE_CONSTRAINT_CHECK' })
  assert.throws(() => addAuthorization.run('D-2', 'untrusted', 'gone'), { code: 'SQLITE_CONSTRAINT_CHECK' })
  assert.throws(() => db.prepare(`INSERT INTO workspace_directory_authorizations
    (directory_version_id, trust_state, trust_revision, availability, updated_at)
    VALUES ('D-2', 'trusted', 0, 'available', 1)`).run(), { code: 'SQLITE_CONSTRAINT_CHECK' })

  // Pointers select one version per workspace+device; policies stay parallel/serial and versions must match scope.
  const addPointer = db.prepare(`INSERT INTO workspace_directories
    (workspace_id, owner_id, device_id, current_directory_version_id, isolation_policy, revision, created_at, updated_at)
    VALUES (?, ?, 'local', ?, ?, 1, 1, 1)`)
  addPointer.run('W-1', 'U-1', 'D-1', 'parallel')
  addPointer.run('W-2', 'U-2', 'D-2', 'serial')
  assert.throws(() => db.prepare(`INSERT INTO workspace_directories
    (workspace_id, owner_id, device_id, current_directory_version_id, isolation_policy, revision, created_at, updated_at)
    VALUES ('W-1', 'U-1', 'other', 'D-2', 'parallel', 1, 1, 1)`).run(), { code: 'SQLITE_CONSTRAINT_FOREIGNKEY' })
  assert.throws(() => db.prepare(`INSERT INTO workspace_directories
    (workspace_id, owner_id, device_id, current_directory_version_id, isolation_policy, revision, created_at, updated_at)
    VALUES ('W-1', 'U-2', 'other', 'D-1', 'parallel', 1, 1, 1)`).run(), { code: 'SQLITE_CONSTRAINT_FOREIGNKEY' })
  assert.throws(() => addPointer.run('W-1', 'U-1', 'D-1', 'shared'), { code: 'SQLITE_CONSTRAINT_CHECK' })
  assert.throws(() => db.prepare(`INSERT INTO workspace_directories
    (workspace_id, owner_id, device_id, current_directory_version_id, isolation_policy, revision, created_at, updated_at)
    VALUES ('W-1', 'U-1', 'other', 'D-1', 'parallel', 1, 2, 1)`).run(), { code: 'SQLITE_CONSTRAINT_CHECK' })

  // Grants carry purpose/target pairing, session scope and only token digests.
  const addGrant = db.prepare(`INSERT INTO directory_grants
    (token_hash, owner_id, device_id, session_ref, purpose, target_workspace_id, canonical_path,
      directory_identity, display_name, expires_at, consumed_at, created_at)
    VALUES (?, 'U-1', 'local', 'instance:credential', ?, ?, 'test-path-a', 'v1:vol:obj-a', '目录一', 100, ?, 1)`)
  addGrant.run(digest, 'bind', 'W-1', null)
  assert.throws(() => addGrant.run('f'.repeat(64), 'create', 'W-1', null), { code: 'SQLITE_CONSTRAINT_CHECK' })
  assert.throws(() => addGrant.run('e'.repeat(64), 'bind', null, null), { code: 'SQLITE_CONSTRAINT_CHECK' })
  assert.throws(() => addGrant.run('short', 'bind', 'W-1', null), { code: 'SQLITE_CONSTRAINT_CHECK' })
  assert.throws(() => db.prepare(`INSERT INTO directory_grants
    (token_hash, owner_id, device_id, session_ref, purpose, target_workspace_id, canonical_path,
      directory_identity, display_name, expires_at, created_at)
    VALUES (?, 'missing', 'local', 'i:c', 'bind', 'W-1', 'p', 'f', 'n', 100, 1)`).run('d'.repeat(64)),
  { code: 'SQLITE_CONSTRAINT_FOREIGNKEY' })

  // Task workspaces pin the directory version and trust revision used by the accepted turn.
  const addTaskWorkspace = db.prepare(`INSERT INTO task_workspaces
    (task_id, directory_version_id, mode, work_root, base_ref, status, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, 1, 1)`)
  addTaskWorkspace.run('T-1', 'D-1', 'staging', 'test-work-root', 'base-1', 'ready')
  addTaskWorkspace.run('T-2', 'D-1', 'worktree', 'test-work-root-2', 'base-2', 'ready')
  assert.throws(() => addTaskWorkspace.run('missing-task', 'D-1', 'staging', 'p', 'b', 'ready'),
    { code: 'SQLITE_CONSTRAINT_FOREIGNKEY' })
  assert.throws(() => addTaskWorkspace.run('T-1', 'D-1', 'staging', 'p', 'b', 'ready'),
    { code: 'SQLITE_CONSTRAINT_PRIMARYKEY' })
  assert.throws(() => db.prepare(`INSERT INTO task_workspaces
    (task_id, directory_version_id, mode, status, created_at, updated_at)
    VALUES ('missing-task', 'D-1', 'copy', 'ready', 1, 1)`).run(), { code: 'SQLITE_CONSTRAINT_CHECK' })
  assert.throws(() => db.prepare(`INSERT INTO task_workspaces
    (task_id, directory_version_id, trust_revision, mode, status, created_at, updated_at)
    VALUES ('missing-task', 'D-1', 0, 'staging', 'ready', 1, 1)`).run(), { code: 'SQLITE_CONSTRAINT_CHECK' })

  // Changesets require matching execution/task/turn ownership and one row per execution.
  const addChangeset = db.prepare(`INSERT INTO workspace_changesets
    (id, execution_id, task_id, turn_id, status, summary_json, conflicts_json, revision, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, 1, 1, 1)`)
  const summary = JSON.stringify({ added: 1, modified: 0, deleted: 0, total: 1 })
  addChangeset.run('CS-1', 'E-1', 'T-1', 'U-1', 'pending', summary, null)
  assert.throws(() => addChangeset.run('CS-dup', 'E-1', 'T-1', 'U-1', 'pending', summary, null),
    { code: 'SQLITE_CONSTRAINT_UNIQUE' })
  assert.throws(() => addChangeset.run('CS-bad-task', 'E-2', 'T-1', 'U-2', 'pending', summary, null),
    { code: 'SQLITE_CONSTRAINT_FOREIGNKEY' })
  assert.throws(() => addChangeset.run('CS-bad-turn', 'E-2', 'T-2', 'U-1', 'pending', summary, null),
    { code: 'SQLITE_CONSTRAINT_FOREIGNKEY' })
  assert.throws(() => addChangeset.run('CS-bad-status', 'E-2', 'T-2', 'U-2', 'unknown', summary, null),
    { code: 'SQLITE_CONSTRAINT_CHECK' })
  assert.throws(() => addChangeset.run('CS-bad-json', 'E-2', 'T-2', 'U-2', 'pending', 'not-json', null),
    { code: 'SQLITE_CONSTRAINT_CHECK' })

  // The retired workspace failure phase is rejected at the database level.
  assert.throws(() => db.prepare(`UPDATE executions SET state = 'Failed', failure_phase = 'workspace' WHERE id = 'E-1'`).run(),
    { code: 'SQLITE_CONSTRAINT_CHECK' })

  // Lease slots now include the physical-directory scope.
  db.exec(`INSERT INTO leases (id, execution_id, worker_id, epoch, claimed_at, heartbeat_at, expires_at)
    VALUES ('L-1', 'E-1', 'worker', 1, 1, 1, 100), ('L-2', 'E-2', 'worker', 1, 1, 1, 100)`)
  const addHold = db.prepare('INSERT INTO slot_holds (lease_id, scope_kind, scope_id, slot_no) VALUES (?, ?, ?, ?)')
  addHold.run('L-1', 'directory', 'D-1', 1)
  assert.throws(() => addHold.run('L-2', 'directory', 'D-1', 1), { code: 'SQLITE_CONSTRAINT_UNIQUE' })
  addHold.run('L-2', 'directory', 'D-2', 1)
  assert.throws(() => addHold.run('L-2', 'cluster', 'local', 1), { code: 'SQLITE_CONSTRAINT_CHECK' })
  assert.deepEqual(db.pragma('foreign_key_check'), [])
})

test('upgrades from the previous migration in place, preserving leases, executions and historical task data', async t => {
  const { folder, filename, cleanup } = await tempDatabase(t)
  const legacy = await legacyMigrations(folder, migrationCount - 1)
  openStorage(filename, legacy).close()
  const legacyDb = connect(filename, cleanup)
  assert.equal(legacyDb.prepare('SELECT count(*) AS n FROM __drizzle_migrations').get().n, migrationCount - 1)
  seedLegacyData(legacyDb)
  const before = {
    execution: legacyDb.prepare("SELECT * FROM executions WHERE id = 'E-1'").get(),
    holds: legacyDb.prepare("SELECT * FROM slot_holds WHERE lease_id = 'L-1' ORDER BY scope_kind").all(),
    task: legacyDb.prepare("SELECT * FROM tasks WHERE id = 'T-1'").get(),
    request: legacyDb.prepare("SELECT * FROM requests WHERE id = 'REQ-1'").get(),
  }
  legacyDb.close()

  openStorage(filename, migrations).close()
  // Reopening an upgraded database is a no-op and must stay healthy.
  openStorage(filename, migrations).close()

  const upgraded = connect(filename, cleanup)
  assert.equal(upgraded.prepare('SELECT count(*) AS n FROM __drizzle_migrations').get().n, migrationCount)
  assert.equal(upgraded.pragma('integrity_check', { simple: true }), 'ok')
  assert.deepEqual(upgraded.pragma('foreign_key_check'), [])
  const tables = upgraded.pragma('table_list').filter(table => table.schema === 'main' &&
    !table.name.startsWith('sqlite_') && table.name !== '__drizzle_migrations')
  assert.equal(tables.length, tableCount)
  assert.ok(tables.every(table => table.strict === 1), 'rebuilt and new tables stay STRICT')

  assert.deepEqual(upgraded.prepare("SELECT * FROM executions WHERE id = 'E-1'").get(), before.execution)
  assert.deepEqual(upgraded.prepare("SELECT * FROM slot_holds WHERE lease_id = 'L-1' ORDER BY scope_kind").all(), before.holds)
  assert.deepEqual(upgraded.prepare("SELECT * FROM tasks WHERE id = 'T-1'").get(), before.task)
  assert.deepEqual(upgraded.prepare("SELECT * FROM requests WHERE id = 'REQ-1'").get(), before.request)
  const indexes = new Set(upgraded.prepare("SELECT name FROM sqlite_schema WHERE type = 'index' AND name NOT LIKE 'sqlite_%'")
    .all().map(row => row.name))
  for (const name of [
    'occupied_slot', 'one_live_lease', 'stale_leases', 'execution_queue', 'one_active_attempt',
    'executions_id_task_id_unique', 'executions_id_turn_id_unique', 'executions_id_session_id_unique',
    'workspace_directories_by_owner', 'workspace_directory_versions_scope', 'workspace_changesets_execution_id_unique',
  ]) assert.equal(indexes.has(name), true, name)

  // The workspace failure phase stays rejected after the upgrade; preparation remains valid.
  const executions = upgraded.prepare(`UPDATE executions SET state = 'Failed', failure_phase = ? WHERE id = 'E-1'`)
  assert.throws(() => executions.run('workspace'), { code: 'SQLITE_CONSTRAINT_CHECK' })
  executions.run('preparation')
  assert.equal(upgraded.prepare("SELECT failure_phase FROM executions WHERE id = 'E-1'").get().failure_phase, 'preparation')
  assert.equal(upgraded.prepare('SELECT count(*) AS n FROM workspace_directories').get().n, 0)
  upgraded.close()

  // Repository reads still return historical workspace data without creating any directory binding.
  const storage = openStorage(filename, migrations)
  const read = storage.transaction(tx => {
    const workspace = tx.workspaces.findOwned('U-1', 'W-1')
    const pointer = tx.directories.findPointer('U-1', 'W-1', 'local')
    return { workspaceId: workspace?.id, name: workspace?.name, revision: workspace?.revision, pointer }
  })
  assert.deepEqual(read, { workspaceId: 'W-1', name: '默认空间', revision: 1, pointer: undefined })
  storage.close()
})

test('upgrades a 0015 database through the directory domain and changeset migrations', async t => {
  const { folder, filename, cleanup } = await tempDatabase(t)
  // Journal entries 0000..0015 are 16 migrations; the legacy directory tables came from 0014.
  const legacy = await legacyMigrations(folder, 16)
  openStorage(filename, legacy).close()
  const legacyDb = connect(filename, cleanup)
  assert.equal(legacyDb.prepare('SELECT count(*) AS n FROM __drizzle_migrations').get().n, 16)
  seedLegacyData(legacyDb)
  legacyDb.exec(`
    INSERT INTO workspaces (id, owner_id, name, is_default, created_at, updated_at)
      VALUES ('W-2', 'U-1', 'Second', 0, 100, 100);
    INSERT INTO requests (id, actor_id, operation, idempotency_key, request_hash, resource_id, receipt_json, accepted_at)
      VALUES ('REQ-2', 'U-1', 'tasks.submit', 'key-2', 'hash-2', 'T-2', '{"task_id":"T-2"}', 1000),
             ('REQ-3', 'U-1', 'tasks.submit', 'key-3', 'hash-3', 'T-1', '{"task_id":"T-1"}', 1500);
    INSERT INTO tasks (id, request_id, owner_id, workspace_id, agent_version_id, goal, result, diagnostic_id,
      revision, accepted_at, updated_at)
      VALUES ('T-2', 'REQ-2', 'U-1', 'W-1', 'AV-1', 'Goal two', 'delivered', 'DIAG-2', 1, 1000, 2000);
    INSERT INTO turns (id, task_id, session_id, turn_no, request_id, status, created_at)
      VALUES ('U-2', 'T-1', 'S-1', 2, 'REQ-3', 'delivered', 1500);
    INSERT INTO executions (id, task_id, session_id, turn_id, attempt_no, state, failure_phase, revision,
      created_at, started_at, finished_at)
      VALUES ('E-2', 'T-1', 'S-1', 'U-2', 1, 'Failed', 'workspace', 4, 1500, 1100, 1600);
    INSERT INTO workspace_directories (id, workspace_id, owner_id, device_id, kind, canonical_path, display_name,
      fingerprint, trust_state, isolation_policy, revision, created_at, updated_at)
      VALUES ('D-1', 'W-1', 'U-1', 'local', 'default', 'legacy-path-a', 'Legacy A', 'v1:vol:obj-a', 'trusted', 'direct', 2, 100, 200),
             ('D-2', 'W-2', 'U-1', 'local', 'selected', 'legacy-path-b', 'Legacy B', 'v1:vol:obj-b', 'missing', 'serial', 1, 100, 100);
    INSERT INTO directory_grants (token_hash, owner_id, device_id, canonical_path, display_name, expires_at, consumed_at, created_at)
      VALUES ('${'c'.repeat(64)}', 'U-1', 'local', 'legacy-path-a', 'Legacy A', 400, NULL, 100);
    INSERT INTO task_workspaces (task_id, workspace_dir_id, mode, work_root, base_ref, status, created_at, updated_at)
      VALUES ('T-1', 'D-1', 'direct', 'legacy-root', 'base-1', 'ready', 100, 200),
             ('T-2', 'D-1', 'staging', 'legacy-root-2', 'base-2', 'ready', 100, 200);
    INSERT INTO workspace_changesets (id, execution_id, task_id, turn_id, status, summary_json, conflicts_json,
      revision, created_at, updated_at)
      VALUES ('CS-1', 'E-1', 'T-1', 'U-1', 'pending',
        '{"added":1,"modified":0,"deleted":0,"total":1}', NULL, 1, 1000, 1000);
  `)
  const before = {
    request: legacyDb.prepare("SELECT * FROM requests WHERE id = 'REQ-1'").get(),
    task: legacyDb.prepare("SELECT * FROM tasks WHERE id = 'T-1'").get(),
    session: legacyDb.prepare("SELECT * FROM sessions WHERE id = 'S-1'").get(),
    turn: legacyDb.prepare("SELECT * FROM turns WHERE id = 'U-1'").get(),
  }
  legacyDb.close()

  openStorage(filename, migrations).close()
  openStorage(filename, migrations).close()

  const upgraded = connect(filename, cleanup)
  assert.equal(upgraded.prepare('SELECT count(*) AS n FROM __drizzle_migrations').get().n, migrationCount)
  assert.equal(upgraded.pragma('integrity_check', { simple: true }), 'ok')
  assert.deepEqual(upgraded.pragma('foreign_key_check'), [])
  const tables = upgraded.pragma('table_list').filter(table => table.schema === 'main' &&
    !table.name.startsWith('sqlite_') && table.name !== '__drizzle_migrations')
  assert.equal(tables.length, tableCount)
  assert.ok(tables.every(table => table.strict === 1), 'upgraded tables stay STRICT')

  // 0014 directory rows become version and authorization rows; legacy fingerprints never match a live probe.
  assert.deepEqual(upgraded.prepare(
    'SELECT id, kind, directory_identity FROM workspace_directory_versions ORDER BY id').all(), [
    { id: 'D-1', kind: 'default', directory_identity: 'v1:vol:obj-a' },
    { id: 'D-2', kind: 'selected', directory_identity: 'v1:vol:obj-b' },
  ])
  assert.deepEqual(upgraded.prepare(`SELECT directory_version_id AS id, trust_state AS trust,
    trust_revision AS revision, availability FROM workspace_directory_authorizations ORDER BY directory_version_id`).all(), [
    { id: 'D-1', trust: 'trusted', revision: 1, availability: 'available' },
    { id: 'D-2', trust: 'untrusted', revision: 1, availability: 'missing' },
  ])
  assert.deepEqual(upgraded.prepare(`SELECT workspace_id, current_directory_version_id, isolation_policy, revision
    FROM workspace_directories ORDER BY workspace_id`).all(), [
    { workspace_id: 'W-1', current_directory_version_id: 'D-1', isolation_policy: 'parallel', revision: 2 },
    { workspace_id: 'W-2', current_directory_version_id: 'D-2', isolation_policy: 'serial', revision: 1 },
  ])

  // The retired 'direct' mode loses only its mode; staging rows and pinned roots survive untouched.
  assert.deepEqual(upgraded.prepare(`SELECT task_id, directory_version_id, trust_revision, mode, work_root
    FROM task_workspaces ORDER BY task_id`).all(), [
    { task_id: 'T-1', directory_version_id: 'D-1', trust_revision: 1, mode: null, work_root: 'legacy-root' },
    { task_id: 'T-2', directory_version_id: 'D-1', trust_revision: 1, mode: 'staging', work_root: 'legacy-root-2' },
  ])

  // Legacy changesets keep identity and status; 0018 evidence columns stay empty until a new run fills them.
  const changeset = upgraded.prepare("SELECT * FROM workspace_changesets WHERE id = 'CS-1'").get()
  assert.equal(changeset.execution_id, 'E-1')
  assert.equal(changeset.status, 'pending')
  assert.equal(changeset.predecessor_id, null)
  assert.equal(changeset.manifest_ref, null)
  assert.equal(changeset.manifest_digest, null)
  assert.equal(changeset.baseline_ref, null)
  assert.equal(changeset.directory_version_id, null)
  assert.equal(changeset.trust_revision, null)
  assert.equal(changeset.reason_code, null)
  assert.equal(upgraded.prepare('SELECT count(*) AS n FROM workspace_apply_operations').get().n, 0)

  // Old five-minute grants carry no session or purpose scope and are dropped instead of migrated.
  assert.equal(upgraded.prepare('SELECT count(*) AS n FROM directory_grants').get().n, 0)

  // Retired workspace failures join preparation; other executions keep their recorded phase.
  assert.equal(upgraded.prepare("SELECT state, failure_phase FROM executions WHERE id = 'E-2'").get().failure_phase,
    'preparation')
  assert.equal(upgraded.prepare("SELECT failure_phase FROM executions WHERE id = 'E-1'").get().failure_phase, null)

  // Historical requests, tasks, sessions and turns keep every column byte for byte.
  assert.deepEqual(upgraded.prepare("SELECT * FROM requests WHERE id = 'REQ-1'").get(), before.request)
  assert.deepEqual(upgraded.prepare("SELECT * FROM tasks WHERE id = 'T-1'").get(), before.task)
  assert.deepEqual(upgraded.prepare("SELECT * FROM sessions WHERE id = 'S-1'").get(), before.session)
  assert.deepEqual(upgraded.prepare("SELECT * FROM turns WHERE id = 'U-1'").get(), before.turn)
  upgraded.close()

  // A fresh grant issued on the upgraded database can be consumed exactly once.
  const storage = openStorage(filename, migrations)
  const grant = {
    tokenHash: 'b'.repeat(64), ownerId: 'U-1', deviceId: 'local', sessionRef: 'instance:test',
    purpose: 'bind', targetWorkspaceId: 'W-1', canonicalPath: 'test-path-new',
    directoryIdentity: 'v1:vol:obj-new', displayName: 'New', expiresAt: 100000, consumedAt: null, createdAt: 1000,
  }
  const consumed = storage.transaction(tx => {
    tx.directories.addGrant(grant)
    const stored = tx.directories.findGrant(grant.tokenHash)
    return { stored, first: tx.directories.consumeGrant(grant.tokenHash, 2000),
      second: tx.directories.consumeGrant(grant.tokenHash, 2000) }
  })
  assert.equal(consumed.stored?.purpose, 'bind')
  assert.equal(consumed.stored?.sessionRef, 'instance:test')
  assert.equal(consumed.first, true)
  assert.equal(consumed.second, false)
  const persisted = storage.transaction(tx => tx.directories.findGrant(grant.tokenHash))
  assert.equal(persisted?.consumedAt, 2000)
  storage.close()
})

test('renaming 0014 keeps databases that applied the old journal tag usable', async t => {
  const { folder, filename, cleanup } = await tempDatabase(t)
  const legacy = join(folder, 'migrations-old-tag')
  await mkdir(join(legacy, 'meta'), { recursive: true })
  const journal = JSON.parse(await readFile(join(migrations, 'meta', '_journal.json'), 'utf8'))
  const oldEntries = journal.entries.map(entry => entry.tag === '0014_workspace_directory'
    ? { ...entry, tag: '0014_faulty_mandroid' } : entry)
  await writeFile(join(legacy, 'meta', '_journal.json'), JSON.stringify({ ...journal, entries: oldEntries }))
  for (const { tag } of oldEntries) {
    const sourceTag = tag === '0014_faulty_mandroid' ? '0014_workspace_directory' : tag
    await copyFile(join(migrations, sourceTag + '.sql'), join(legacy, tag + '.sql'))
  }
  // A database created before the rename recorded the same journal timestamp and SQL digest.
  openStorage(filename, legacy).close()
  const oldDb = connect(filename, cleanup)
  assert.equal(oldDb.prepare('SELECT count(*) AS n FROM __drizzle_migrations').get().n, migrationCount)
  oldDb.exec(`
    INSERT INTO users (id, login_name, display_name, credential_ref, status, created_at)
      VALUES ('U-1', 'owner', 'Owner', 'cred-1', 'active', 1);
    INSERT INTO workspaces (id, owner_id, name, is_default, created_at, updated_at)
      VALUES ('W-1', 'U-1', '默认空间', 1, 1, 1);
  `)
  oldDb.close()

  openStorage(filename, migrations).close()
  const upgraded = connect(filename, cleanup)
  assert.equal(upgraded.prepare('SELECT count(*) AS n FROM __drizzle_migrations').get().n, migrationCount)
  assert.equal(upgraded.prepare("SELECT count(*) AS n FROM workspaces WHERE id = 'W-1'").get().n, 1)
  assert.equal(upgraded.prepare('SELECT count(*) AS n FROM workspace_directories').get().n, 0)
  assert.equal(upgraded.pragma('integrity_check', { simple: true }), 'ok')
})

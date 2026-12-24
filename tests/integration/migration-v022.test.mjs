// Migration coverage for the v0.2.2 agent draft (0019) and workspace archive (0020) migrations.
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
// v0.2.1 shipped migrations 0000 through 0018; v0.2.2 appends 0019 and 0020.
const v021MigrationCount = 19

async function tempDatabase(t) {
  const folder = await mkdtemp(join(tmpdir(), 'mofang-v022-migration-'))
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

function seedV021Data(db) {
  db.exec(`
    INSERT INTO users (id, login_name, display_name, credential_ref, status, created_at)
      VALUES ('U-1', 'owner', 'Owner', 'cred-1', 'active', 100);
    INSERT INTO workspaces (id, owner_id, name, is_default, revision, created_at, updated_at)
      VALUES ('W-1', 'U-1', '默认空间', 1, 2, 100, 200), ('W-2', 'U-1', '项目空间', 0, 1, 150, 150);
    INSERT INTO agents (id, owner_id, status, created_at) VALUES ('A-1', 'U-1', 'draft', 100);
    INSERT INTO agent_versions (id, agent_id, version_no, name, spec_json, delivery_spec_json, digest, published_by, published_at)
      VALUES ('AV-1', 'A-1', 1, 'Pi', '{}', '{}', 'digest-1', 'U-1', 100);
    UPDATE agents SET status = 'active', current_version_id = 'AV-1' WHERE id = 'A-1';
    INSERT INTO requests (id, actor_id, operation, idempotency_key, request_hash, resource_id, receipt_json, accepted_at)
      VALUES ('REQ-1', 'U-1', 'tasks.submit', 'key-1', 'hash-1', 'T-1', '{"task_id":"T-1"}', 1000);
    INSERT INTO tasks (id, request_id, owner_id, workspace_id, agent_version_id, goal, instructions, result,
      diagnostic_id, revision, accepted_at, updated_at)
      VALUES ('T-1', 'REQ-1', 'U-1', 'W-1', 'AV-1', '目标', '说明', 'delivered', 'DIAG-1', 3, 1000, 2000);
  `)
}

test('a fresh database creates the agent draft and workspace archive structures', async t => {
  const { filename, cleanup } = await tempDatabase(t)
  openStorage(filename, migrations).close()
  const db = connect(filename, cleanup)
  assert.equal(db.prepare('SELECT count(*) AS n FROM __drizzle_migrations').get().n, migrationCount)
  assert.equal(db.pragma('integrity_check', { simple: true }), 'ok')
  assert.deepEqual(db.pragma('foreign_key_check'), [])
  const tables = db.pragma('table_list').filter(table => table.schema === 'main' &&
    !table.name.startsWith('sqlite_') && table.name !== '__drizzle_migrations')
  assert.equal(tables.length, tableCount)
  assert.ok(tables.every(table => table.strict === 1), 'every table is STRICT')
  const workspaceColumns = db.prepare("PRAGMA table_info('workspaces')").all()
  assert.equal(workspaceColumns.find(column => column.name === 'archived_at')?.notnull, 0)
  const draftColumns = new Set(db.prepare("PRAGMA table_info('agent_drafts')").all().map(column => column.name))
  for (const name of ['id', 'agent_id', 'owner_id', 'name', 'responsibility', 'instructions',
    'profile_version_id', 'model_policy_version_id', 'delivery_spec_json', 'revision', 'created_at', 'updated_at']) {
    assert.equal(draftColumns.has(name), true, name)
  }
  assert.equal(db.prepare('SELECT count(*) AS n FROM agent_drafts').get().n, 0)
})

test('a v0.2.1 database upgrades through agent drafts and workspace archive without losing data', async t => {
  assert.equal(v021MigrationCount, 19)
  assert.equal(migrationCount, v021MigrationCount + 2)
  const { folder, filename, cleanup } = await tempDatabase(t)
  const legacy = await legacyMigrations(folder, v021MigrationCount)
  openStorage(filename, legacy).close()

  const legacyDb = connect(filename, cleanup)
  assert.equal(legacyDb.prepare('SELECT count(*) AS n FROM __drizzle_migrations').get().n, v021MigrationCount)
  seedV021Data(legacyDb)
  const before = {
    workspaces: legacyDb.prepare('SELECT * FROM workspaces ORDER BY id').all(),
    agents: legacyDb.prepare('SELECT * FROM agents ORDER BY id').all(),
    versions: legacyDb.prepare('SELECT id, agent_id, version_no, name, spec_json, delivery_spec_json, digest, published_by, published_at FROM agent_versions ORDER BY id').all(),
    task: legacyDb.prepare("SELECT * FROM tasks WHERE id = 'T-1'").get(),
    request: legacyDb.prepare("SELECT * FROM requests WHERE id = 'REQ-1'").get(),
  }
  legacyDb.close()

  // Upgrade in place, then reopen once more to prove the migration pass is a no-op afterward.
  openStorage(filename, migrations).close()
  openStorage(filename, migrations).close()

  const upgraded = connect(filename, cleanup)
  assert.equal(upgraded.prepare('SELECT count(*) AS n FROM __drizzle_migrations').get().n, migrationCount)
  assert.equal(upgraded.pragma('integrity_check', { simple: true }), 'ok')
  assert.deepEqual(upgraded.pragma('foreign_key_check'), [])
  const tables = upgraded.pragma('table_list').filter(table => table.schema === 'main' &&
    !table.name.startsWith('sqlite_') && table.name !== '__drizzle_migrations')
  assert.equal(tables.length, tableCount)
  assert.ok(tables.every(table => table.strict === 1), 'rebuilt and new tables stay STRICT')
  assert.equal(tables.some(table => table.name === 'agent_drafts'), true)

  // Legacy rows survive both table rebuilds; new columns take their documented defaults.
  assert.deepEqual(upgraded.prepare('SELECT * FROM workspaces ORDER BY id').all(), before.workspaces.map(row => ({
    ...row, archived_at: null,
  })))
  assert.deepEqual(upgraded.prepare('SELECT * FROM agents ORDER BY id').all(), before.agents.map(row => ({
    ...row, disabled_at: null,
  })))
  assert.deepEqual(upgraded.prepare(`SELECT id, agent_id, version_no, name, spec_json, delivery_spec_json, digest,
    published_by, published_at, responsibility, instructions FROM agent_versions ORDER BY id`).all(),
  before.versions.map(row => ({ ...row, responsibility: '', instructions: '' })))
  assert.deepEqual(upgraded.prepare("SELECT * FROM tasks WHERE id = 'T-1'").get(), before.task)
  assert.deepEqual(upgraded.prepare("SELECT * FROM requests WHERE id = 'REQ-1'").get(), before.request)
  assert.equal(upgraded.prepare('SELECT count(*) AS n FROM agent_drafts').get().n, 0)

  const indexes = new Set(upgraded.prepare("SELECT name FROM sqlite_schema WHERE type = 'index' AND name NOT LIKE 'sqlite_%'")
    .all().map(row => row.name))
  for (const name of ['one_default_workspace', 'workspaces_by_owner', 'workspaces_id_owner_id_unique',
    'agent_single_draft', 'agent_drafts_by_owner', 'agent_versions_id_agent_id_unique',
    'agent_versions_agent_id_version_no_unique']) assert.equal(indexes.has(name), true, name)

  // Workspace archive constraints hold after the rebuild.
  assert.throws(() => upgraded.prepare("UPDATE workspaces SET archived_at = 99 WHERE id = 'W-2'").run(),
    { code: 'SQLITE_CONSTRAINT_CHECK' })
  upgraded.prepare("UPDATE workspaces SET archived_at = 150 WHERE id = 'W-2'").run()
  assert.throws(() => upgraded.prepare("UPDATE workspaces SET name = '   ' WHERE id = 'W-2'").run(),
    { code: 'SQLITE_CONSTRAINT_CHECK' })
  assert.throws(() => upgraded.prepare("UPDATE workspaces SET revision = 0 WHERE id = 'W-2'").run(),
    { code: 'SQLITE_CONSTRAINT_CHECK' })

  // Agent drafts enforce one draft per agent and a JSON delivery spec.
  const insertDraft = upgraded.prepare(`INSERT INTO agent_drafts
    (id, agent_id, owner_id, name, responsibility, instructions, delivery_spec_json, revision, created_at, updated_at)
    VALUES (?, 'A-1', 'U-1', ?, '', '', ?, 1, 300, 300)`)
  insertDraft.run('AD-1', '草稿', '[]')
  assert.throws(() => insertDraft.run('AD-2', '第二草稿', '[]'), { code: 'SQLITE_CONSTRAINT_UNIQUE' })
  assert.throws(() => insertDraft.run('AD-3', '坏草稿', 'not-json'), { code: 'SQLITE_CONSTRAINT_CHECK' })
  assert.throws(() => upgraded.prepare("UPDATE agents SET status = 'disabled' WHERE id = 'A-1'").run(),
    { code: 'SQLITE_CONSTRAINT_CHECK' })
  upgraded.prepare("UPDATE agents SET status = 'disabled', disabled_at = 300 WHERE id = 'A-1'").run()
  assert.equal(upgraded.prepare("SELECT status, disabled_at FROM agents WHERE id = 'A-1'").get().status, 'disabled')
  assert.deepEqual(upgraded.pragma('foreign_key_check'), [])
  upgraded.close()

  // Repository reads on the upgraded file expose the archived column and historical task rows.
  const storage = openStorage(filename, migrations)
  try {
    const read = storage.transaction(tx => {
      const workspace = tx.workspaces.findOwned('U-1', 'W-1')
      const archived = tx.workspaces.findOwned('U-1', 'W-2')
      return {
        workspace: workspace && { id: workspace.id, name: workspace.name, archivedAt: workspace.archivedAt, revision: workspace.revision },
        archived: archived && { id: archived.id, archivedAt: archived.archivedAt, revision: archived.revision },
      }
    })
    assert.deepEqual(read, {
      workspace: { id: 'W-1', name: '默认空间', archivedAt: null, revision: 2 },
      archived: { id: 'W-2', archivedAt: 150, revision: 1 },
    })
  } finally {
    storage.close()
  }
})

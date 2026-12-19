import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { openStorage } from '@mofang/storage/sqlite'
import { createHttpApp } from '@mofang/platform-host/http'
import { migrationExpectations, migrationsDir } from '../support/migration-schema.mjs'

const requireStorage = createRequire(resolve('packages/storage/package.json'))
const Database = requireStorage('better-sqlite3')
const { migrations: migrationCount } = await migrationExpectations()

test('a new SQLite database migrates once and reopens without creating an admin', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'mofang-db-'))
  t.after(() => rm(folder, { recursive: true, force: true }))
  const filename = join(folder, 'test.sqlite')
  for (let pass = 0; pass < 2; pass++) {
    const storage = openStorage(filename, migrationsDir)
    try { assert.equal(storage.isInitialized(), false) } finally { storage.close() }
  }
  const db = new Database(filename)
  try {
    assert.equal(db.pragma('integrity_check', { simple: true }), 'ok')
    assert.deepEqual(db.pragma('foreign_key_check'), [])
    const tables = db.pragma('table_list').filter(t => ['users', 'platform_state'].includes(t.name))
    assert.equal(tables.length, 2)
    assert.ok(tables.every(t => t.strict === 1))
    assert.equal(db.prepare('SELECT count(*) AS n FROM users').get().n, 0)
    assert.equal(db.prepare('SELECT count(*) AS n FROM __drizzle_migrations').get().n, migrationCount)
  } finally { db.close() }
})

test('Fastify exposes a health probe and an OpenAPI document without listening', async () => {
  const app = await createHttpApp()
  try {
    const response = await app.inject({ method: 'GET', url: '/health' })
    assert.equal(response.statusCode, 200)
    assert.deepEqual(response.json(), { ok: true })
    assert.equal(app.swagger().paths['/health'].get.operationId, 'health')
    assert.equal(app.server.listening, false)
  } finally { await app.close() }
})

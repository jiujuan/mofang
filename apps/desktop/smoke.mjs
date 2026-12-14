import assert from 'node:assert/strict'
import process from 'node:process'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { URL } from 'node:url'
import electron from 'electron'

const profile = await mkdtemp(join(tmpdir(), 'mofang-smoke-'))
const executable = process.argv[2]
const args = executable ? [] : ['.']
const requireStorage = createRequire(new URL('../../packages/storage/package.json', import.meta.url))
const Database = requireStorage('better-sqlite3')

async function launch(expectedCode) {
  const child = spawn(executable ?? electron, [...args, '--mofang-smoke', `--mofang-smoke-profile=${profile}`], {
    stdio: 'inherit', timeout: 30000,
  })
  const [code] = await once(child, 'exit')
  assert.equal(code, expectedCode, 'Desktop smoke exited with an unexpected code')
}

function inspectDatabase() {
  const db = new Database(join(profile, 'db', 'mofang.sqlite'), { readonly: true, fileMustExist: true })
  try {
    const users = db.prepare('SELECT id, credential_ref FROM users').all()
    const workspaces = db.prepare('SELECT id, owner_id, name, is_default, revision FROM workspaces ORDER BY is_default DESC').all()
    assert.equal(users.length, 1)
    assert.equal(workspaces.length, 2)
    assert.equal(workspaces[0].owner_id, users[0].id, 'Default workspace owner differs from the local principal')
    assert.equal(workspaces[0].is_default, 1)
    assert.equal(workspaces[1].owner_id, users[0].id)
    assert.equal(workspaces[1].name, '重启核对')
    assert.equal(workspaces[1].revision, 2)
    assert.equal(db.prepare('SELECT count(*) AS total FROM requests').get().total, 2)
    const agents = db.prepare('SELECT id, current_version_id FROM agents').all()
    assert.equal(agents.length, 1)
    assert.equal(agents[0].id, 'pi')
    assert.equal(db.prepare('SELECT count(*) AS total FROM agent_versions').get().total, 1)
    assert.equal(db.prepare('SELECT count(*) AS total FROM agent_bindings').get().total, 2)
    return { users, workspaces, agents }
  } finally {
    db.close()
  }
}

try {
  await launch(0)
  const initial = inspectDatabase()
  const credentialPath = join(profile, 'local-credential.bin')
  const ciphertext = await readFile(credentialPath)
  assert.ok(ciphertext.length > 0)
  assert.ok((await stat(join(profile, 'artifacts'))).isDirectory())

  await launch(0)
  assert.deepEqual(inspectDatabase(), initial, 'Local principal or workspace changed after restart')

  await rm(credentialPath)
  await launch(1)
  assert.deepEqual(inspectDatabase(), initial, 'Failed authentication changed the database')
} finally {
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
}

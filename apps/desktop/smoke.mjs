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

async function launch(expectedCode, ...extraArgs) {
  const child = spawn(executable ?? electron, [...args, '--mofang-smoke', `--mofang-smoke-profile=${profile}`, ...extraArgs], {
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
    const agents = db.prepare('SELECT id, current_version_id FROM agents').all()
    assert.equal(agents.length, 1)
    assert.equal(agents[0].id, 'pi')
    assert.equal(db.prepare('SELECT count(*) AS total FROM agent_versions').get().total, 1)
    assert.equal(db.prepare('SELECT count(*) AS total FROM agent_bindings').get().total, 2)
    const tasks = db.prepare('SELECT id, workspace_id, agent_version_id, result, revision FROM tasks').all()
    assert.ok(tasks.length <= 1)
    assert.equal(db.prepare('SELECT count(*) AS total FROM requests').get().total, 2 + tasks.length * 2)
    const sessions = db.prepare('SELECT id, task_id, last_sequence FROM sessions').all()
    const executions = db.prepare('SELECT id, task_id, session_id, state, revision FROM executions').all()
    const commands = db.prepare('SELECT id, execution_id, phase, generation FROM commands').all()
    for (const rows of [sessions, executions, commands]) assert.equal(rows.length, tasks.length)
    for (const [table, perTask] of [['snapshots', 4], ['delivery_items', 1], ['events', 2]]) {
      assert.equal(db.prepare('SELECT count(*) AS total FROM ' + table).get().total, tasks.length * perTask)
    }
    if (tasks.length) {
      assert.equal(tasks[0].workspace_id, workspaces[1].id)
      assert.equal(tasks[0].agent_version_id, agents[0].current_version_id)
      assert.equal(tasks[0].result, 'cancelled')
      assert.equal(sessions[0].last_sequence, 2)
      assert.equal(executions[0].state, 'Cancelled')
      assert.equal(commands[0].phase, 'voided')
      assert.equal(commands[0].generation, null)
    }
    return { users, workspaces, agents, tasks, sessions, executions, commands }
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

  await launch(0, '--mofang-smoke-reopen')
  assert.deepEqual(inspectDatabase(), initial, 'Local principal, workspace or task changed after restart')

  await rm(credentialPath)
  await launch(1)
  assert.deepEqual(inspectDatabase(), initial, 'Failed authentication changed the database')
} finally {
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
}

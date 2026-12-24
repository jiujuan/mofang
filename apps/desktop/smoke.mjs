import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { createHash, randomUUID } from 'node:crypto'
import process from 'node:process'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath, URL } from 'node:url'
import { build } from 'esbuild'
import electron from 'electron'
import { stageCandidate } from '../../packages/storage/dist/files/index.js'
import { createExecutionControl, createPiCatalog, createTaskOperations, createTaskQueue } from '../../packages/platform-core/dist/index.js'
import { openStorage } from '../../packages/storage/dist/sqlite/index.js'
import { findPi, minimumPiVersion, piVersionAllowed } from '../../tooling/probes/pi-rpc.mjs'

const desktopRoot = dirname(fileURLToPath(import.meta.url))
const smokeDir = join(desktopRoot, 'dist', 'smoke')
await mkdir(smokeDir, { recursive: true })
// Smoke entry and substitute Worker are built separately so production artifacts stay smoke-free.
await build({
  entryPoints: [join(desktopRoot, 'smoke', 'index.ts')],
  outfile: join(smokeDir, 'index.cjs'),
  platform: 'node', format: 'cjs', target: 'node24', bundle: true, external: ['electron'],
})
await build({
  entryPoints: [join(desktopRoot, '..', 'worker', 'src', 'smoke-worker.ts')],
  outfile: join(smokeDir, 'smoke-worker.cjs'),
  platform: 'node', format: 'cjs', target: 'node24', bundle: true, external: ['electron'],
})
const smokeEntry = join(smokeDir, 'index.cjs')

const profile = await mkdtemp(join(tmpdir(), 'mofang-smoke-'))
const workbenchProfile = await mkdtemp(join(tmpdir(), 'mofang-workbench-smoke-'))
const executable = process.argv[2] ? resolve(process.argv[2]) : undefined
const requireStorage = createRequire(new URL('../../packages/storage/package.json', import.meta.url))
const Database = requireStorage('better-sqlite3')

async function launchProfile(root, env, expectedCode, ...extraArgs) {
  const child = spawn(executable ?? electron, [
    ...(executable ? [] : [smokeEntry]),
    '--mofang-smoke', `--mofang-smoke-profile=${root}`, ...extraArgs,
  ], {
    stdio: 'inherit', timeout: 45000, env, cwd: executable ? dirname(executable) : undefined,
  })
  const [code] = await once(child, 'exit')
  assert.equal(code, expectedCode, 'Desktop smoke exited with an unexpected code')
}

async function killTree(child) {
  if (child.exitCode !== null || child.signalCode !== null) return
  if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
  else child.kill('SIGTERM')
  await Promise.race([once(child, 'exit'), delay(5000)])
  if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
}

async function checkPackagedApp(target) {
  const resources = join(dirname(target), 'resources')
  const entries = ['app.asar', 'platform-host/embedded.js', 'worker/embedded.js', 'platform-host/migrations/meta/_journal.json']
  if (process.platform === 'win32' && process.arch === 'x64') {
    entries.push('platform-host/vendor/better-sqlite3/prebuilds/win32-x64.node')
  }
  for (const entry of entries) {
    assert.ok((await stat(join(resources, entry))).isFile(), 'Missing packaged resource ' + entry)
  }
  for (const entry of ['app.asar', 'platform-host/embedded.js', 'worker/embedded.js']) {
    const content = await readFile(join(resources, entry))
    assert.equal(content.includes('mofang-smoke'), false, 'Packaged artifact contains smoke strings: ' + entry)
  }
  process.stdout.write('Packaged app archive, Host, Worker, migrations and SQLite checked; no smoke strings\n')
  // A packaged build must treat smoke arguments as a normal startup and keep running.
  const launchProfileDir = await mkdtemp(join(tmpdir(), 'mofang-packaged-smoke-'))
  const child = spawn(target, [
    '--mofang-smoke', `--mofang-smoke-profile=${launchProfileDir}`, `--user-data-dir=${launchProfileDir}`,
  ], { stdio: 'ignore', cwd: dirname(target) })
  try {
    let exited = false
    child.once('exit', () => { exited = true })
    await delay(2000)
    assert.equal(exited, false, 'Packaged app exited on smoke arguments instead of starting normally')
    process.stdout.write('Packaged app treated smoke arguments as a normal startup\n')
  } finally {
    await killTree(child)
    await rm(launchProfileDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
}

const launch = (...extraArgs) => launchProfile(profile, {
  ...process.env, MOFANG_DIRECTORY_ROOT: join(profile, 'workspaces'),
}, ...extraArgs)

async function checkWorkbench() {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => name.toLowerCase() !== 'path'))
  // Give the Worker a real, empty search path so neither Pi nor Magpie is discovered.
  env.PATH = workbenchProfile
  env.MOFANG_DIRECTORY_ROOT = join(workbenchProfile, 'workspaces')
  if (env.MOFANG_WORKBENCH_EVIDENCE_DIR) {
    env.MOFANG_WORKBENCH_EVIDENCE_DIR = resolve(env.MOFANG_WORKBENCH_EVIDENCE_DIR)
    await mkdir(env.MOFANG_WORKBENCH_EVIDENCE_DIR, { recursive: true })
  }
  await launchProfile(workbenchProfile, env, 0, '--mofang-smoke-workbench')
  const db = new Database(join(workbenchProfile, 'db', 'mofang.sqlite'), { readonly: true, fileMustExist: true })
  let lastWorkspace
  try {
    const workspaces = db.prepare('SELECT id, name, is_default, revision, archived_at FROM workspaces').all()
    assert.equal(workspaces.length, 5)
    assert.equal(workspaces.filter(workspace => workspace.is_default).length, 1)
    assert.equal(workspaces.every(workspace => workspace.archived_at === null), true, 'archived workspace was restored')
    lastWorkspace = workspaces.find(workspace => workspace.name === '重启后保留的名称')
    assert.equal(lastWorkspace?.revision, 3)
    assert.equal(db.prepare("SELECT count(*) AS total FROM requests WHERE operation = 'workspaces.create'").get().total, 4)
    // A published custom agent is active with one immutable v1 and no leftover draft.
    assert.deepEqual(
      db.prepare(`SELECT a.status, v.version_no, v.name FROM agents a
        JOIN agent_versions v ON v.id = a.current_version_id
        WHERE v.name = '验收发布 Agent'`).all(),
      [{ status: 'active', version_no: 1, name: '验收发布 Agent' }],
    )
    assert.equal(db.prepare('SELECT count(*) AS total FROM agent_drafts').get().total, 0)
    const selected = db.prepare(`SELECT v.kind, v.display_name, a.trust_state, d.revision
      FROM workspaces w
      JOIN workspace_directories d ON d.workspace_id = w.id
      JOIN workspace_directory_versions v ON v.id = d.current_directory_version_id
      JOIN workspace_directory_authorizations a ON a.directory_version_id = v.id
      WHERE w.name = '选定目录空间'`).get()
    assert.deepEqual(selected, { kind: 'selected', display_name: 'selected-b', trust_state: 'trusted', revision: 6 })
    assert.equal(db.prepare("SELECT count(*) AS total FROM directory_grants WHERE consumed_at IS NOT NULL").get().total >= 2, true)
  } finally {
    db.close()
  }
  await stageSmokeResult(workbenchProfile)
  await launchProfile(workbenchProfile, env, 0, `--mofang-smoke-workbench-reopen=${lastWorkspace.id}`)
}

async function checkTaskWorkbench() {
  const installedPi = executable ? null : await findPi()
  if (executable || !installedPi || !piVersionAllowed(installedPi.version)) {
    process.stdout.write(`Loopback task workbench needs the source build and Pi ${minimumPiVersion}+\n`)
    return
  }
  const data = await mkdtemp(join(tmpdir(), 'mofang-task-smoke-'))
  try {
    const profile = join(data, 'profile')
    const output = join(data, 'export')
    const uploads = join(data, 'uploads')
    await mkdir(join(uploads, 'dup-a'), { recursive: true })
    await mkdir(join(uploads, 'dup-b'), { recursive: true })
    await writeFile(join(uploads, 'notes.md'), '# 参考资料\n请结合附件核对交付物。\n')
    await writeFile(join(uploads, 'dup-a', 'same.txt'), 'same name from a')
    await writeFile(join(uploads, 'dup-b', 'same.txt'), 'same name from b')
    await writeFile(join(uploads, 'large.txt'), Buffer.alloc(1024 * 1024 + 1, 'a'))
    await writeFile(join(uploads, 'unsupported.exe'), Buffer.from([0, 1, 2, 3]))
    await writeFile(join(uploads, 'followup.txt'), '续聊补充资料')
    const env = {
      ...process.env, MOFANG_TASK_SMOKE_EXPORT_DIR: output, MOFANG_TASK_SMOKE_UPLOAD_DIR: uploads,
      MOFANG_DIRECTORY_ROOT: join(data, 'workspaces'),
    }
    if (env.MOFANG_TASK_EVIDENCE_DIR) {
      env.MOFANG_TASK_EVIDENCE_DIR = resolve(env.MOFANG_TASK_EVIDENCE_DIR)
      await mkdir(env.MOFANG_TASK_EVIDENCE_DIR, { recursive: true })
    }
    await mkdir(output)
    await launchProfile(profile, env, 0, '--mofang-smoke-tasks')
    const db = new Database(join(profile, 'db', 'mofang.sqlite'), { readonly: true, fileMustExist: true })
    try {
      assert.equal(db.prepare("SELECT count(*) AS total FROM requests WHERE operation = 'tasks.submit'").get().total, 11)
      assert.deepEqual(db.prepare('SELECT result FROM tasks ORDER BY result').all().map(row => row.result),
        ['cancelled', 'delivered', 'delivered', 'delivered', 'delivered', 'delivered', 'delivered',
          'execution_failed', 'execution_failed', 'execution_failed', 'interrupted'])
      assert.deepEqual(db.prepare('SELECT tool_name, status FROM approvals').all(),
        [{ tool_name: 'fs.write', status: 'Approved' }])
      assert.equal(db.prepare("SELECT count(*) AS total FROM requests WHERE operation = 'tasks.continue'").get().total, 2)
      assert.equal(db.prepare("SELECT count(*) AS total FROM turns WHERE task_id = (SELECT id FROM tasks WHERE goal = '自建空间任务')").get().total, 3)
      assert.deepEqual(db.prepare("SELECT t.turn_no, count(ti.input_id) AS inputs FROM turns t JOIN tasks k ON k.id = t.task_id LEFT JOIN turn_inputs ti ON ti.turn_id = t.id WHERE k.goal = '自建空间任务' GROUP BY t.id ORDER BY t.turn_no").all(),
        [{ turn_no: 1, inputs: 0 }, { turn_no: 2, inputs: 1 }, { turn_no: 3, inputs: 0 }])
      const customTask = db.prepare("SELECT id FROM tasks WHERE goal = '自建空间任务'").get()
      const customSessions = db.prepare('SELECT id FROM sessions WHERE task_id = ?').all(customTask.id)
      assert.equal(customSessions.length, 1)
      const customTurns = db.prepare(`SELECT t.turn_no, e.id AS execution_id, e.session_id
        FROM turns t JOIN executions e ON e.turn_id = t.id WHERE t.task_id = ? ORDER BY t.turn_no`).all(customTask.id)
      assert.deepEqual(customTurns.map(row => row.turn_no), [1, 2, 3])
      assert.equal(customTurns.every(row => row.session_id === customSessions[0].id), true)
      assert.equal(new Set(customTurns.map(row => row.execution_id)).size, 3)
    } finally {
      db.close()
    }
    await launchProfile(profile, env, 0, '--mofang-smoke-tasks-reopen')
  } finally {
    await rm(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
}

async function stageSmokeResult(root = profile) {
  const directory = join(root, 'db')
  const migrations = fileURLToPath(new URL('../../packages/storage/src/sqlite/migrations/', import.meta.url))
  const storage = openStorage(join(directory, 'mofang.sqlite'), migrations)
  try {
    const session = storage.identity.account()
    assert.ok(session)
    const workspace = storage.workspaces.findDefault(session.actorId)
    const route = 'agnes-cn/agnes-2.5-flash'
    const hash = content => createHash('sha256').update(content).digest('hex')
    const deps = { transaction: storage.transaction, clock: Date.now, newId: randomUUID, hash }
    const catalog = createPiCatalog({ ...deps, probe: async () => ({
      runtime: { status: 'ready', version: '1.10.0' },
      gateway: { status: 'ready', routes: [{ route, routing: 'exact' }] },
    }) })
    const tasks = createTaskOperations({ ...deps, catalog })
    const summary = await catalog.getAgentRunSummary(session, { agent_id: 'pi' })
    const task = await tasks.submitTask(session, {
      workspace_id: workspace.id, agent_id: summary.agent_id, expected_agent_version_id: summary.agent_version_id,
      model_binding_id: summary.model_candidates[0].model_binding_id, goal: '合成交付冒烟', input_refs: [],
    }, { request_id: randomUUID(), idempotency_key: randomUUID() })
    const candidate = '# Mofang 成果 🧪'
    const peer = {
      generation: randomUUID(), isCurrent: () => true, inspect: async () => undefined,
      send(command) {
        assert.equal(command.command, 'start')
        assert.equal(command.execution_id, task.execution_id)
        control.receive({ kind: 'worker.report', version: 1, generation: command.generation, command_id: command.command_id,
          execution_id: command.execution_id, revision: command.revision, source_key: 'artifact-smoke-complete',
          occurred_at: new Date().toISOString(), run: { state: 'finished', evidence: {
            outcome: 'normal', evidence: 'settled_with_final_answer', actual_route: null, candidate_text: candidate,
          } },
        })
      },
    }
    const control = createExecutionControl({ ...deps, queue: createTaskQueue({ ...deps, catalog }),
      connection: () => peer, stage: (id, text, digest) => stageCandidate(directory, id, text, digest) })
    await control.tick(session)
    return { ...task, candidate }
  } finally {
    storage.close()
  }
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
    // An account holding Admin gets the built-in Pi and Codex presets; each publish writes one version and
    // two catalog bindings (profile, model policy).
    const agents = db.prepare('SELECT id, current_version_id FROM agents ORDER BY id').all()
    assert.deepEqual(agents.map(agent => agent.id), ['codex', 'pi'])
    assert.equal(db.prepare('SELECT count(*) AS total FROM agent_versions').get().total, agents.length)
    // Two catalog bindings per preset plus Pi's default fs.read and fs.write tool bindings.
    assert.equal(db.prepare('SELECT count(*) AS total FROM agent_bindings').get().total, agents.length * 2 + 2)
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
      // The smoke task always selects the Pi preset (see checkTaskBridge in the main process).
      assert.equal(tasks[0].agent_version_id, agents.find(agent => agent.id === 'pi').current_version_id)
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
  if (executable) {
    await checkPackagedApp(executable)
  } else {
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

    await writeFile(credentialPath, ciphertext)
    const artifact = await stageSmokeResult()
    await launch(0, `--mofang-smoke-artifact=${artifact.task_id}`)
    assert.equal(await readFile(join(profile, 'artifacts', artifact.execution_id, 'result.md'), 'utf8'), artifact.candidate)
    await checkWorkbench()
    await checkTaskWorkbench()
  }
} finally {
  await Promise.all([profile, workbenchProfile].map(directory =>
    rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })))
}

// V211-T04 engine coverage: staged workspace plans drive the Pi and Codex adapters so the task copy
// is the working directory while HOME/TEMP/config stay in the per-turn execution root. Real engine
// checks run when the pinned engine versions are installed and skip otherwise.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, URL } from 'node:url'
import { test } from 'node:test'
import { createRuntimeWorker } from '@mofang/runtime/runner'
import { composeWorker } from '@mofang/worker/compose'
import { findPi, launchPi, routes } from '../../tooling/probes/pi-rpc.mjs'
import { connectCodex, findCodex, launchCodex, codexVersionAllowed } from '../../tooling/probes/codex-rpc.mjs'
import { mockGateway } from '../fixtures/runtime/pi/gateway.mjs'

const piPeer = fileURLToPath(new URL('../fixtures/runtime/pi/worker-peer.mjs', import.meta.url))
const codexPeer = fileURLToPath(new URL('../fixtures/runtime/codex/app-server-peer.mjs', import.meta.url))
const route = routes[0]
const { AbortSignal } = globalThis
const terminal = report => report.run.state === 'finished' || report.run.state === 'unknown'

async function tempDir(t, prefix) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), prefix)))
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {}))
  return dir
}

async function stagedTask(t, label, content = 'same-name-content') {
  const base = await tempDir(t, 'mofang-engine-workspace-')
  const taskDir = join(base, 'tasks', randomUUID())
  const executionId = randomUUID()
  const workRoot = join(taskDir, 'copy')
  const executionRoot = join(taskDir, 'turns', executionId, 'execution')
  const inputsRoot = join(taskDir, 'turns', executionId, 'inputs')
  const outputRoot = join(taskDir, 'turns', executionId, 'output')
  for (const dir of [workRoot, executionRoot, inputsRoot, outputRoot]) await mkdir(dir, { recursive: true })
  for (const name of ['home', 'temp', 'config']) await mkdir(join(executionRoot, name), { recursive: true })
  await writeFile(join(workRoot, 'scratch.txt'), content + ':' + label)
  return {
    taskDir, workRoot, executionRoot,
    plan: {
      mode: 'staging', work_root: workRoot, execution_root: executionRoot,
      inputs_root: inputsRoot, output_root: outputRoot, access_mode: 'read_only',
    },
  }
}

function createWorker(t, generation, composed) {
  const reports = []
  const listeners = new Set()
  const worker = createRuntimeWorker(generation, message => {
    if (message.kind !== 'worker.report') return
    reports.push(message)
    for (const listener of listeners) listener(message)
  }, composed)
  t.after(() => worker.close())
  const start = (runtime, workspace) => ({
    kind: 'worker.command', version: 1, generation, command_id: randomUUID(), command: 'start',
    execution_id: randomUUID(), revision: 3,
    plan: {
      runtime, route, goal: '隔离检查', execution_timeout_ms: 300_000,
      approval_deadline_ms: 120_000, workspace,
    },
  })
  async function waitReport(item, predicate = terminal) {
    const matches = report => report.execution_id === item.execution_id && predicate(report)
    const prior = reports.find(matches)
    if (prior) return prior
    const signal = AbortSignal.timeout(10_000)
    return new Promise((resolve, reject) => {
      const abort = () => { listeners.delete(listener); reject(new Error('Expected report did not arrive')) }
      function listener(report) {
        if (!matches(report)) return
        signal.removeEventListener('abort', abort)
        listeners.delete(listener)
        resolve(report)
      }
      listeners.add(listener)
      signal.addEventListener('abort', abort, { once: true })
    })
  }
  return { worker, start, waitReport }
}

test('Pi staged runs use the task copy as cwd while HOME and TEMP stay in the per-turn execution root', async t => {
  const first = await stagedTask(t, 'pi-a')
  const second = await stagedTask(t, 'pi-b')
  await writeFile(join(first.taskDir, 'peer.txt'), 'normal')
  await writeFile(join(second.taskDir, 'peer.txt'), 'normal')
  const generation = randomUUID()
  const composed = composeWorker({
    parent: first.taskDir,
    pi: {
      find: async () => ({ entry: piPeer, version: '1.10.0' }),
      locateGateway: async () => ({ origin: 'http://127.0.0.1:1', accountPin: 'agnes-cn/fixture' }),
    },
  })
  const { worker, start, waitReport } = createWorker(t, generation, composed)
  const a = start('pi', first.plan)
  const b = start('pi', second.plan)
  assert.equal((await worker.handle(a)).ok, true)
  assert.equal((await worker.handle(b)).ok, true)
  for (const item of [a, b]) {
    const final = await waitReport(item)
    assert.equal(final.run.evidence.outcome, 'normal')
  }
  const observed = async dir => (await readFile(join(dir, 'observed.jsonl'), 'utf8'))
    .trim().split('\n').map(line => JSON.parse(line))
  for (const [layout, label] of [[first, 'pi-a'], [second, 'pi-b']]) {
    const launches = (await observed(layout.taskDir)).filter(entry => entry.cwd)
    assert.equal(launches.length, 1)
    const [launch] = launches
    assert.equal(launch.cwd, layout.workRoot)
    assert.ok(launch.args.includes('--no-tools') === false)
    assert.deepEqual(launch.args.slice(launch.args.indexOf('--tools'), launch.args.indexOf('--tools') + 2), ['--tools', 'read,write,bash'])
    const guardIndex = launch.args.indexOf('--extension')
    assert.ok(guardIndex >= 0)
    assert.equal(launch.args[guardIndex + 1], join(launch.agentDir, 'tool-guard.mjs'))
    assert.match(launch.guardSource, /tool_call|tool_denied_by_host/)
    // HOME/TEMP and the agent config live in the per-turn execution root, never in the copy.
    assert.equal(dirname(launch.envHome), layout.executionRoot)
    assert.equal(dirname(launch.envTemp), layout.executionRoot)
    assert.equal(launch.envHome, launch.envTemp)
    assert.equal(launch.agentDir.startsWith(layout.executionRoot), true)
    assert.equal(launch.privateEnvironment, false)
    assert.deepEqual(await readdir(layout.workRoot), ['scratch.txt'])
    assert.equal(await readFile(join(layout.workRoot, 'scratch.txt'), 'utf8'), 'same-name-content:' + label)
  }
  assert.notEqual(first.workRoot, second.workRoot)
  assert.notEqual(first.executionRoot, second.executionRoot)
  const launchA = (await observed(first.taskDir)).find(entry => entry.cwd)
  const launchB = (await observed(second.taskDir)).find(entry => entry.cwd)
  assert.notEqual(launchA.pid, launchB.pid)
})

test('Codex staged runs start the app server in the per-turn root and thread with the task copy read-only', async t => {
  const layout = await stagedTask(t, 'codex')
  // The app-server child's cwd is its private root under execution_root, so its fixture files live there.
  await writeFile(join(layout.executionRoot, 'codex-scenario.txt'), 'normal')
  const generation = randomUUID()
  const composed = composeWorker({
    codex: {
      parent: layout.taskDir,
      find: async () => ({ entry: codexPeer, version: '0.171.0' }),
    },
  })
  const { worker, start, waitReport } = createWorker(t, generation, composed)
  const item = start('codex', layout.plan)
  assert.equal((await worker.handle(item)).ok, true)
  const final = await waitReport(item)
  assert.equal(final.run.evidence.outcome, 'normal')
  const observed = (await readFile(join(layout.executionRoot, 'codex-observed.jsonl'), 'utf8'))
    .trim().split('\n').map(line => JSON.parse(line))
  const launch = observed.find(entry => entry.type === 'launch')
  assert.ok(launch)
  // The engine process lives in its private per-turn root, not in the task copy.
  assert.equal(dirname(launch.cwd), layout.executionRoot)
  assert.equal(launch.envHome, launch.cwd)
  assert.equal(launch.codexHome, join(launch.cwd, 'codex-home'))
  assert.equal(launch.privateEnvironment, true)
  // The trusted thread works in the task copy under the read-only sandbox.
  const threadStart = observed.find(entry => entry.type === 'request' && entry.method === 'thread/start')
  assert.ok(threadStart)
  assert.equal(threadStart.params.cwd, layout.workRoot)
  assert.equal(threadStart.params.sandbox, 'read-only')
  assert.equal(threadStart.params.approvalPolicy, 'never')
  assert.deepEqual(await readdir(layout.workRoot), ['scratch.txt'])
})

const pi = await findPi()
test('installed Pi completes a staged read-only run without touching the task copy',
  { skip: pi?.version !== '1.10.0' && 'Pi 1.10.0 required for the real engine check' }, async t => {
    const first = await stagedTask(t, 'real-a', 'alpha')
    const second = await stagedTask(t, 'real-b', 'beta')
    const gateway = await mockGateway('normal')
    t.after(gateway.close)
    const launches = []
    const generation = randomUUID()
    const composed = composeWorker({
      parent: first.taskDir,
      pi: {
        find: async () => pi,
        locateGateway: async () => ({ origin: gateway.origin, accountPin: 'agnes-cn/fixture' }),
        launch: async (install, options) => {
          launches.push({ cwd: options.cwd, parent: options.parent })
          return launchPi(install, options)
        },
      },
    })
    const { worker, start, waitReport } = createWorker(t, generation, composed)
    const items = [start('pi', first.plan), start('pi', second.plan)]
    for (const item of items) {
      assert.equal((await worker.handle(item)).ok, true)
      const final = await waitReport(item)
      assert.equal(final.run.evidence.outcome, 'normal')
      assert.equal(final.run.evidence.candidate_text, 'MOFANG_OK')
    }
    assert.equal(launches.length, 2)
    assert.deepEqual(new Set(launches.map(entry => entry.cwd)), new Set([first.workRoot, second.workRoot]))
    assert.deepEqual(new Set(launches.map(entry => entry.parent)), new Set([first.executionRoot, second.executionRoot]))
    // --tools read,write,bash declares the guarded allowlist; the gateway request carries only those tools.
    assert.deepEqual(gateway.requests, [
      { model: route, stream: true, hasTools: true, tools: ['read', 'write', 'bash'] },
      { model: route, stream: true, hasTools: true, tools: ['read', 'write', 'bash'] },
    ])
    for (const layout of [first, second]) {
      assert.deepEqual(await readdir(layout.workRoot), ['scratch.txt'])
    }
    // The per-turn private roots are cleaned up after the owned Pi processes exit.
    for (const layout of [first, second]) {
      assert.equal((await readdir(layout.executionRoot)).some(name => name.startsWith('mofang-pi-')), false)
    }
  })

const codex = await findCodex().catch(() => null)
test('installed Codex accepts the staged task copy as a read-only thread cwd',
  { skip: (!codex || !codexVersionAllowed(codex.version)) && 'Compatible Codex required for the real engine check' }, async t => {
    const layout = await stagedTask(t, 'real-codex')
    const launched = await launchCodex(codex, { parent: layout.executionRoot, signal: AbortSignal.timeout(8000) })
    let rpc
    try {
      assert.equal(dirname(launched.root), layout.executionRoot)
      rpc = connectCodex(launched.child, record => {
        if (record.type === 'request') throw new Error('unexpected_server_request')
      })
      const initialized = await rpc.request('initialize', {
        clientInfo: { name: 'mofang-test', title: 'Mofang Test', version: '1.0.0' },
      }, AbortSignal.timeout(5000))
      assert.ok(initialized && typeof initialized === 'object')
      rpc.notify('initialized', {})
      const thread = await rpc.request('thread/start', {
        cwd: layout.workRoot, model: route, approvalPolicy: 'never', sandbox: 'read-only',
      }, AbortSignal.timeout(8000))
      assert.ok(thread && typeof thread === 'object')
      const threadRecord = thread.thread ?? thread
      assert.equal(typeof threadRecord.id, 'string')
      if (threadRecord.cwd !== undefined) assert.equal(threadRecord.cwd, layout.workRoot)
      // Starting a read-only thread must not write into the task copy.
      assert.deepEqual(await readdir(layout.workRoot), ['scratch.txt'])
      assert.equal(await readFile(join(layout.workRoot, 'scratch.txt'), 'utf8'), 'same-name-content:real-codex')
    } finally {
      await rpc?.close(1500).catch(() => {})
      await launched.cleanup().catch(() => {})
    }
  })

// Real Pi 1.10 controlled-tool check: a Host-denied native tool call must never execute.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createRuntimeWorker } from '@mofang/runtime/runner'
import { composeWorker } from '@mofang/worker/compose'
import { findPi, routes } from '../../tooling/probes/pi-rpc.mjs'
import { toolGateway } from '../fixtures/runtime/pi/tool-gateway.mjs'

const pi = await findPi()
const route = routes[0]
const { AbortSignal } = globalThis
const terminal = report => report.run.state === 'finished' || report.run.state === 'unknown'

async function stagedTask(t) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'mofang-controlled-tools-')))
  t.after(() => rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {}))
  const taskDir = join(base, 'tasks', randomUUID())
  const executionId = randomUUID()
  const workRoot = join(taskDir, 'copy')
  const executionRoot = join(taskDir, 'turns', executionId, 'execution')
  const inputsRoot = join(taskDir, 'turns', executionId, 'inputs')
  const outputRoot = join(taskDir, 'turns', executionId, 'output')
  for (const dir of [workRoot, executionRoot, inputsRoot, outputRoot]) await mkdir(dir, { recursive: true })
  for (const name of ['home', 'temp', 'config']) await mkdir(join(executionRoot, name), { recursive: true })
  await writeFile(join(workRoot, 'scratch.txt'), 'scratch-content')
  return {
    workRoot, executionRoot,
    workspace: {
      mode: 'staging', work_root: workRoot, execution_root: executionRoot,
      inputs_root: inputsRoot, output_root: outputRoot, access_mode: 'read_only',
    },
  }
}

async function runControlledTool(t, layout, { gatewayOptions, decision }) {
  const gateway = await toolGateway(gatewayOptions)
  t.after(gateway.close)
  const generation = randomUUID()
  const messages = []
  const reports = []
  const listeners = new Set()
  const worker = createRuntimeWorker(generation, message => {
    messages.push(message)
    if (message.kind === 'worker.tool_request') {
      void worker.handle({
        kind: 'worker.command', version: 1, generation, command_id: randomUUID(),
        command: 'tool_decision', execution_id: message.execution_id, revision: message.revision,
        request_id: message.request_id, decision: decision.decision, reason_code: decision.reason_code,
      })
    }
    if (message.kind !== 'worker.report') return
    reports.push(message)
    for (const listener of listeners) listener(message)
  }, composeWorker({
    parent: layout.executionRoot,
    pi: {
      find: async () => pi,
      locateGateway: async () => ({ origin: gateway.origin, accountPin: 'agnes-cn/fixture' }),
    },
  }))
  t.after(() => worker.close())
  const command = {
    kind: 'worker.command', version: 1, generation, command_id: randomUUID(),
    command: 'start', execution_id: randomUUID(), revision: 3,
    plan: {
      runtime: 'pi', route, goal: 'Run a controlled tool', execution_timeout_ms: 30_000,
      approval_deadline_ms: 10_000, workspace: layout.workspace,
    },
  }
  assert.equal((await worker.handle(command)).ok, true)
  const final = await new Promise((resolve, reject) => {
    const prior = reports.find(report => report.execution_id === command.execution_id && terminal(report))
    if (prior) return resolve(prior)
    const signal = AbortSignal.timeout(15_000)
    const abort = () => { listeners.delete(listener); reject(new Error('Expected terminal report')) }
    function listener(report) {
      if (report.execution_id !== command.execution_id || !terminal(report)) return
      signal.removeEventListener('abort', abort)
      listeners.delete(listener)
      resolve(report)
    }
    listeners.add(listener)
    signal.addEventListener('abort', abort, { once: true })
  })
  return { final, gateway, messages }
}

test('installed Pi 1.10 does not execute a denied bash tool before the Host decision',
  { skip: pi?.version !== '1.10.0' && 'Pi 1.10.0 required for the real controlled-tool check' }, async t => {
    const layout = await stagedTask(t)
    const { final, gateway, messages } = await runControlledTool(t, layout, {
      gatewayOptions: { toolName: 'bash', args: { command: 'touch marker.txt' } },
      decision: { decision: 'deny', reason_code: 'command_not_allowed' },
    })

    const request = messages.find(message => message.kind === 'worker.tool_request')
    assert.ok(request)
    assert.equal(request.tool_name, 'shell.exec')
    assert.deepEqual(request.arguments, { command: 'touch', args: ['marker.txt'] })
    assert.deepEqual(messages.filter(message => message.kind === 'worker.tool_event'), [])
    assert.equal(final.run.evidence.outcome, 'normal')
    assert.equal(final.run.evidence.candidate_text, 'MOFANG_OK')
    // The command would have created marker.txt had Pi executed it before the denial.
    assert.deepEqual(await readdir(layout.workRoot), ['scratch.txt'])
    assert.deepEqual(gateway.requests[0].tools, ['read', 'write', 'bash'])
    assert.ok(gateway.requests[1].messages.some(message => message.role === 'tool'))
  })

test('installed Pi 1.10 reports a locally rejected tool call without sending a Host request',
  { skip: pi?.version !== '1.10.0' && 'Pi 1.10.0 required for the real controlled-tool check' }, async t => {
    const layout = await stagedTask(t)
    const { final, gateway, messages } = await runControlledTool(t, layout, {
      gatewayOptions: { toolName: 'bash', args: { command: 'touch marker.txt && echo hi' } },
      decision: { decision: 'allow', reason_code: 'allowed_workspace_operation' },
    })

    // Shell metacharacters fail the bridge's strict mapping, so no Host request is ever sent.
    assert.equal(messages.some(message => message.kind === 'worker.tool_request'), false)
    const denials = messages.filter(message => message.kind === 'worker.tool_denial')
    assert.equal(denials.length, 1)
    assert.equal(denials[0].tool_name, 'shell.exec')
    assert.equal(denials[0].reason_code, 'invalid_arguments')
    assert.equal(final.run.evidence.outcome, 'normal')
    assert.equal(final.run.evidence.candidate_text, 'MOFANG_OK')
    assert.deepEqual(await readdir(layout.workRoot), ['scratch.txt'])
    assert.ok(gateway.requests[1].messages.some(message => message.role === 'tool'))
  })

test('installed Pi 1.10 executes an allowed write tool inside the task copy',
  { skip: pi?.version !== '1.10.0' && 'Pi 1.10.0 required for the real controlled-tool check' }, async t => {
    const layout = await stagedTask(t)
    const content = '# Agent 应用\n\n受控写入内容。\n'
    const { final, gateway, messages } = await runControlledTool(t, layout, {
      gatewayOptions: { toolName: 'write', args: { path: 'workdir01/answer.md', content } },
      decision: { decision: 'allow', reason_code: 'approval_granted' },
    })

    const request = messages.find(message => message.kind === 'worker.tool_request')
    assert.ok(request)
    assert.equal(request.tool_name, 'fs.write')
    assert.deepEqual(request.arguments, { path: 'workdir01/answer.md', content })
    assert.deepEqual(request.symlinks, [])
    const events = messages.filter(message => message.kind === 'worker.tool_event')
    assert.deepEqual(events.map(event => event.status), ['started', 'finished'])
    assert.equal(final.run.evidence.outcome, 'normal')
    assert.equal(final.run.evidence.candidate_text, 'MOFANG_OK')
    // Pi's write tool creates parent directories inside the task copy only.
    assert.equal(await readFile(join(layout.workRoot, 'workdir01', 'answer.md'), 'utf8'), content)
    assert.deepEqual(await readdir(layout.workRoot), ['scratch.txt', 'workdir01'])
    assert.deepEqual(gateway.requests[0].tools, ['read', 'write', 'bash'])
  })

test('installed Pi 1.10 executes an allowed read tool and publishes its lifecycle events',
  { skip: pi?.version !== '1.10.0' && 'Pi 1.10.0 required for the real controlled-tool check' }, async t => {
    const layout = await stagedTask(t)
    const { final, messages } = await runControlledTool(t, layout, {
      gatewayOptions: { toolName: 'read', args: { path: 'scratch.txt' } },
      decision: { decision: 'allow', reason_code: 'allowed_workspace_operation' },
    })

    const request = messages.find(message => message.kind === 'worker.tool_request')
    assert.ok(request)
    assert.equal(request.tool_name, 'fs.read')
    assert.deepEqual(request.arguments, { path: 'scratch.txt' })
    const events = messages.filter(message => message.kind === 'worker.tool_event')
    assert.deepEqual(events.map(event => event.status), ['started', 'finished'])
    assert.equal(events[0].request_id, request.request_id)
    assert.equal(final.run.evidence.outcome, 'normal')
    assert.equal(final.run.evidence.candidate_text, 'MOFANG_OK')
    assert.deepEqual(await readdir(layout.workRoot), ['scratch.txt'])
  })

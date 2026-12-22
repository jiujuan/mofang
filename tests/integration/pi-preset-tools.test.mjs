// M2 default Pi preset tool bindings: published catalog bindings, fixed policy snapshot and fail-closed bash.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { initializePiPreset } from '@mofang/platform-core'
import { createHostFixture } from '../support/host-fixture.mjs'

const route = 'agnes-cn/agnes-2.5-flash'
const metadata = (idempotency_key = randomUUID()) => ({ request_id: randomUUID(), idempotency_key })

async function fixture(t) {
  const env = await createHostFixture(t, {
    prefix: 'mofang-pi-preset-tools-',
    start: Date.UTC(2026, 11, 22, 9, 0, 0),
    probe: {
      runtime: { status: 'ready', version: '1.10.0' },
      gateway: { status: 'ready', routes: [{ route, routing: 'exact' }] },
    },
  })
  const host = env.open()
  return {
    ...env,
    host,
    async submit() {
      const summary = await host.catalog.getAgentRunSummary(host.session, { agent_id: 'pi' })
      const candidate = summary.model_candidates.find(item => item.selection.route === route)
      return host.tasks.submitTask(host.session, {
        workspace_id: host.workspace, agent_id: 'pi', expected_agent_version_id: summary.agent_version_id,
        model_binding_id: candidate.model_binding_id, input_refs: [], goal: '查看仓库结构',
      }, metadata())
    },
    async startTask() {
      await host.execution.tick(host.session)
      const [start] = env.outgoing
      assert.equal(start.command, 'start')
      host.execution.receive({
        kind: 'worker.report', version: 1, generation: start.generation, command_id: start.command_id,
        execution_id: start.execution_id, revision: start.revision, source_key: 'fixture-running',
        occurred_at: new Date(env.now()).toISOString(), run: { state: 'running' },
      })
      return start
    },
    toolRequest(start, tool, args) {
      const requestId = randomUUID()
      const before = env.outgoing.length
      host.execution.receive({
        kind: 'worker.tool_request', version: 1, generation: start.generation, command_id: start.command_id,
        execution_id: start.execution_id, revision: start.revision, request_id: requestId,
        tool_name: tool, arguments: args, arguments_hash: env.hash(JSON.stringify(args)),
        argument_summary: `${tool} ${Object.keys(args).join(',')}`, allowed_roots: ['.'], symlinks: [],
        occurred_at: new Date(env.now()).toISOString(),
      })
      const decided = env.outgoing.slice(before).filter(command => command.command === 'tool_decision').at(-1)
      return { requestId, decided }
    },
  }
}

test('default Pi preset publishes bound tools and fixes them in the execution policy snapshot', async t => {
  const env = await fixture(t)
  const { host } = env
  const summary = await host.catalog.getAgentRunSummary(host.session, { agent_id: 'pi' })
  assert.deepEqual(summary.capabilities.allowed_tools, ['fs.read', 'fs.write'])
  assert.equal(summary.capabilities.approval_mode, 'required')
  assert.equal(initializePiPreset(host.services, host.session), host.piVersion)

  const task = await env.submit()
  const policy = env.sql(db => JSON.parse(db.prepare(
    "SELECT content_json FROM snapshots WHERE execution_id = ? AND kind = 'policy'",
  ).get(task.execution_id).content_json)).tool_policy
  assert.deepEqual(policy.allowed_tools, ['fs.read', 'fs.write'])
  assert.equal(policy.approval_mode, 'required')
  assert.equal(policy.approval_level, 'auto')
  assert.deepEqual(policy.tools.map(tool => tool.tool_id), ['fs.read', 'fs.write'])
  const bindings = env.sql(db => db.prepare(`SELECT catalog_entries.id FROM agent_bindings
    JOIN catalog_versions ON catalog_versions.id = agent_bindings.catalog_version_id
    JOIN catalog_entries ON catalog_entries.id = catalog_versions.entry_id
    WHERE agent_bindings.agent_version_id = ? AND agent_bindings.kind = 'tool'
    ORDER BY catalog_entries.id`).all(host.piVersion).map(row => row.id))
  assert.deepEqual(bindings, ['fs.read', 'fs.write'])
})

test('default preset allows fs.read, asks to confirm fs.write and fails closed on shell.exec', async t => {
  const env = await fixture(t)
  await env.submit()
  const start = await env.startTask()
  const read = env.toolRequest(start, 'fs.read', { path: 'out/note.md' })
  assert.equal(read.decided.decision, 'allow')
  assert.equal(read.decided.reason_code, 'allowed_workspace_operation')

  const write = env.toolRequest(start, 'fs.write', { path: 'out/note.md', content: '# 标题' })
  assert.equal(write.decided.decision, 'pending_approval')
  assert.equal(write.decided.reason_code, 'approval_required')

  const shell = env.toolRequest(start, 'shell.exec', { command: 'ls', args: [] })
  assert.equal(shell.decided.decision, 'deny')
  assert.equal(shell.decided.reason_code, 'tool_not_registered')
  const listed = await env.host.call('approvals.list', {})
  assert.equal(listed.ok, true, JSON.stringify(listed.error))
  assert.deepEqual(listed.data.items.map(item => [item.tool_name, item.status]), [['fs.write', 'Pending']])
})

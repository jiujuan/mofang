import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { createHttpApp } from '@mofang/platform-host/http'
import { PlatformError, initializeToolCatalog, operationCapabilities } from '@mofang/platform-core'
import { apiErrorSchema, toolsListHttp, toolsListOperation } from '@mofang/contracts/public'
import { createHostFixture } from '../support/host-fixture.mjs'

const metadata = idempotency_key => ({ idempotency_key, request_id: randomUUID() })

async function fixture(t) {
  return createHostFixture(t, {
    prefix: 'mofang-tools-catalog-', start: Date.UTC(2026, 11, 18, 9, 0, 0), presets: ['tools'],
  })
}

function toolCounts(sql) {
  return sql(db => ({
    entries: db.prepare("SELECT count(*) AS n FROM catalog_entries WHERE kind = 'tool'").get().n,
    versions: db.prepare("SELECT count(*) AS n FROM catalog_versions WHERE kind = 'tool'").get().n,
    bindings: db.prepare("SELECT count(*) AS n FROM agent_bindings WHERE kind = 'tool'").get().n,
  }))
}

test('initializeToolCatalog seeds built-ins once and keeps a disabled tool disabled', async t => {
  const env = await fixture(t)
  let host = env.open()
  assert.deepEqual(toolCounts(env.sql), { entries: 3, versions: 3, bindings: 0 })
  const rows = env.sql(db => db.prepare(
    "SELECT e.id, e.name, e.status, v.version_no, v.spec_json FROM catalog_entries e " +
    "JOIN catalog_versions v ON v.entry_id = e.id AND v.kind = e.kind WHERE e.kind = 'tool' ORDER BY e.id",
  ).all())
  assert.deepEqual(rows.map(row => [row.id, row.name, row.status, row.version_no]), [
    ['fs.read', '读取文件', 'enabled', 1],
    ['fs.write', '写入文件', 'enabled', 1],
    ['shell.exec', '执行白名单命令', 'enabled', 1],
  ])
  assert.equal(JSON.parse(rows[2].spec_json).rules.kind, 'shell_command')

  // Idempotent while the catalog is already initialized.
  initializeToolCatalog(host.services, host.session)
  assert.deepEqual(toolCounts(env.sql), { entries: 3, versions: 3, bindings: 0 })

  // Disabling survives a restart and re-initialization; no new catalog version is written.
  env.sql(db => db.prepare("UPDATE catalog_entries SET status = 'disabled', revision = revision + 1 WHERE id = 'shell.exec'").run())
  host.storage.close()
  host = env.open()
  assert.deepEqual(toolCounts(env.sql), { entries: 3, versions: 3, bindings: 0 })
  assert.equal(env.sql(db => db.prepare("SELECT status, revision FROM catalog_entries WHERE id = 'shell.exec'").get()).status, 'disabled')
  assert.deepEqual(env.sql(db => db.prepare(
    "SELECT count(*) AS n FROM catalog_entries e JOIN catalog_entries d ON d.id = e.id WHERE e.kind = 'tool' AND d.status = 'enabled'",
  ).get()).n, 2)

  // Re-opening seeds only missing tools, never rewrites existing tool entries or versions.
  env.sql(db => db.prepare("UPDATE catalog_entries SET status = 'enabled' WHERE id = 'shell.exec'").run())
  const versionsBefore = toolCounts(env.sql)
  host.storage.close()
  env.open()
  assert.deepEqual(toolCounts(env.sql), versionsBefore)
})

test('tools.list returns ordered read-only summaries and enforces agents.read', async t => {
  const env = await fixture(t)
  const host = env.open()
  assert.equal(operationCapabilities['tools.list'], 'agents.read')

  const listed = await host.call('tools.list', {})
  assert.equal(listed.ok, true, JSON.stringify(listed.error))
  assert.deepEqual(listed.data, {
    items: [
      {
        tool_id: 'fs.read',
        name: '读取文件',
        purpose: '读取本轮输入与执行工作目录内的文件。',
        status: 'enabled',
        version: 1,
        risk_level: 'low',
        parameter_constraints: [{ name: 'path', required: true, summary: '执行工作目录或授权输入根内的相对路径。' }],
      },
      {
        tool_id: 'fs.write',
        name: '写入文件',
        purpose: '在执行工作目录内写入文件并作为产物候选。',
        status: 'enabled',
        version: 1,
        risk_level: 'low',
        parameter_constraints: [
          { name: 'path', required: true, summary: '执行工作目录内的相对路径。' },
          { name: 'content', required: true, summary: '写入的目标文件内容，受字节上限约束。' },
        ],
      },
      {
        tool_id: 'shell.exec',
        name: '执行白名单命令',
        purpose: '仅执行白名单内的命令，高风险操作需要确认。',
        status: 'enabled',
        version: 1,
        risk_level: 'high',
        parameter_constraints: [
          { name: 'command', required: true, summary: '白名单内的命令名。' },
          { name: 'args', required: true, summary: '命令参数列表，受数量与长度上限约束。' },
        ],
      },
    ],
  })
  const serialized = JSON.stringify(listed.data)
  for (const forbidden of ['/tmp', '/home', '/Users', 'C:\\\\', 'credential', 'api_key', 'password']) {
    assert.equal(serialized.includes(forbidden), false, forbidden)
  }
  assert.equal((await host.call('tools.list', { status: 'enabled' })).error.code, 'MALFORMED_REQUEST')

  // Member, Builder and Admin hold agents.read; Approver does not.
  const current = (await host.call('identity.current', {})).data
  const toApprover = await host.call('identity.switchRole', {
    role: 'Approver', expected_revision: current.revision,
  }, metadata('tools-approver'))
  assert.equal(toApprover.ok, true, JSON.stringify(toApprover.error))
  assert.equal((await host.call('tools.list', {})).error.code, 'ROLE_FORBIDDEN')

  const toBuilder = await host.call('identity.switchRole', {
    role: 'Builder', expected_revision: toApprover.data.revision,
  }, metadata('tools-builder'))
  assert.equal(toBuilder.ok, true, JSON.stringify(toBuilder.error))
  assert.equal((await host.call('tools.list', {})).data.items.length, 3)

  const toAdmin = await host.call('identity.switchRole', {
    role: 'Admin', expected_revision: toBuilder.data.revision,
  }, metadata('tools-admin'))
  assert.equal(toAdmin.ok, true, JSON.stringify(toAdmin.error))
  assert.equal((await host.call('tools.list', {})).data.items.length, 3)
})

test('tools.list HTTP route returns summaries and maps malformed, missing session and role errors', async t => {
  const env = await fixture(t)
  const host = env.open()
  const app = await createHttpApp({
    resolveSession: () => host.session,
    tools: { listTools: (session, input) => host.tools.listTools(session, input) },
  })
  t.after(() => app.close())
  const ok = await app.inject({ method: toolsListHttp.method, url: toolsListHttp.path })
  assert.equal(ok.statusCode, 200)
  assert.deepEqual(toolsListOperation.output.parse(ok.json()).items.map(item => item.tool_id),
    ['fs.read', 'fs.write', 'shell.exec'])

  const malformed = await app.inject({ method: toolsListHttp.method, url: toolsListHttp.path + '?status=enabled' })
  assert.equal(malformed.statusCode, 400)
  assert.equal(apiErrorSchema.parse(malformed.json()).code, 'MALFORMED_REQUEST')

  const forbidden = await createHttpApp({
    resolveSession: () => host.session,
    tools: { listTools: () => { throw new PlatformError('ROLE_FORBIDDEN') } },
  })
  t.after(() => forbidden.close())
  const denied = await forbidden.inject({ method: toolsListHttp.method, url: toolsListHttp.path })
  assert.equal(denied.statusCode, 403)
  assert.equal(apiErrorSchema.parse(denied.json()).code, 'ROLE_FORBIDDEN')

  const anonymous = await createHttpApp({
    tools: { listTools: () => ({ items: [] }) },
  })
  t.after(() => anonymous.close())
  const expired = await anonymous.inject({ method: toolsListHttp.method, url: toolsListHttp.path })
  assert.equal(expired.statusCode, 401)
  assert.equal(apiErrorSchema.parse(expired.json()).code, 'SESSION_EXPIRED')
})

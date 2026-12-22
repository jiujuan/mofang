// Pure mapping and Host-decision correlation tests for the injected Pi tool guard.
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setImmediate } from 'node:timers'
import { test } from 'node:test'
import {
  createPiToolBridge, describePiToolRejection, mapPiToolToPlatform, piToolGuardRequestPrefix,
} from '@mofang/runtime/adapters/pi-rpc/pi-tool-bridge'

const flush = () => new Promise(resolve => setImmediate(resolve))

const confirm = (id, payload) => ({
  type: 'extension_ui_request', id, method: 'confirm', title: 'Mofang tool authorization',
  message: piToolGuardRequestPrefix + JSON.stringify(payload),
})

test('mapPiToolToPlatform maps only the declared Pi allowlist with exact argument shapes', () => {
  assert.deepEqual(mapPiToolToPlatform('read', { path: 'out/note.md' }), {
    tool_name: 'fs.read', args: { path: 'out/note.md' }, symlinks: [],
  })
  assert.deepEqual(mapPiToolToPlatform('write', { path: 'out/note.md', content: '# 标题' }), {
    tool_name: 'fs.write', args: { path: 'out/note.md', content: '# 标题' }, symlinks: [],
  })
  assert.deepEqual(mapPiToolToPlatform('bash', { command: 'ls -la' }), {
    tool_name: 'shell.exec', args: { command: 'ls', args: ['-la'] },
  })
  for (const [toolName, input] of [
    ['read', { path: 'out/note.md', offset: 1 }],
    ['read', { path: 'out/note.md', limit: 10 }],
    ['read', { path: 42 }],
    ['bash', { command: 'ls -la && find . | head -50' }],
    ['bash', { command: 'echo "hi" > marker.txt' }],
    ['bash', { command: 'touch `whoami`' }],
    ['bash', { command: 'echo $(id)' }],
    ['bash', { command: 'ls -la', timeout: 1000 }],
    ['bash', { command: '   ' }],
    ['edit', { path: 'a.txt', edits: [] }],
    ['write', { path: 'a.txt' }],
    ['write', { path: 'a.txt', content: 1 }],
    ['write', { path: 'a.txt', content: 'x', extra: true }],
    ['codemode', { code: 'return 1' }],
  ]) {
    assert.equal(mapPiToolToPlatform(toolName, input), undefined, `${toolName} ${JSON.stringify(input)}`)
  }
})

test('createPiToolBridge correlates Host decisions and fails closed on malformed or cancelled dialogs', async () => {
  const responses = []
  const calls = []
  const bridge = createPiToolBridge({
    requestTool: async input => {
      calls.push(input)
      return { request_id: 'req-1', decision: 'allow', reason_code: 'allowed_workspace_operation' }
    },
    sendResponse: (id, response) => responses.push({ id, response }),
  })

  assert.equal(bridge.handleExtensionUiRequest({ type: 'extension_ui_request', id: 'n1', method: 'notify', message: 'ready' }), false)
  assert.equal(bridge.handleExtensionUiRequest({ type: 'extension_ui_request', id: 'u0', method: 'confirm', message: 'unrelated' }), true)
  assert.equal(bridge.handleExtensionUiRequest(confirm('bad', { toolCallId: 'tc-bad', toolName: 'bash', input: { command: 'ls && rm -rf .' } })), true)
  assert.deepEqual(responses, [
    { id: 'u0', response: { cancelled: true } },
    { id: 'bad', response: { confirmed: false } },
  ])
  assert.deepEqual(calls, [])
  assert.equal(bridge.decisionFor('tc-bad').reason_code, 'tool_not_registered')

  assert.equal(bridge.handleExtensionUiRequest(confirm('u1', { toolCallId: 'tc-1', toolName: 'read', input: { path: 'a.txt' } })), true)
  assert.equal(bridge.handleExtensionUiRequest(confirm('u1', { toolCallId: 'tc-1', toolName: 'read', input: { path: 'a.txt' } })), true)
  assert.equal(bridge.handleExtensionUiRequest(confirm('u2', { toolCallId: 'tc-1', toolName: 'read', input: { path: 'a.txt' } })), true)
  await flush()
  assert.deepEqual(calls, [{ tool_name: 'fs.read', args: { path: 'a.txt' }, symlinks: [] }])
  assert.deepEqual(responses.slice(2), [
    { id: 'u1', response: { cancelled: true } },
    { id: 'u2', response: { cancelled: true } },
    { id: 'u1', response: { confirmed: true } },
  ])
  assert.equal(bridge.decisionFor('tc-1').decision, 'allow')
})

test('createPiToolBridge reports locally rejected calls with a platform tool name and reason code', async () => {
  assert.deepEqual(describePiToolRejection('bash'), { tool_name: 'shell.exec', reason_code: 'invalid_arguments' })
  assert.deepEqual(describePiToolRejection('read'), { tool_name: 'fs.read', reason_code: 'invalid_arguments' })
  assert.deepEqual(describePiToolRejection('edit'), { tool_name: 'edit', reason_code: 'tool_not_registered' })
  assert.deepEqual(describePiToolRejection('bad\u0000name'), { tool_name: 'bad name', reason_code: 'tool_not_registered' })

  const denied = []
  const bridge = createPiToolBridge({ sendResponse: () => {}, onDenied: denial => denied.push(denial) })
  // Malformed supported tool: reported with the precise argument reason.
  bridge.handleExtensionUiRequest(confirm('d1', { toolCallId: 'tc-1', toolName: 'bash', input: { command: 'ls && rm -rf .' } }))
  // Unsupported tool: reported as not registered.
  bridge.handleExtensionUiRequest(confirm('d2', { toolCallId: 'tc-2', toolName: 'edit', input: { path: 'a.txt' } }))
  // Missing Host request handler: mapped call denied with default_deny.
  bridge.handleExtensionUiRequest(confirm('d3', { toolCallId: 'tc-3', toolName: 'read', input: { path: 'a.txt' } }))
  await flush()
  assert.deepEqual(denied, [
    { tool_name: 'shell.exec', reason_code: 'invalid_arguments' },
    { tool_name: 'edit', reason_code: 'tool_not_registered' },
    { tool_name: 'fs.read', reason_code: 'default_deny' },
  ])
  assert.equal(bridge.decisionFor('tc-1').reason_code, 'tool_not_registered')
  assert.equal(bridge.decisionFor('tc-3').reason_code, 'default_deny')

  // A failing reporter must not change the local deny outcome.
  const throwing = createPiToolBridge({
    sendResponse: () => {},
    onDenied: () => { throw new Error('reporter_failed') },
  })
  throwing.handleExtensionUiRequest(confirm('d4', { toolCallId: 'tc-4', toolName: 'edit', input: {} }))
  assert.equal(throwing.decisionFor('tc-4').decision, 'deny')
})

test('createPiToolBridge cancels pending dialogs and denies when the Host decision fails', async () => {
  const responses = []
  const denyBridge = createPiToolBridge({
    requestTool: async () => ({ request_id: 'req-2', decision: 'deny', reason_code: 'command_not_allowed' }),
    sendResponse: (id, response) => responses.push({ id, response }),
  })
  denyBridge.handleExtensionUiRequest(confirm('u1', { toolCallId: 'tc-1', toolName: 'bash', input: { command: 'curl' } }))
  await flush()
  assert.deepEqual(responses, [{ id: 'u1', response: { confirmed: false } }])
  assert.equal(denyBridge.decisionFor('tc-1').reason_code, 'command_not_allowed')

  const pendingResponses = []
  const stalled = createPiToolBridge({
    requestTool: () => new Promise(() => {}),
    sendResponse: (id, response) => pendingResponses.push({ id, response }),
  })
  stalled.handleExtensionUiRequest(confirm('u2', { toolCallId: 'tc-2', toolName: 'read', input: { path: 'a.txt' } }))
  stalled.cancelPending()
  assert.deepEqual(pendingResponses, [{ id: 'u2', response: { cancelled: true } }])
  assert.equal(stalled.decisionFor('tc-2').reason_code, 'execution_stopped')
  assert.equal(stalled.handleExtensionUiRequest(confirm('u3', { toolCallId: 'tc-3', toolName: 'read', input: { path: 'a.txt' } })), true)
  assert.equal(pendingResponses[1].response.cancelled, true)

  const thrownResponses = []
  const throwing = createPiToolBridge({
    requestTool: async () => { throw new Error('host_disconnected') },
    sendResponse: (id, response) => thrownResponses.push({ id, response }),
  })
  throwing.handleExtensionUiRequest(confirm('u4', { toolCallId: 'tc-4', toolName: 'read', input: { path: 'a.txt' } }))
  await flush()
  assert.deepEqual(thrownResponses, [{ id: 'u4', response: { confirmed: false } }])
  assert.equal(throwing.decisionFor('tc-4').reason_code, 'default_deny')
})

test('mapPiToolToPlatform reports symlink prefixes relative to the task copy root', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'mofang-bridge-root-')))
  const target = await realpath(await mkdtemp(join(tmpdir(), 'mofang-bridge-target-')))
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {}))
  t.after(() => rm(target, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {}))
  await mkdir(join(root, 'out'))
  await writeFile(join(root, 'out', 'plain.md'), 'ok')
  assert.deepEqual(mapPiToolToPlatform('write', { path: 'out/new.md', content: 'x' }, root).symlinks, [])

  let linked = true
  try {
    await symlink(target, join(root, 'link'), 'junction')
  } catch {
    try {
      await symlink(target, join(root, 'link'), 'dir')
    } catch {
      linked = false
    }
  }
  if (linked) {
    assert.deepEqual(mapPiToolToPlatform('write', { path: 'link/new.md', content: 'x' }, root).symlinks, ['link'])
    assert.deepEqual(mapPiToolToPlatform('read', { path: 'link' }, root).symlinks, ['link'])
  }
})

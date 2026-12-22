// Pure mapping and Host-decision correlation tests for the injected Pi tool guard.
import assert from 'node:assert/strict'
import { setImmediate } from 'node:timers'
import { test } from 'node:test'
import { createPiToolBridge, mapPiToolToPlatform, piToolGuardRequestPrefix } from '@mofang/runtime/adapters/pi-rpc/pi-tool-bridge'

const flush = () => new Promise(resolve => setImmediate(resolve))

const confirm = (id, payload) => ({
  type: 'extension_ui_request', id, method: 'confirm', title: 'Mofang tool authorization',
  message: piToolGuardRequestPrefix + JSON.stringify(payload),
})

test('mapPiToolToPlatform maps only the declared Pi allowlist with exact argument shapes', () => {
  assert.deepEqual(mapPiToolToPlatform('read', { path: 'out/note.md' }), {
    tool_name: 'fs.read', args: { path: 'out/note.md' }, symlinks: [],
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
    ['write', { path: 'a.txt', content: 'x' }],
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

import { appendFileSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import process from 'node:process'
import { createInterface } from 'node:readline'
import { setTimeout } from 'node:timers'

const cwd = process.cwd()
const parent = dirname(cwd)
const scenario = readFileSync(join(parent, 'codex-scenario.txt'), 'utf8').trim()
const record = data => appendFileSync(join(parent, 'codex-observed.jsonl'), JSON.stringify(data) + '\n')
const send = value => process.stdout.write(JSON.stringify(value) + '\n')
const lines = createInterface({ input: process.stdin })

record({
  type: 'launch', cwd, pid: process.pid, argv: process.argv.slice(2),
  env: Object.keys(process.env), codexHome: process.env.CODEX_HOME,
  envHome: process.env.HOME, envTemp: process.env.TEMP ?? process.env.TMP,
  privateEnvironment: ['PATH', 'HOME', 'USERPROFILE', 'APPDATA', 'TMP', 'CODEX_HOME']
    .every(key => process.env[key] === cwd || process.env[key] === join(cwd, 'codex-home')) &&
    (process.platform !== 'win32' || ['HOMEDRIVE', 'LOGONSERVER', 'USERDOMAIN', 'USERNAME'].every(key => process.env[key] === '')),
})

if (scenario === 'normal') process.stderr.write('x'.repeat(20_000) + 'opaque private stderr')

let threadId = scenario === 'per_process' ? 'thread-fixture-' + process.pid : 'thread-fixture-1'
const turnId = 'turn-fixture-1'

function agentMessage(text, delta = true) {
  send({ jsonrpc: '2.0', method: 'item/started', params: { threadId, turnId, item: { type: 'agentMessage', id: 'item-1' } } })
  if (delta) {
    const half = Math.ceil(text.length / 2)
    send({ jsonrpc: '2.0', method: 'item/agentMessage/delta', params: { threadId, turnId, itemId: 'item-1', delta: text.slice(0, half) } })
    send({ jsonrpc: '2.0', method: 'item/agentMessage/delta', params: { threadId, turnId, itemId: 'item-1', delta: text.slice(half) } })
  }
  send({ jsonrpc: '2.0', method: 'item/completed', params: { threadId, turnId, item: { type: 'agentMessage', id: 'item-1', text } } })
}

function complete(status = 'completed') {
  send({
    jsonrpc: '2.0', method: 'turn/completed',
    params: { threadId, turnId, turn: { id: turnId, status, ...(status === 'failed' ? { error: { message: 'opaque error 429' } } : {}) } },
  })
}

function afterTurnStart() {
  if (scenario === 'normal' || scenario === 'per_process') {
    setTimeout(() => {
      send({ jsonrpc: '2.0', method: 'turn/started', params: { threadId, turnId, turn: { id: turnId } } })
      agentMessage('收到 😀')
      complete('completed')
    }, 5)
    return
  }
  if (scenario === 'stream') {
    setTimeout(() => {
      send({ jsonrpc: '2.0', method: 'turn/started', params: { threadId, turnId, turn: { id: turnId } } })
      send({ jsonrpc: '2.0', method: 'item/reasoning/summaryTextDelta', params: { threadId, turnId, itemId: 'r-1', delta: '先分析' } })
      send({ jsonrpc: '2.0', method: 'item/reasoning/summaryTextDelta', params: { threadId, turnId, itemId: 'r-1', delta: '问题。' } })
      send({ jsonrpc: '2.0', method: 'item/started', params: { threadId, turnId, item: { type: 'agentMessage', id: 'item-1' } } })
      for (const delta of ['## 标题\n\n', '正文内容']) {
        send({ jsonrpc: '2.0', method: 'item/agentMessage/delta', params: { threadId, turnId, itemId: 'item-1', delta } })
      }
      send({ jsonrpc: '2.0', method: 'item/completed', params: { threadId, turnId, item: { type: 'agentMessage', id: 'item-1', text: '## 标题\n\n正文内容' } } })
      complete('completed')
    }, 5)
    return
  }
  if (scenario === 'tool') {
    setTimeout(() => {
      send({ jsonrpc: '2.0', method: 'turn/started', params: { threadId, turnId, turn: { id: turnId } } })
      send({ jsonrpc: '2.0', method: 'item/started', params: { threadId, turnId, item: { type: 'commandExecution', id: 'cmd-1' } } })
      send({ jsonrpc: '2.0', method: 'item/completed', params: { threadId, turnId, item: { type: 'commandExecution', id: 'cmd-1' } } })
      agentMessage('收到 😀', false)
      complete('completed')
    }, 5)
    return
  }
  const approvalScenarios = {
    approval: {
      method: 'item/commandExecution/requestApproval',
      params: { threadId, turnId, itemId: 'cmd-1', command: 'git', args: ['status'] },
    },
    approval_deny: {
      method: 'item/commandExecution/requestApproval',
      params: { threadId, turnId, itemId: 'cmd-1', command: 'curl', args: ['http://example.com'] },
    },
    approval_write: {
      method: 'item/fileChange/requestApproval',
      params: { threadId, turnId, itemId: 'item-1', path: 'out/report.md', content: '正文内容' },
    },
  }
  if (Object.hasOwn(approvalScenarios, scenario)) {
    setTimeout(() => {
      send({ jsonrpc: '2.0', method: 'turn/started', params: { threadId, turnId, turn: { id: turnId } } })
      const request = approvalScenarios[scenario]
      send({ jsonrpc: '2.0', id: 'srv-1', method: request.method, params: request.params })
    }, 5)
    return
  }
  if (scenario === 'unsupported_request') {
    setTimeout(() => {
      send({ jsonrpc: '2.0', method: 'turn/started', params: { threadId, turnId, turn: { id: turnId } } })
      send({ jsonrpc: '2.0', id: 'srv-unsupported', method: 'item/tool/requestUserInput', params: { threadId, turnId } })
      agentMessage('收到 😀', false)
      complete('completed')
    }, 5)
    return
  }
  if (scenario === 'failed') {
    setTimeout(() => {
      send({ jsonrpc: '2.0', method: 'turn/started', params: { threadId, turnId, turn: { id: turnId } } })
      complete('failed')
    }, 5)
    return
  }
  if (scenario === 'hold') {
    setTimeout(() => {
      send({ jsonrpc: '2.0', method: 'turn/started', params: { threadId, turnId, turn: { id: turnId } } })
      record({ type: 'hold_ready', pid: process.pid })
    }, 5)
    return
  }
  if (scenario === 'exit') {
    setTimeout(() => {
      record({ type: 'exit', pid: process.pid })
      process.exitCode = 3
      process.stdin.destroy()
      lines.close()
    }, 5)
    return
  }
  if (scenario === 'thread_changed') {
    setTimeout(() => {
      send({ jsonrpc: '2.0', method: 'turn/started', params: { threadId, turnId, turn: { id: turnId } } })
      agentMessage('收到 😀', false)
      complete('completed')
    }, 40)
  }
}

lines.on('line', line => {
  let value
  try {
    value = JSON.parse(line)
  } catch {
    record({ type: 'invalid_json' })
    return
  }
  if (typeof value.method === 'string') {
    const isRequest = Object.hasOwn(value, 'id')
    record({ type: isRequest ? 'request' : 'notification', method: value.method, ...(isRequest ? { params: value.params } : {}) })
    if (!isRequest) return
    const id = value.id
    if (value.method === 'initialize') {
      if (scenario === 'bad_handshake') {
        send({ jsonrpc: '2.0', id, error: { code: -32600, message: 'initialize rejected' } })
      } else {
        send({
          jsonrpc: '2.0', id,
          result: { userAgent: 'codex-fixture/0.171.0', protocolVersion: scenario === 'bad_protocol' ? '2' : '1' },
        })
      }
      return
    }
    if (value.method === 'thread/start') {
      if (scenario === 'empty_thread') {
        send({ jsonrpc: '2.0', id, result: {} })
        return
      }
      send({ jsonrpc: '2.0', id, result: { thread: { id: threadId } } })
      if (scenario === 'thread_changed') {
        setTimeout(() => {
          threadId = 'thread-fixture-2'
          send({ jsonrpc: '2.0', method: 'thread/started', params: { thread: { id: threadId } } })
        }, 20)
      } else {
        setTimeout(() => {
          send({ jsonrpc: '2.0', method: 'thread/started', params: { thread: { id: threadId } } })
        }, 1)
      }
      return
    }
    if (value.method === 'turn/start') {
      send({ jsonrpc: '2.0', id, result: { turn: { id: turnId } } })
      afterTurnStart()
      return
    }
    if (value.method === 'turn/interrupt') {
      send({ jsonrpc: '2.0', id, result: {} })
      if (scenario === 'hold') {
        setTimeout(() => {
          send({ jsonrpc: '2.0', method: 'turn/completed', params: { threadId, turnId, turn: { id: turnId, status: 'interrupted' } } })
        }, 5)
      }
      return
    }
    send({ jsonrpc: '2.0', id, error: { code: -32601, message: 'unknown method' } })
    return
  }
  if (Object.hasOwn(value, 'id')) {
    record({ type: 'response_from_client', id: value.id, error: value.error ?? null, result: value.result ?? null })
    if ((scenario === 'approval' || scenario === 'approval_deny' || scenario === 'approval_write') && value.id === 'srv-1') {
      const accepted = value.result?.decision === 'accept'
      if (accepted) {
        const itemType = scenario === 'approval_write' ? 'fileChange' : 'commandExecution'
        const itemId = scenario === 'approval_write' ? 'item-1' : 'cmd-1'
        send({ jsonrpc: '2.0', method: 'item/started', params: { threadId, turnId, item: { type: itemType, id: itemId } } })
        send({ jsonrpc: '2.0', method: 'item/completed', params: { threadId, turnId, item: { type: itemType, id: itemId, status: 'completed' } } })
      }
      agentMessage('收到 😀', false)
      complete('completed')
    }
  }
})

lines.on('close', () => {
  process.exit(process.exitCode ?? 0)
})

import { appendFileSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import process from 'node:process'
import { createInterface } from 'node:readline'

const cwd = process.cwd()
const parent = dirname(cwd)
const scenario = readFileSync(join(parent, 'peer.txt'), 'utf8')
const arg = name => process.argv[process.argv.indexOf(name) + 1]
const config = name => JSON.parse(readFileSync(join(arg('--agent-dir'), name + '.json'), 'utf8'))
const record = data => appendFileSync(join(parent, 'observed.jsonl'), JSON.stringify(data) + '\n')
const send = value => process.stdout.write(JSON.stringify(value) + '\n')
const route = arg('--model')
const lines = createInterface({ input: process.stdin })
let pendingTool
let promptCount = 0
record({ cwd, pid: process.pid, args: process.argv.slice(2), env: Object.keys(process.env),
  envHome: process.env.HOME, envTemp: process.env.TEMP ?? process.env.TMP,
  privateEnvironment: ['PATH', 'HOME', 'USERPROFILE', 'APPDATA', 'TMP'].every(key => process.env[key] === cwd) &&
    (process.platform !== 'win32' || ['HOMEDRIVE', 'LOGONSERVER', 'USERDOMAIN', 'USERNAME'].every(key => process.env[key] === '')),
  agentDir: arg('--agent-dir'), settings: config('settings'), models: config('models'),
  guardSource: readFileSync(join(arg('--agent-dir'), 'tool-guard.mjs'), 'utf8') })

function requestTool(toolCallId, toolName, input, fail) {
  send({ type: 'tool_execution_start', toolCallId, toolName, args: input })
  send({ type: 'extension_ui_request', id: 'ui-' + toolCallId, method: 'confirm',
    title: 'Mofang tool authorization',
    message: 'MOFANG_TOOL_REQUEST_V1:' + JSON.stringify({ toolCallId, toolName, input }) })
  pendingTool = { toolCallId, fail }
}

function finish(stopReason = 'stop', text = '收到 😀', aborted = false, thinking = 'not a result') {
  send({ type: 'message_end', message: { role: 'assistant', stopReason, content: [
    { type: 'thinking', thinking }, { type: 'text', text }, { type: 'text', text: '' },
  ] } })
  send({ type: 'agent_end' })
  send({ type: 'agent_settled', aborted })
}

lines.on('line', line => {
  const { type, id, ...data } = JSON.parse(line)
  record({ type, ...data })
  const respond = data => send({ type: 'response', id, command: type, success: true, data })
  if (type === 'set_auto_retry') {
    respond()
    send({ type: 'extension_ui_request', id: 'guard-ready', method: 'notify',
      message: 'mofang-tool-guard-ready', notifyType: 'info' })
    if (scenario === 'normal') respond()
  } else if (type === 'extension_ui_response') {
    if (pendingTool && id === 'ui-' + pendingTool.toolCallId) {
      const { toolCallId, fail } = pendingTool
      pendingTool = undefined
      const allowed = data.confirmed === true
      send({ type: 'tool_execution_end', toolCallId, isError: !allowed || fail })
      finish()
    }
  } else if (type === 'get_state') {
    if (scenario === 'mismatched_response') {
      send({ type: 'response', id, command: 'set_model', success: true })
      return
    }
    // Mirrors Pi 1.10.0 get_state: a native sessionId exists even in --no-session mode. Use the
    // PID so concurrent fixture processes (and their persisted bindings) never collide.
    respond({ model: { provider: 'mofang-magpie', id: scenario === 'wrong_model' ? 'other' : route },
      autoCompactionEnabled: scenario === 'compaction', sessionId: 'pi-session-' + process.pid,
      sessionFile: join(cwd, 'agent', 'session.jsonl') })
  } else if (type === 'prompt') {
    if (scenario === 'handled') {
      respond({ disposition: 'handled' })
      return
    }
    if (scenario === 'normal') {
      process.stderr.write('x'.repeat(20_000) + 'opaque private stderr')
      send({ type: 'future.event' })
      send({ type: 'agent_start' })
      finish()
      respond({ disposition: 'started' })
      return
    }
    if (scenario === 'continuation') {
      promptCount += 1
      respond({ disposition: 'started' })
      send({ type: 'agent_start' })
      send({ type: 'message_start', message: { role: 'assistant', content: [] } })
      const text = promptCount === 1 ? '前半段' : '后半段'
      send({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: text } })
      finish(promptCount === 1 ? 'length' : 'stop', text)
      return
    }
    if (scenario === 'stream') {
      send({ type: 'agent_start' })
      send({ type: 'message_start', message: { role: 'assistant', content: [] } })
      send({ type: 'message_update', assistantMessageEvent: { type: 'thinking_start', contentIndex: 0 } })
      send({ type: 'message_update', assistantMessageEvent: { type: 'thinking_delta', contentIndex: 0, delta: '先分析' } })
      send({ type: 'message_update', assistantMessageEvent: { type: 'thinking_delta', contentIndex: 0, delta: '问题。' } })
      send({ type: 'message_update', assistantMessageEvent: { type: 'thinking_end', contentIndex: 0, content: '先分析问题。' } })
      send({ type: 'message_update', assistantMessageEvent: { type: 'text_start', contentIndex: 1 } })
      send({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', contentIndex: 1, delta: '## 标题\n\n' } })
      send({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', contentIndex: 1, delta: '正文内容' } })
      send({ type: 'message_update', assistantMessageEvent: { type: 'text_end', contentIndex: 1, content: '## 标题\n\n正文内容' } })
      finish('stop', '## 标题\n\n正文内容', false, '先分析问题。')
      respond({ disposition: 'started' })
      return
    }
    const queued = scenario === 'queued' || scenario === 'queued_only'
    respond({ disposition: queued ? 'queued' : 'started' })
    if (scenario !== 'queued_only') send({ type: 'agent_start' })
    if (scenario === 'empty') finish('stop', '   ')
    if (scenario === 'truncated') finish('length')
    if (scenario === 'error') finish('error', 'opaque error body 429')
    if (scenario === 'tool') {
      requestTool('tc-1', 'read', { path: 'out/note.md' }, false)
      return
    }
    if (scenario === 'tool_fail') {
      requestTool('tc-1', 'read', { path: 'out/note.md' }, true)
      return
    }
    if (scenario === 'tool_denied') {
      requestTool('tc-1', 'bash', { command: 'curl' }, false)
      return
    }
    if (scenario === 'tool_local_denial') {
      requestTool('tc-1', 'bash', { command: 'mkdir -p out && cat > out/a.md' }, false)
      return
    }
    if (scenario === 'queued' || scenario === 'queued_only') finish()
    if (scenario === 'end_only') send({ type: 'agent_end' })
    if (scenario === 'exit') {
      process.exitCode = 3
      lines.close()
      process.stdin.destroy()
    }
  } else if (type === 'abort' && scenario === 'stop') {
    finish('aborted', '', true)
    respond()
  }
})

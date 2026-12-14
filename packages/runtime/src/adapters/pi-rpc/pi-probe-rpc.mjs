import { Buffer } from 'node:buffer'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, realpath, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { performance } from 'node:perf_hooks'
import process from 'node:process'
import { clearTimeout, setTimeout } from 'node:timers'
import { URL } from 'node:url'

const provider = 'mofang-magpie'
const probeKey = 'mofang-loopback-probe'
const maxBytes = 2 * 1024 * 1024
const isolationFlags = [
  '--mode', 'rpc', '--no-session', '--no-tools', '--no-extensions', '--no-mcp', '--no-skills',
  '--no-prompt-templates', '--no-themes', '--no-context-files', '--no-approve', '--offline',
]

export const routes = Object.freeze([
  'agnes-cn/agnes-2.5-flash', 'agnes-cn/agnes-3.0-flash', 'agnes/agnes-3.0-flash',
  'agnes-plugin/agnes-2.5-flash', 'agnes-plugin/agnes-3.0-flash',
])

export function probeError(code) {
  return Object.assign(new Error(code), { code })
}

export function loopbackOrigin(value) {
  const url = new URL(value)
  if (!['http:', 'https:'].includes(url.protocol) ||
      !['127.0.0.1', '[::1]'].includes(url.hostname) || url.username || url.password ||
      url.pathname !== '/' || url.search || url.hash) throw probeError('unsafe_gateway_address')
  return url.origin
}

export async function findPi() {
  const packageName = '@earendil-works/pi-coding-agent'
  for (const dir of (process.env.PATH ?? '').split(delimiter)) {
    if (!isAbsolute(dir)) continue
    try {
      const candidates = [join(dir, 'node_modules', packageName),
        join(dir, '..', 'lib', 'node_modules', packageName)]
      if (process.platform !== 'win32') {
        const cli = await realpath(join(dir, 'pi')).catch(() => null)
        if (cli) candidates.unshift(dirname(dirname(dirname(cli))))
      }
      for (const path of candidates) {
        const root = await realpath(path).catch(() => null)
        if (!root) continue
        const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
        if (manifest.name !== packageName || typeof manifest.bin?.pi !== 'string' ||
            !/^\d+\.\d+\.\d+$/.test(manifest.version)) continue
        const entry = await realpath(resolve(root, manifest.bin.pi))
        const rel = relative(root, entry)
        if (rel && !rel.startsWith('..') && !isAbsolute(rel)) return { entry, version: manifest.version }
      }
    } catch {
      continue
    }
  }
  return null
}

function safeEnvironment(root) {
  const system = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    /^(systemroot|windir)$/i.test(key)))
  return {
    ...system, ...(process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {}), HOME: root, USERPROFILE: root, APPDATA: root, LOCALAPPDATA: root,
    XDG_CONFIG_HOME: root, XDG_DATA_HOME: root, XDG_CACHE_HOME: root,
    PWD: root, TEMP: root, TMP: root, TMPDIR: root, NO_COLOR: '1',
  }
}

export function rpcRecord(line) {
  let value
  try {
    value = JSON.parse(line)
  } catch {
    throw probeError('invalid_rpc_json')
  }
  if (!value || typeof value.type !== 'string' || Array.isArray(value)) throw probeError('invalid_rpc_record')
  if (value.type === 'response' &&
      (typeof value.id !== 'string' || typeof value.command !== 'string' || typeof value.success !== 'boolean')) {
    throw probeError('invalid_rpc_response')
  }
  if (value.type === 'agent_settled' && typeof value.aborted !== 'boolean') throw probeError('invalid_rpc_settled')
  return value
}

const knownEvents = new Set([
  'agent_start', 'turn_start', 'message_start', 'message_update', 'message_end',
  'turn_end', 'agent_end', 'agent_settled', 'auto_retry_start', 'auto_retry_end',
])

export async function runPi(pi, { origin, route, switchTo, localKey = probeKey, onRequest, terminate = false, signal }) {
  if (!routes.includes(route) || (switchTo && !routes.includes(switchTo))) throw probeError('invalid_route')
  if (pi.version !== '1.10.0') throw probeError('unsupported_pi_version')
  const baseUrl = loopbackOrigin(origin) + '/v1'
  const root = await mkdtemp(join(tmpdir(), 'mofang-pi-'))
  let child
  let closed
  let watchdog
  const events = []
  const pending = new Map()
  const result = { events, unknownEvents: 0, autoRetryEvents: 0 }
  const stop = () => child?.kill()
  try {
    signal?.throwIfAborted()
    signal?.addEventListener('abort', stop, { once: true })
    const agentDir = join(root, 'agent')
    await mkdir(agentDir)
    await Promise.all([
      writeFile(join(agentDir, 'settings.json'), JSON.stringify({
        retry: { enabled: false, maxRetries: 0, provider: { maxRetries: 0, timeoutMs: 100_000 } },
        compaction: { enabled: false },
      })),
      writeFile(join(agentDir, 'models.json'), JSON.stringify({ providers: { [provider]: {
        baseUrl, api: 'openai-completions', apiKey: localKey,
        models: [...new Set([route, switchTo].filter(Boolean))]
          .map(id => ({ id, name: id, input: ['text'], maxTokens: 128, contextWindow: 32000 })),
      } } })),
    ])
    signal?.throwIfAborted()
    child = spawn(process.execPath, [pi.entry, ...isolationFlags, '--agent-dir', agentDir,
      '--provider', provider, '--model', route], {
      cwd: root, env: safeEnvironment(root), shell: false, windowsHide: true,
      stdio: ['pipe', 'pipe', 'ignore'],
    })
    let sequence = 0
    let failure
    let resolveSettled
    const settled = new Promise(resolve => { resolveSettled = resolve })
    const fail = code => {
      failure ??= code
      for (const waiter of pending.values()) waiter.reject(probeError(failure))
      pending.clear()
      resolveSettled()
    }
    closed = new Promise(resolve => child.once('close', (code, exitSignal) => {
      result.exit = { code, signalled: exitSignal !== null }
      fail('pi_exited')
      resolve()
    }))
    child.on('error', () => fail('pi_spawn_failed'))
    child.stdin.on('error', () => fail('pi_stdin_failed'))
    watchdog = setTimeout(() => { fail('pi_setup_timeout'); stop() }, 15_000)
    let partial = ''
    let bytes = 0
    child.stdout.setEncoding('utf8').on('data', chunk => {
      bytes += Buffer.byteLength(chunk)
      if (bytes > maxBytes) { fail('rpc_output_limit'); stop(); return }
      const lines = (partial + chunk).split('\n')
      partial = lines.pop()
      try {
        for (const line of lines) {
          if (!line.trim()) continue
          const record = rpcRecord(line)
          if (record.type === 'response') {
            const waiter = pending.get(record.id)
            if (!waiter || waiter.type !== record.command) throw probeError('rpc_correlation_mismatch')
            pending.delete(record.id)
            if (!record.success) { waiter.reject(probeError('rpc_command_rejected')); continue }
            if (record.command === 'prompt' || record.command === 'abort') events.push(record.command + '.response')
            waiter.resolve(record.data)
          } else if (knownEvents.has(record.type)) {
            if (!['message_update', 'message_start', 'turn_start', 'turn_end'].includes(record.type)) events.push(record.type)
            if (record.type.startsWith('auto_retry_')) result.autoRetryEvents += 1
            if (record.type === 'message_end' && record.message?.role === 'assistant') {
              const message = record.message
              result.stopReason = ['stop', 'length', 'toolUse', 'error', 'aborted'].includes(message.stopReason) ?
                message.stopReason : 'unknown'
              result.hasAnswer = Array.isArray(message.content) &&
                message.content.some(part => part?.type === 'text' && typeof part.text === 'string' && !!part.text.trim())
              result.expectedAnswer = Array.isArray(message.content) && message.content
                .filter(part => part?.type === 'text' && typeof part.text === 'string')
                .map(part => part.text).join('').trim() === 'MOFANG_OK'
              const error = typeof message.errorMessage === 'string' ? message.errorMessage : ''
              // Only project known signals. SDK text is never logged or treated as a structured HTTP response.
              result.rpcError = {
                present: !!error, statusInText: Number(error.match(/(?:^|\b)(401|403|429|500|502|503)(?=\s|\b)/)?.[1]) || null,
                retryAfterField: Object.hasOwn(message, 'retryAfter'),
                statusField: Object.hasOwn(message, 'status') || Object.hasOwn(message, 'statusCode'),
              }
            }
            if (record.type === 'agent_settled') { result.aborted = record.aborted; resolveSettled() }
          } else {
            result.unknownEvents += 1
          }
        }
      } catch (error) {
        fail(error.code ?? 'invalid_rpc_record')
        stop()
      }
    })
    function command(type, data = {}) {
      if (failure) return Promise.reject(probeError(failure))
      const id = String(++sequence)
      return new Promise((resolve, reject) => {
        pending.set(id, { type, resolve, reject })
        child.stdin.write(JSON.stringify({ ...data, type, id }) + '\n')
      })
    }
    const matches = (model, expected) => model?.provider === provider && model.id === expected
    let state = await command('get_state')
    if (!matches(state?.model, route)) throw probeError('rpc_model_mismatch')
    if (switchTo) {
      if (!matches(await command('set_model', { provider, modelId: switchTo }), switchTo)) {
        throw probeError('rpc_model_mismatch')
      }
    }
    await command('set_auto_retry', { enabled: false })
    state = await command('get_state')
    if (state?.autoCompactionEnabled !== false || !matches(state.model, switchTo ?? route)) {
      throw probeError('rpc_state_mismatch')
    }
    result.model = state.model.id
    result.autoRetryDisabled = true
    if (!onRequest) return result

    clearTimeout(watchdog)
    watchdog = setTimeout(() => { fail('pi_timeout'); stop() }, 115_000)
    const started = performance.now()
    const acknowledgement = await command('prompt', { message: 'Reply with exactly MOFANG_OK.' })
    if (acknowledgement?.disposition !== 'started') throw probeError('prompt_not_started')
    const interrupt = onRequest === true ? null : Promise.race([onRequest, settled]).then(async () => {
      if (result.aborted !== undefined || failure) return
      if (terminate) stop()
      else await command('abort')
    })
    await Promise.all([settled, interrupt])
    result.durationMs = Math.round(performance.now() - started)
    if (result.aborted === undefined) {
      result.outcome = 'unconfirmed'
      result.reason = failure ?? 'missing_settled'
    } else if (result.aborted && result.stopReason === 'aborted') result.outcome = 'interrupted'
    else if (result.aborted) result.outcome = 'unconfirmed'
    else if (result.stopReason === 'stop' && result.hasAnswer && events.includes('agent_end')) result.outcome = 'normal'
    else result.outcome = 'failed'
    return result
  } finally {
    clearTimeout(watchdog)
    signal?.removeEventListener('abort', stop)
    if (child) {
      if (child.exitCode === null && child.signalCode === null) {
        const timer = setTimeout(stop, 1500)
        child.stdin.end()
        await closed
        clearTimeout(timer)
      } else {
        await closed
      }
    }
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
}

export async function readBounded(readable, limit = maxBytes) {
  const parts = []
  let bytes = 0
  for await (const chunk of readable) {
    bytes += chunk.length
    if (bytes > limit) throw probeError('response_limit')
    parts.push(chunk)
  }
  return Buffer.concat(parts).toString('utf8')
}

export async function listen(server) {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return 'http://127.0.0.1:' + server.address().port
}

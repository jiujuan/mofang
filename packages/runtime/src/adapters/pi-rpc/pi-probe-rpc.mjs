import { Buffer } from 'node:buffer'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, realpath, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { performance } from 'node:perf_hooks'
import process from 'node:process'
import { clearTimeout, setTimeout } from 'node:timers'
import { URL } from 'node:url'
import { engineConfig } from '@mofang/contracts/internal'

export const piProvider = 'mofang-magpie'
// Pi 版本从唯一配置源派生；findPi() 与启动门控共享同一值。
export const supportedPiVersion = engineConfig.pi.engineVersion
const probeKey = 'mofang-loopback-probe'
const maxBytes = 2 * 1024 * 1024
const isolationFlags = [
  '--mode', 'rpc', '--no-session', '--no-tools', '--no-extensions', '--no-mcp', '--no-skills',
  '--no-prompt-templates', '--no-themes', '--no-context-files', '--no-approve', '--offline',
]

// 候选路由同样来自唯一配置源，避免探测与网关目录判定使用不同清单。
// 显式放松为 string[]：调用方传入的是公共契约里的普通 string route，
// 若保留 as const 的字面量联合，会让 includes(plan.route) 在 TS 侧误报类型不匹配。
/** @type {readonly string[]} */
export const routes = Object.freeze(engineConfig.pi.routes.map(route => route))

// Magpie 契约制的版本闸门：只划下限并排除已知坏版本，精确兼容性交给行为探测。
// 三段式按数值逐段比较（与 Codex 的 compareEngineVersions 同语义），避免字符串比较把 0.1.9 排在 0.1.10 之后。
export function compareMagpieVersions(left, right) {
  const a = String(left).split('.').map(Number)
  const b = String(right).split('.').map(Number)
  for (let index = 0; index < 3; index += 1) {
    if (a[index] !== b[index]) return a[index] - b[index]
  }
  return 0
}

export function magpieVersionAllowed(version, config = engineConfig.pi) {
  if (typeof version !== 'string' || !/^\d+\.\d+\.\d+$/.test(version)) return false
  if (compareMagpieVersions(version, config.minimumMagpieVersion) < 0) return false
  return !config.excludedMagpieVersions.includes(version)
}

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

function contains(parent, path) {
  const rel = relative(parent, path)
  return !isAbsolute(rel) && rel.split(process.platform === 'win32' ? '\\' : '/')[0] !== '..'
}

export async function trustedPath(path, cwd, directory = false) {
  const canonical = await realpath(path)
  const info = await stat(canonical)
  if (contains(cwd, canonical) || (directory ? !info.isDirectory() : !info.isFile())) return null
  if (process.getuid && ((info.uid !== 0 && info.uid !== process.getuid()) || (info.mode & 0o022))) return null
  return canonical
}

export function absoluteSearchDirectories() {
  return (process.env.PATH ?? '').split(delimiter).filter(isAbsolute)
}

export async function findPi() {
  const packageName = '@earendil-works/pi-coding-agent'
  const cwd = await realpath(process.cwd())
  for (const dir of absoluteSearchDirectories()) {
    const candidates = [join(dir, 'node_modules', packageName), join(dir, '..', 'lib', 'node_modules', packageName)]
    if (process.platform !== 'win32') {
      const cli = await realpath(join(dir, 'pi')).catch(() => null)
      if (cli) candidates.unshift(dirname(dirname(dirname(cli))))
    }
    for (const path of candidates) {
      try {
        const root = await trustedPath(path, cwd, true)
        if (!root) continue
        const manifestPath = await trustedPath(join(root, 'package.json'), cwd)
        if (!manifestPath || !contains(root, manifestPath)) continue
        const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
        if (manifest.name !== packageName || typeof manifest.bin?.pi !== 'string' ||
            !/^\d+\.\d+\.\d+$/.test(manifest.version)) continue
        const entry = await trustedPath(resolve(root, manifest.bin.pi), cwd)
        if (entry && contains(root, entry)) return { entry, version: manifest.version }
      } catch {
        continue
      }
    }
  }
  return null
}

function safeEnvironment(root) {
  const system = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    /^(systemroot|windir|systemdrive)$/i.test(key)))
  // libuv fills certain missing Windows keys from the parent environment.
  const windows = process.platform === 'win32' ? {
    HOMEDRIVE: '', HOMEPATH: root, LOGONSERVER: '', USERDOMAIN: '', USERNAME: '',
  } : {}
  return {
    ...system, ...windows, ...(process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {}),
    PATH: root, HOME: root, USERPROFILE: root, APPDATA: root, LOCALAPPDATA: root,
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

export async function launchPi(pi, {
  origin, route, switchTo, localKey = probeKey, signal, stderr = 'ignore', parent = tmpdir(), maxTokens = 128, headers,
}) {
  if (!routes.includes(route) || (switchTo && !routes.includes(switchTo))) throw probeError('invalid_route')
  if (pi.version !== supportedPiVersion || !isAbsolute(pi.entry)) throw probeError('unsupported_pi_version')
  const baseUrl = loopbackOrigin(origin) + '/v1'
  const root = await mkdtemp(join(await realpath(parent), 'mofang-pi-'))
  const cleanup = () => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  try {
    signal?.throwIfAborted()
    const agentDir = join(root, 'agent')
    await mkdir(agentDir, { mode: 0o700 })
    // Wait for both writes before cleaning up on a partial failure.
    const files = await Promise.allSettled([
      writeFile(join(agentDir, 'settings.json'), JSON.stringify({
        retry: { enabled: false, maxRetries: 0, provider: { maxRetries: 0, timeoutMs: 100_000 } },
        compaction: { enabled: false },
      }), { mode: 0o600 }),
      writeFile(join(agentDir, 'models.json'), JSON.stringify({ providers: { [piProvider]: {
        baseUrl, api: 'openai-completions', apiKey: localKey, ...(headers ? { headers } : {}),
        models: [...new Set([route, switchTo].filter(Boolean))]
          .map(id => ({ id, name: id, input: ['text'], maxTokens, contextWindow: 32000 })),
      } } }), { mode: 0o600 }),
    ])
    if (files.some(file => file.status === 'rejected')) throw probeError('pi_configuration_failed')
    signal?.throwIfAborted()
    const child = spawn(process.execPath, [pi.entry, ...isolationFlags, '--agent-dir', agentDir,
      '--provider', piProvider, '--model', route], {
      cwd: root, env: safeEnvironment(root), shell: false, windowsHide: true,
      stdio: ['pipe', 'pipe', stderr],
    })
    return { child, cleanup }
  } catch (error) {
    try { await cleanup() } catch { throw probeError('pi_cleanup_failed') }
    throw error
  }
}

const knownEvents = new Set([
  'agent_start', 'turn_start', 'message_start', 'message_update', 'message_end',
  'turn_end', 'agent_end', 'agent_settled', 'auto_retry_start', 'auto_retry_end',
])

export async function runPi(pi, { origin, route, switchTo, localKey = probeKey, onRequest, terminate = false, signal }) {
  let child
  let cleanup
  let closed
  let watchdog
  const events = []
  const pending = new Map()
  const result = { events, unknownEvents: 0, autoRetryEvents: 0 }
  const stop = () => child?.kill()
  try {
    const launched = await launchPi(pi, { origin, route, switchTo, localKey, signal, headers: undefined })
    child = launched.child
    cleanup = launched.cleanup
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
    signal?.addEventListener('abort', stop, { once: true })
    if (signal?.aborted) stop()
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
    const matches = (model, expected) => model?.provider === piProvider && model.id === expected
    let state = await command('get_state')
    if (!matches(state?.model, route)) throw probeError('rpc_model_mismatch')
    if (switchTo) {
      if (!matches(await command('set_model', { provider: piProvider, modelId: switchTo }), switchTo)) {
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
    await cleanup?.()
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

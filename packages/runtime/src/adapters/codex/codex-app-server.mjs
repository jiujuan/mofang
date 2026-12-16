// Codex App Server JSONL probe: discovery, isolated launch, read-only handshake and compatibility matrix.
import { Buffer } from 'node:buffer'
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, readFile, realpath, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, isAbsolute, join, relative, resolve } from 'node:path'
import process from 'node:process'
import { setTimeout as delay } from 'node:timers/promises'
import { TextDecoder } from 'node:util'
import { engineConfig } from '@mofang/contracts/internal'

const { AbortController, AbortSignal } = globalThis

// 这些导出值全部派生自 engineConfig（唯一人工编辑源），这里不再写第二份版本字面量。
// 枚举值在 config 中用 as const 固定，解构后仍保留字面量类型，codex-execution.ts 可直接引用。
export const codexEngine = engineConfig.codex.engine
export const supportedCodexVersion = engineConfig.codex.engineVersion
export const supportedProtocolVersion = engineConfig.codex.protocolVersion
export const adapterVersion = engineConfig.codex.adapterVersion
const maxLineBytes = 2 * 1024 * 1024

export const codexCapabilities = Object.freeze({ ...engineConfig.codex.capabilities })

// Fixed version combinations validated before production execution. Real inference is verified in T12.
export const compatibilityMatrix = Object.freeze([
  Object.freeze({
    runtime: 'codex', engine: codexEngine, engine_version: supportedCodexVersion,
    adapter_version: adapterVersion, protocol_version: supportedProtocolVersion,
    capabilities: codexCapabilities, compatible: true,
  }),
])
export const codexCompatibilityMatrix = compatibilityMatrix

export function probeError(code) {
  return Object.assign(new Error(code), { code })
}

function contains(parent, path) {
  const rel = relative(parent, path)
  return !isAbsolute(rel) && rel.split(process.platform === 'win32' ? '\\' : '/')[0] !== '..'
}

async function trustedPath(path, cwd, directory = false) {
  const canonical = await realpath(path)
  const info = await stat(canonical)
  if (contains(cwd, canonical) || (directory ? !info.isDirectory() : !info.isFile())) return null
  if (process.getuid && ((info.uid !== 0 && info.uid !== process.getuid()) || (info.mode & 0o022))) return null
  return canonical
}

function absoluteSearchDirectories() {
  return (process.env.PATH ?? '').split(delimiter).filter(isAbsolute)
}

// 三段式版本号按数值逐段比较；清单在 findCodex 中已校验格式，这里只负责排序。
export function compareEngineVersions(left, right) {
  const a = String(left).split('.').map(Number)
  const b = String(right).split('.').map(Number)
  for (let index = 0; index < 3; index += 1) {
    if (a[index] !== b[index]) return a[index] - b[index]
  }
  return 0
}

/** @returns {Promise<{ entry: string, version: string } | null>} */
export async function findCodex() {
  const packageName = '@openai/codex'
  const cwd = await realpath(process.cwd())
  let newest = null
  for (const dir of absoluteSearchDirectories()) {
    const candidates = [join(dir, 'node_modules', '@openai', 'codex'), join(dir, '..', 'lib', 'node_modules', '@openai', 'codex')]
    for (const path of candidates) {
      try {
        const root = await trustedPath(path, cwd, true)
        if (!root) continue
        const manifestPath = await trustedPath(join(root, 'package.json'), cwd)
        if (!manifestPath || !contains(root, manifestPath)) continue
        const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
        if (manifest.name !== packageName || typeof manifest.version !== 'string' ||
            !/^\d+\.\d+\.\d+$/.test(manifest.version)) continue
        const bin = typeof manifest.bin === 'string' ? manifest.bin : manifest.bin?.codex
        if (typeof bin !== 'string') continue
        const entry = await trustedPath(resolve(root, bin), cwd)
        if (!entry || !contains(root, entry)) continue
        // 本机存在多个可信全局安装时取版本最新的一项，而不是 PATH 中先出现的旧安装。
        // 这不会绕过兼容门控：版本仍须与固定矩阵完全一致才允许启动或标记 ready。
        if (!newest || compareEngineVersions(manifest.version, newest.version) > 0) {
          newest = { entry, version: manifest.version }
        }
      } catch {
        continue
      }
    }
  }
  return newest
}

function safeEnvironment(root) {
  const system = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    /^(systemroot|windir|systemdrive)$/i.test(key)))
  const windows = process.platform === 'win32' ? {
    HOMEDRIVE: '', HOMEPATH: root, LOGONSERVER: '', USERDOMAIN: '', USERNAME: '',
  } : {}
  return {
    ...system, ...windows, ...(process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {}),
    PATH: root, HOME: root, USERPROFILE: root, APPDATA: root, LOCALAPPDATA: root,
    XDG_CONFIG_HOME: root, XDG_DATA_HOME: root, XDG_CACHE_HOME: root,
    CODEX_HOME: join(root, 'codex-home'),
    PWD: root, TEMP: root, TMP: root, TMPDIR: root, NO_COLOR: '1',
  }
}

/**
 * @param {{ entry: string, version: string }} codex
 * @param {{ signal?: AbortSignal, stderr?: string, parent?: string }} [options]
 */
export async function launchCodex(codex, { signal, stderr = 'pipe', parent = tmpdir() } = {}) {
  if (codex?.version !== supportedCodexVersion || !isAbsolute(codex?.entry ?? '')) {
    throw probeError('unsupported_codex_version')
  }
  const root = await mkdtemp(join(await realpath(parent), 'mofang-codex-'))
  const cleanup = () => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  try {
    signal?.throwIfAborted()
    await mkdir(join(root, 'codex-home'), { mode: 0o700 })
    const entry = codex.entry
    const script = /\.(?:c|m)?js$/i.test(entry)
    const command = script ? process.execPath : entry
    const args = script ? [entry, 'app-server'] : ['app-server']
    const child = spawn(command, args, {
      cwd: root, env: safeEnvironment(root), shell: false, windowsHide: true,
      stdio: ['pipe', 'pipe', stderr],
    })
    return { child, cleanup, root }
  } catch (error) {
    try { await cleanup() } catch { throw probeError('codex_cleanup_failed') }
    throw error
  }
}

export function parseCodexRecord(line) {
  let value
  try {
    value = JSON.parse(line)
  } catch {
    throw probeError('invalid_rpc_json')
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw probeError('invalid_rpc_record')
  if (value.jsonrpc !== undefined && value.jsonrpc !== '2.0') throw probeError('invalid_rpc_version')
  const hasId = typeof value.id === 'string' || (typeof value.id === 'number' && Number.isFinite(value.id))
  if (typeof value.method === 'string') {
    if (!value.method.trim()) throw probeError('invalid_rpc_method')
    if (value.params !== undefined && (value.params === null || typeof value.params !== 'object' || Array.isArray(value.params))) {
      throw probeError('invalid_rpc_params')
    }
    const params = value.params ?? {}
    if (hasId) return { type: 'request', id: value.id, method: value.method, params }
    return { type: 'notification', method: value.method, params }
  }
  if (!hasId) throw probeError('invalid_rpc_record')
  const hasResult = Object.hasOwn(value, 'result')
  const hasError = Object.hasOwn(value, 'error')
  if (hasResult === hasError) throw probeError('invalid_rpc_response')
  if (hasError) {
    const error = value.error
    if (!error || typeof error !== 'object' || Array.isArray(error) ||
        typeof error.code !== 'number' || typeof error.message !== 'string') {
      throw probeError('invalid_rpc_error')
    }
    return { type: 'response', id: value.id, error: { code: error.code, message: error.message.slice(0, 512) } }
  }
  return { type: 'response', id: value.id, result: value.result }
}

export function createCodexDecoder(emit, maxLine = maxLineBytes, maxOutput = 64 * 1024 * 1024) {
  const utf8 = new TextDecoder('utf-8', { fatal: true })
  let bytes = 0
  let remaining = Buffer.alloc(0)
  return {
    push(chunk) {
      bytes += chunk.length
      if (bytes > maxOutput) throw new Error('rpc_output_limit')
      const buffer = remaining.length ? Buffer.concat([remaining, chunk]) : chunk
      let offset = 0
      for (let newline = buffer.indexOf(10); newline !== -1; newline = buffer.indexOf(10, offset)) {
        if (newline - offset > maxLine) throw new Error('rpc_line_limit')
        const line = utf8.decode(buffer.subarray(offset, newline))
        if (line.trim()) emit(parseCodexRecord(line))
        offset = newline + 1
      }
      remaining = buffer.subarray(offset)
      if (remaining.length > maxLine) throw new Error('rpc_line_limit')
    },
    finish() {
      if (remaining.length) throw new Error('rpc_incomplete_line')
    },
  }
}

export function abortable(promise, signal) {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason)
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
    if (signal.aborted) abort()
    else signal.addEventListener('abort', abort, { once: true })
  })
}

export function connectCodex(child, onEvent) {
  const { stdin, stdout, stderr } = child
  if (!stdin || !stdout || !stderr) throw new Error('rpc_pipes_required')
  let sequence = 0
  let issue
  let stderrBytes = 0
  let resolveFailure
  const failed = new Promise(resolve => { resolveFailure = resolve })
  const pending = new Map()
  const completed = new Set()
  function fail(reason) {
    if (issue) return
    issue = reason
    for (const request of pending.values()) request.reject(new Error(reason))
    pending.clear()
    resolveFailure(reason)
  }
  const decoder = createCodexDecoder(record => {
    if (record.type === 'response') {
      const key = String(record.id)
      const request = pending.get(key)
      if (!request) {
        if (completed.has(key)) return
        throw new Error('rpc_correlation_mismatch')
      }
      pending.delete(key)
      completed.add(key)
      if (record.error) request.reject(probeError('rpc_command_rejected'))
      else request.resolve(record.result)
      return
    }
    onEvent(record)
  })
  stdout.on('data', chunk => {
    if (issue) return
    try { decoder.push(chunk) } catch { fail('protocol_error') }
  })
  stdout.on('end', () => {
    try { decoder.finish() } catch { fail('protocol_error') }
  })
  stderr.on('data', chunk => { stderrBytes = Math.min(16_385, stderrBytes + chunk.length) })
  stderr.on('error', () => fail('connection_lost'))
  stdout.on('error', () => fail('connection_lost'))
  stdin.on('error', () => fail('connection_lost'))
  child.on('error', () => fail('connection_lost'))
  let exit
  const closed = new Promise(resolve => child.once('close', (code, signal) => {
    exit = { code, signal }
    fail('connection_lost')
    resolve(exit)
  }))
  function write(value) {
    if (issue) throw new Error(issue)
    stdin.write(JSON.stringify(value) + '\n')
  }
  return {
    failed,
    issue: () => issue,
    exit: () => exit,
    stderrDiagnostic: () => stderrBytes > 16_384 ? 'stderr_truncated' : stderrBytes ? 'stderr_output' : undefined,
    request(method, params = {}, signal) {
      if (issue || signal?.aborted) return Promise.reject(new Error(issue ?? 'rpc_cancelled'))
      const id = ++sequence
      const key = String(id)
      const response = new Promise((resolve, reject) => {
        pending.set(key, { method, resolve, reject })
        try {
          write({ jsonrpc: '2.0', id, method, params })
        } catch (error) {
          pending.delete(key)
          reject(error)
        }
      })
      return signal ? abortable(response, signal) : response
    },
    notify(method, params = {}) {
      write({ jsonrpc: '2.0', method, params })
    },
    respondError(id, code, message) {
      write({ jsonrpc: '2.0', id, error: { code, message } })
    },
    async close(graceMs) {
      if (exit) return true
      stdin.end()
      async function wait(ms) {
        const timer = new AbortController()
        try {
          return await Promise.race([closed.then(() => true), delay(ms, false, { ref: false, signal: timer.signal })])
        } finally {
          timer.abort()
        }
      }
      if (await wait(graceMs)) return true
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
      return wait(1500)
    },
  }
}

// Read-only protocol probe: initialize + initialized only. No thread/turn is created, so no inference can start.
export async function runCodexProbe(codex, { signal, stderr = 'pipe', parent } = {}) {
  const launched = await launchCodex(codex, { signal, stderr, ...(parent !== undefined ? { parent } : {}) })
  let rpc
  try {
    rpc = connectCodex(launched.child, record => {
      if (record.type === 'request') throw probeError('unexpected_server_request')
    })
    const result = await rpc.request('initialize', {
      clientInfo: { name: 'mofang-probe', title: 'Mofang Codex Probe', version: adapterVersion },
    }, signal ?? AbortSignal.timeout(3000))
    if (!result || typeof result !== 'object' || Array.isArray(result)) throw probeError('invalid_initialize_result')
    if (result.protocolVersion !== undefined && String(result.protocolVersion) !== supportedProtocolVersion) {
      throw probeError('unsupported_protocol_version')
    }
    rpc.notify('initialized', {})
    return {
      handshake: true,
      userAgent: typeof result.userAgent === 'string' ? result.userAgent.slice(0, 128) : null,
      protocolVersion: supportedProtocolVersion,
    }
  } finally {
    await rpc?.close(1500).catch(() => {})
    await launched.cleanup().catch(() => {})
  }
}

const probeInfo = Object.freeze({
  engine: codexEngine, adapter_version: adapterVersion, protocol_version: supportedProtocolVersion,
  capabilities: codexCapabilities,
})

export async function probeCodexSummary({ find = findCodex, check = runCodexProbe } = {}) {
  const codex = await find().catch(() => null)
  if (!codex) {
    return { ...probeInfo, status: 'missing', engine_version: supportedCodexVersion, health: 'unavailable', compatible: false }
  }
  if (codex.version !== supportedCodexVersion) {
    return {
      ...probeInfo, status: 'incompatible', engine_version: codex.version,
      health: 'degraded', compatible: false,
    }
  }
  try {
    await check(codex, { signal: AbortSignal.timeout(3000) })
    return {
      ...probeInfo, status: 'ready', version: codex.version, engine_version: codex.version,
      health: 'available', compatible: true,
    }
  } catch {
    return {
      ...probeInfo, status: 'unavailable', engine_version: codex.version,
      health: 'unavailable', compatible: true,
    }
  }
}

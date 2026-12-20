// Codex App Server JSONL probe: discovery, isolated launch, read-only handshake and compatibility matrix.
import { spawn, type ChildProcess } from 'node:child_process'
import { mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import process from 'node:process'
import { compareEngineVersions, engineVersionAllowed } from '@mofang/contracts/internal'
import { engineConfig } from '../../engines.generated.js'
import { asRecord } from '../contract.js'
import {
  absoluteSearchDirectories, contains, createJsonlDecoder, createJsonlRpc, defaultMaxLineBytes,
  defaultMaxOutputBytes, probeError, safeEnvironment, trustedPath, type JsonlDecoder,
} from '../engine-process.js'

export { abortable } from '../contract.js'
export { compareEngineVersions, probeError }

// 这些导出值全部派生自 engineConfig（唯一人工编辑源），这里不再写第二份版本字面量。
// 枚举值在 config 中用 as const 固定，解构后仍保留字面量类型，codex-execution.ts 可直接引用。
export const codexEngine = engineConfig.codex.engine
export const minimumCodexVersion = engineConfig.codex.minimumEngineVersion
export const supportedProtocolVersion = engineConfig.codex.protocolVersion
export const adapterVersion = engineConfig.codex.adapterVersion

export const codexCapabilities = Object.freeze({ ...engineConfig.codex.capabilities })

export function codexVersionAllowed(version: unknown): boolean {
  return engineVersionAllowed('codex', version, engineConfig.codex)
}

// 契约制兼容矩阵：engine_version 为最低支持版本下限，行为契约由握手与执行链路验证。
export const compatibilityMatrix = Object.freeze([
  Object.freeze({
    runtime: 'codex', engine: codexEngine, engine_version: minimumCodexVersion,
    adapter_version: adapterVersion, protocol_version: supportedProtocolVersion,
    capabilities: codexCapabilities, compatible: true,
  }),
])
export const codexCompatibilityMatrix = compatibilityMatrix

export interface CodexInstall {
  entry: string
  version: string
}

export async function findCodex(): Promise<CodexInstall | null> {
  const packageName = '@openai/codex'
  const cwd = await realpath(process.cwd())
  let newest: CodexInstall | null = null
  for (const dir of absoluteSearchDirectories()) {
    const candidates = [join(dir, 'node_modules', '@openai', 'codex'), join(dir, '..', 'lib', 'node_modules', '@openai', 'codex')]
    for (const path of candidates) {
      try {
        const root = await trustedPath(path, cwd, true)
        if (!root) continue
        const manifestPath = await trustedPath(join(root, 'package.json'), cwd)
        if (!manifestPath || !contains(root, manifestPath)) continue
        const manifest = asRecord(JSON.parse(await readFile(manifestPath, 'utf8')))
        const version = manifest?.version
        if (manifest?.name !== packageName || typeof version !== 'string' ||
            !/^\d+\.\d+\.\d+$/.test(version)) continue
        const binField = manifest.bin
        const bin = typeof binField === 'string' ? binField : asRecord(binField)?.codex
        if (typeof bin !== 'string') continue
        const entry = await trustedPath(resolve(root, bin), cwd)
        if (!entry || !contains(root, entry)) continue
        // 本机存在多个可信全局安装时取版本最新的一项，而不是 PATH 中先出现的旧安装。
        // 这不会绕过兼容门控：版本仍须通过下限/黑名单策略与握手行为契约才允许启动或标记 ready。
        if (!newest || compareEngineVersions(version, newest.version) > 0) {
          newest = { entry, version }
        }
      } catch {
        continue
      }
    }
  }
  return newest
}

export interface LaunchCodexOptions {
  signal?: AbortSignal | undefined
  stderr?: 'ignore' | 'pipe' | 'inherit' | undefined
  parent?: string | undefined
}

export interface LaunchedCodex {
  child: ChildProcess
  cleanup: () => Promise<void>
  root: string
}

export async function launchCodex(codex: CodexInstall | null | undefined, {
  signal, stderr = 'pipe', parent = tmpdir(),
}: LaunchCodexOptions = {}): Promise<LaunchedCodex> {
  if (!codex || !codexVersionAllowed(codex.version) || !isAbsolute(codex.entry)) {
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
      cwd: root, env: safeEnvironment(root, { CODEX_HOME: join(root, 'codex-home') }), shell: false, windowsHide: true,
      stdio: ['pipe', 'pipe', stderr],
    })
    return { child, cleanup, root }
  } catch (error) {
    try { await cleanup() } catch { throw probeError('codex_cleanup_failed') }
    throw error
  }
}

export interface CodexRpcRequest {
  type: 'request'
  id: string | number
  method: string
  params: Record<string, unknown>
}

export interface CodexRpcNotification {
  type: 'notification'
  method: string
  params: Record<string, unknown>
}

export interface CodexRpcResponse {
  type: 'response'
  id: string | number
  result?: unknown
  error?: { code: number; message: string }
}

export type CodexRpcRecord = CodexRpcRequest | CodexRpcNotification | CodexRpcResponse

export function parseCodexRecord(line: string): CodexRpcRecord {
  let value: unknown
  try {
    value = JSON.parse(line)
  } catch {
    throw probeError('invalid_rpc_json')
  }
  const record = asRecord(value)
  if (!record) throw probeError('invalid_rpc_record')
  if (record.jsonrpc !== undefined && record.jsonrpc !== '2.0') throw probeError('invalid_rpc_version')
  const rawId = record.id
  const hasId = typeof rawId === 'string' || (typeof rawId === 'number' && Number.isFinite(rawId))
  const method = record.method
  if (typeof method === 'string') {
    if (!method.trim()) throw probeError('invalid_rpc_method')
    const rawParams = record.params
    if (rawParams !== undefined && (rawParams === null || typeof rawParams !== 'object' || Array.isArray(rawParams))) {
      throw probeError('invalid_rpc_params')
    }
    const params = rawParams === undefined ? {} : rawParams as Record<string, unknown>
    if (hasId) return { type: 'request', id: rawId as string | number, method, params }
    return { type: 'notification', method, params }
  }
  if (!hasId) throw probeError('invalid_rpc_record')
  const hasResult = Object.hasOwn(record, 'result')
  const hasError = Object.hasOwn(record, 'error')
  if (hasResult === hasError) throw probeError('invalid_rpc_response')
  if (hasError) {
    const error = asRecord(record.error)
    if (!error || typeof error.code !== 'number' || typeof error.message !== 'string') {
      throw probeError('invalid_rpc_error')
    }
    return {
      type: 'response', id: rawId as string | number,
      error: { code: error.code, message: error.message.slice(0, 512) },
    }
  }
  return { type: 'response', id: rawId as string | number, result: record.result }
}

export function createCodexDecoder(
  emit: (record: CodexRpcRecord) => void,
  maxLine = defaultMaxLineBytes,
  maxOutput = defaultMaxOutputBytes,
): JsonlDecoder {
  return createJsonlDecoder(emit, parseCodexRecord, { maxLine, maxOutput })
}

export function connectCodex(child: ChildProcess, onEvent: (event: CodexRpcRecord) => void) {
  const transport = createJsonlRpc<CodexRpcRecord>({
    child,
    parseLine: parseCodexRecord,
    readResponse(record) {
      if (record.type !== 'response') return null
      return { id: String(record.id), correlation: undefined, ok: record.error === undefined, data: record.result }
    },
    encodeRequest: (id, method, params) => JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n',
    onEvent,
  })
  return {
    failed: transport.failed,
    issue: transport.issue,
    exit: transport.exit,
    stderrDiagnostic: transport.stderrDiagnostic,
    request: transport.request,
    notify(method: string, params: Record<string, unknown> = {}) {
      transport.send(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n')
    },
    respondError(id: string | number, code: number, message: string) {
      transport.send(JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } }) + '\n')
    },
    respond(id: string | number, result: unknown) {
      transport.send(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n')
    },
    close: transport.close,
  }
}

// Read-only protocol probe: initialize + initialized only. No thread/turn is created, so no inference can start.
export async function runCodexProbe(codex: CodexInstall | null | undefined, {
  signal, stderr = 'pipe', parent,
}: LaunchCodexOptions = {}) {
  const launched = await launchCodex(codex, { signal, stderr, ...(parent !== undefined ? { parent } : {}) })
  let rpc: ReturnType<typeof connectCodex> | undefined
  try {
    rpc = connectCodex(launched.child, record => {
      if (record.type === 'request') throw probeError('unexpected_server_request')
    })
    const result = asRecord(await rpc.request('initialize', {
      clientInfo: { name: 'mofang-probe', title: 'Mofang Codex Probe', version: adapterVersion },
    }, signal ?? AbortSignal.timeout(3000)))
    if (!result) throw probeError('invalid_initialize_result')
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

export interface CodexProbeSummary {
  status: 'ready' | 'missing' | 'incompatible' | 'unavailable'
  engine: typeof codexEngine
  adapter_version: string
  protocol_version: string
  capabilities: typeof codexCapabilities
  engine_version: string
  health: 'available' | 'degraded' | 'unavailable'
  compatible: boolean
  version?: string
}

export async function probeCodexSummary({
  find = findCodex, check = runCodexProbe,
}: { find?: typeof findCodex; check?: typeof runCodexProbe } = {}): Promise<CodexProbeSummary> {
  const codex = await find().catch(() => null)
  if (!codex) {
    return { ...probeInfo, status: 'missing', engine_version: minimumCodexVersion, health: 'unavailable', compatible: false }
  }
  if (!codexVersionAllowed(codex.version)) {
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

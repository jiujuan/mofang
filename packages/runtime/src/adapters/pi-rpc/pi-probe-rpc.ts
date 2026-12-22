// Pi RPC probing: installation discovery, isolated launch, probe run and JSONL record validation.
import { Buffer } from 'node:buffer'
import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, realpath, readFile, rm, writeFile } from 'node:fs/promises'
import type { Server } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { performance } from 'node:perf_hooks'
import process from 'node:process'
import { URL } from 'node:url'
import { compareEngineVersions, engineVersionAllowed } from '@mofang/contracts/internal'
import { engineConfig } from '../../engines.generated.js'
import { asRecord } from '../contract.js'
import {
  absoluteSearchDirectories, contains, createJsonlRpc, errorCode, probeError, safeEnvironment, trustedPath,
  type JsonlRpcConnection,
} from '../engine-process.js'
import { piToolGuardSource } from './pi-tool-guard-source.js'

export { absoluteSearchDirectories, probeError, trustedPath }

export const piProvider = 'mofang-magpie'
// Pi 版本下限从唯一配置源派生；findPi() 与启动门控共享同一值。
export const minimumPiVersion = engineConfig.pi.minimumEngineVersion
const probeKey = 'mofang-loopback-probe'
const maxBytes = 2 * 1024 * 1024
// --tools is an explicit allowlist; --no-extensions still loads the explicitly injected -e guard.
// The guard must be active before any native tool can execute.
const isolationFlags = [
  '--mode', 'rpc', '--no-session', '--no-extensions', '--tools', 'read,write,bash', '--no-mcp', '--no-skills',
  '--no-prompt-templates', '--no-themes', '--no-context-files', '--no-approve', '--offline',
]

// 候选路由同样来自唯一配置源，避免探测与网关目录判定使用不同清单。
// 显式放宽为 string 元组：调用方传入的是公共契约里的普通 string route，
// 若保留字面量联合，会让 includes(plan.route) 在 TS 侧误报类型不匹配。
export const routes: readonly [string, ...string[]] = Object.freeze(engineConfig.pi.routes.map(route => route as string)) as readonly [string, ...string[]]

// 契约制版本闸门：三段式版本只划下限并排除已知坏版本，兼容性由隔离启动与 RPC 命令契约验证。
export const compareMagpieVersions = compareEngineVersions

export function magpieVersionAllowed(
  version: unknown,
  config: { minimumMagpieVersion: string; excludedMagpieVersions: readonly string[] } = engineConfig.pi,
): boolean {
  return engineVersionAllowed('pi', version, {
    minimumEngineVersion: config.minimumMagpieVersion,
    excludedEngineVersions: config.excludedMagpieVersions,
  })
}

export function piVersionAllowed(version: unknown): boolean {
  return engineVersionAllowed('pi', version, engineConfig.pi)
}

export function loopbackOrigin(value: string): string {
  const url = new URL(value)
  if (!['http:', 'https:'].includes(url.protocol) ||
      !['127.0.0.1', '[::1]'].includes(url.hostname) || url.username || url.password ||
      url.pathname !== '/' || url.search || url.hash) throw probeError('unsafe_gateway_address')
  return url.origin
}

export interface PiInstall {
  entry: string
  version: string
}

export async function findPi(): Promise<PiInstall | null> {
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
        const manifest = asRecord(JSON.parse(await readFile(manifestPath, 'utf8')))
        const binBytes = asRecord(manifest?.bin)
        const binPi = binBytes?.pi
        const version = manifest?.version
        if (manifest?.name !== packageName || typeof binPi !== 'string' ||
            typeof version !== 'string' || !/^\d+\.\d+\.\d+$/.test(version)) continue
        const entry = await trustedPath(resolve(root, binPi), cwd)
        if (entry && contains(root, entry)) return { entry, version }
      } catch {
        continue
      }
    }
  }
  return null
}

export type PiRpcRecord = { type: string } & Record<string, unknown>

export function rpcRecord(line: string): PiRpcRecord {
  let value: unknown
  try {
    value = JSON.parse(line)
  } catch {
    throw probeError('invalid_rpc_json')
  }
  const record = asRecord(value)
  if (!record || typeof record.type !== 'string') throw probeError('invalid_rpc_record')
  if (record.type === 'response' &&
      (typeof record.id !== 'string' || typeof record.command !== 'string' || typeof record.success !== 'boolean')) {
    throw probeError('invalid_rpc_response')
  }
  if (record.type === 'agent_settled' && typeof record.aborted !== 'boolean') throw probeError('invalid_rpc_settled')
  return record as PiRpcRecord
}

export interface LaunchPiOptions {
  origin: string
  route: string
  switchTo?: string | undefined
  localKey?: string | undefined
  signal?: AbortSignal | undefined
  stderr?: 'ignore' | 'pipe' | 'inherit' | undefined
  parent?: string | undefined
  /** Working directory for the engine process; defaults to the private execution root. */
  cwd?: string | undefined
  maxTokens?: number | undefined
  headers?: Record<string, string> | undefined
}

export interface LaunchedPi {
  child: ChildProcess
  cleanup: () => Promise<void>
  root: string
}

export async function launchPi(pi: PiInstall | null | undefined, {
  origin, route, switchTo, localKey = probeKey, signal, stderr = 'ignore', parent = tmpdir(), cwd, maxTokens = 128, headers,
}: LaunchPiOptions): Promise<LaunchedPi> {
  if (!routes.includes(route) || (switchTo && !routes.includes(switchTo))) throw probeError('invalid_route')
  if (!pi || !piVersionAllowed(pi.version) || !isAbsolute(pi.entry)) throw probeError('unsupported_pi_version')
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
        retry: { enabled: false, maxRetries: 0, provider: { maxRetries: 0, timeoutMs: 300_000 } },
        compaction: { enabled: false },
      }), { mode: 0o600 }),
      writeFile(join(agentDir, 'models.json'), JSON.stringify({ providers: { [piProvider]: {
        baseUrl, api: 'openai-completions', apiKey: localKey, ...(headers ? { headers } : {}),
        models: [...new Set([route, switchTo].filter((id): id is string => Boolean(id)))]
          .map(id => ({ id, name: id, input: ['text'], maxTokens, contextWindow: Math.max(65_536, maxTokens + 32_768) })),
      } } }), { mode: 0o600 }),
      writeFile(join(agentDir, 'tool-guard.mjs'), piToolGuardSource, { mode: 0o600 }),
    ])
    if (files.some(file => file.status === 'rejected')) throw probeError('pi_configuration_failed')
    signal?.throwIfAborted()
    const child = spawn(process.execPath, [pi.entry, ...isolationFlags, '--agent-dir', agentDir,
      '--extension', join(agentDir, 'tool-guard.mjs'),
      '--provider', piProvider, '--model', route], {
      cwd: cwd ?? root, env: safeEnvironment(root), shell: false, windowsHide: true,
      stdio: ['pipe', 'pipe', stderr],
    })
    return { child, cleanup, root }
  } catch (error) {
    try { await cleanup() } catch { throw probeError('pi_cleanup_failed') }
    throw error
  }
}

const knownEvents = new Set([
  'agent_start', 'turn_start', 'message_start', 'message_update', 'message_end',
  'turn_end', 'agent_end', 'agent_settled', 'auto_retry_start', 'auto_retry_end',
])

export interface RpcErrorInfo {
  present: boolean
  statusInText: number | null
  retryAfterField: boolean
  statusField: boolean
}

export interface RunPiOptions {
  origin: string
  route: string
  switchTo?: string | undefined
  localKey?: string | undefined
  onRequest?: boolean | Promise<unknown> | undefined
  terminate?: boolean | undefined
  signal?: AbortSignal | undefined
}

export interface RunPiResult {
  events: string[]
  unknownEvents: number
  autoRetryEvents: number
  exit?: { code: number | null; signalled: boolean }
  stopReason?: string
  hasAnswer?: boolean
  expectedAnswer?: boolean
  rpcError?: RpcErrorInfo
  aborted?: boolean
  model?: string
  autoRetryDisabled?: boolean
  durationMs?: number
  outcome?: 'normal' | 'failed' | 'interrupted' | 'unconfirmed'
  reason?: string
}

export async function runPi(pi: PiInstall | null | undefined, {
  origin, route, switchTo, localKey = probeKey, onRequest, terminate = false, signal,
}: RunPiOptions): Promise<RunPiResult> {
  let child: ChildProcess | undefined
  let cleanup: (() => Promise<void>) | undefined
  let connection: JsonlRpcConnection<string> | undefined
  let closed: Promise<void> | undefined
  let resolveClosed!: () => void
  let watchdog: ReturnType<typeof setTimeout> | undefined
  const events: string[] = []
  const result: RunPiResult = { events, unknownEvents: 0, autoRetryEvents: 0 }
  let resolveSettled!: () => void
  const settled = new Promise<void>(resolve => { resolveSettled = resolve })
  const stop = () => { child?.kill() }

  function handleRecord(record: PiRpcRecord) {
    if (!knownEvents.has(record.type)) {
      result.unknownEvents += 1
      return
    }
    if (!['message_update', 'message_start', 'turn_start', 'turn_end'].includes(record.type)) events.push(record.type)
    if (record.type.startsWith('auto_retry_')) result.autoRetryEvents += 1
    if (record.type === 'message_end') {
      const message = asRecord(record.message)
      if (message?.role === 'assistant') {
        const rawStopReason = message.stopReason
        result.stopReason = typeof rawStopReason === 'string' &&
          ['stop', 'length', 'toolUse', 'error', 'aborted'].includes(rawStopReason) ? rawStopReason : 'unknown'
        const content = Array.isArray(message.content) ? message.content.map(asRecord) : null
        const text = content
          ? content.filter(part => part?.type === 'text' && typeof part.text === 'string')
            .map(part => part?.text as string).join('')
          : ''
        result.hasAnswer = content !== null &&
          content.some(part => part?.type === 'text' && typeof part.text === 'string' && !!part.text.trim())
        result.expectedAnswer = content !== null && text.trim() === 'MOFANG_OK'
        const error = typeof message.errorMessage === 'string' ? message.errorMessage : ''
        // Only project known signals. SDK text is never logged or treated as a structured HTTP response.
        const statusInText = error.match(/(?:^|\b)(401|403|429|500|502|503)(?=\s|\b)/)?.[1]
        result.rpcError = {
          present: !!error,
          statusInText: statusInText ? Number(statusInText) : null,
          retryAfterField: Object.hasOwn(message, 'retryAfter'),
          statusField: Object.hasOwn(message, 'status') || Object.hasOwn(message, 'statusCode'),
        }
      }
    }
    if (record.type === 'agent_settled') {
      result.aborted = record.aborted === true
      resolveSettled()
    }
  }

  try {
    const launched = await launchPi(pi, {
      origin, route, switchTo, localKey, signal, headers: undefined,
    })
    child = launched.child
    cleanup = launched.cleanup
    closed = new Promise<void>(resolve => { resolveClosed = resolve })
    child.once('close', (code, exitSignal) => {
      result.exit = { code, signalled: exitSignal !== null }
      resolveClosed()
    })
    const rpc = createJsonlRpc<PiRpcRecord, string>({
      child,
      parseLine: rpcRecord,
      readResponse(record) {
        if (record.type !== 'response') return null
        return {
          // rpcRecord 已校验 response 的 id / command / success 字段类型。
          id: record.id as string,
          correlation: record.command as string,
          ok: record.success === true,
          data: record.data,
        }
      },
      correlationFor: method => method,
      encodeRequest: (id, type, data) => JSON.stringify({ ...data, type, id: String(id) }) + '\n',
      onEvent: handleRecord,
      onResponse(record, ok) {
        const command = record.command as string
        if (ok && (command === 'prompt' || command === 'abort')) events.push(command + '.response')
      },
      failureFor: error => errorCode(error) ?? 'invalid_rpc_record',
      connectionLost: 'pi_exited',
      childError: 'pi_spawn_failed',
      stdinError: 'pi_stdin_failed',
      onFailure: () => {
        resolveSettled()
        stop()
      },
      maxLine: maxBytes,
      maxOutput: maxBytes,
    })
    connection = rpc
    signal?.addEventListener('abort', stop, { once: true })
    if (signal?.aborted) stop()
    watchdog = setTimeout(() => { rpc.fail('pi_setup_timeout') }, 15_000)
    const matches = (model: unknown, expected: string) => {
      const entry = asRecord(model)
      return entry?.provider === piProvider && entry.id === expected
    }
    let state = asRecord(await rpc.request('get_state'))
    if (!matches(state?.model, route)) throw probeError('rpc_model_mismatch')
    if (switchTo) {
      if (!matches(await rpc.request('set_model', { provider: piProvider, modelId: switchTo }), switchTo)) {
        throw probeError('rpc_model_mismatch')
      }
    }
    await rpc.request('set_auto_retry', { enabled: false })
    state = asRecord(await rpc.request('get_state'))
    if (state?.autoCompactionEnabled !== false || !matches(state.model, switchTo ?? route)) {
      throw probeError('rpc_state_mismatch')
    }
    result.model = switchTo ?? route
    result.autoRetryDisabled = true
    if (!onRequest) return result

    clearTimeout(watchdog)
    watchdog = setTimeout(() => { rpc.fail('pi_timeout') }, 115_000)
    const started = performance.now()
    const acknowledgement = asRecord(await rpc.request('prompt', { message: 'Reply with exactly MOFANG_OK.' }))
    if (acknowledgement?.disposition !== 'started') throw probeError('prompt_not_started')
    const interrupt = onRequest === true ? null : Promise.race([onRequest, settled]).then(async () => {
      if (result.aborted !== undefined || rpc.issue() !== undefined) return
      if (terminate) stop()
      else await rpc.request('abort')
    })
    await Promise.all([settled, interrupt])
    result.durationMs = Math.round(performance.now() - started)
    if (result.aborted === undefined) {
      result.outcome = 'unconfirmed'
      result.reason = rpc.issue() ?? 'missing_settled'
    } else if (result.aborted && result.stopReason === 'aborted') result.outcome = 'interrupted'
    else if (result.aborted) result.outcome = 'unconfirmed'
    else if (result.stopReason === 'stop' && result.hasAnswer && events.includes('agent_end')) result.outcome = 'normal'
    else result.outcome = 'failed'
    return result
  } finally {
    clearTimeout(watchdog)
    signal?.removeEventListener('abort', stop)
    if (child) {
      if (connection) await connection.close(1500).catch(() => {})
      else {
        stop()
        await closed
      }
    }
    await cleanup?.()
  }
}

export async function readBounded(
  readable: AsyncIterable<Buffer | Uint8Array | string>,
  limit = maxBytes,
): Promise<string> {
  const parts: Buffer[] = []
  let bytes = 0
  for await (const chunk of readable) {
    const buffer = Buffer.from(chunk)
    bytes += buffer.length
    if (bytes > limit) throw probeError('response_limit')
    parts.push(buffer)
  }
  return Buffer.concat(parts).toString('utf8')
}

export async function listen(server: Server): Promise<string> {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw probeError('listen_address_unavailable')
  return 'http://127.0.0.1:' + address.port
}

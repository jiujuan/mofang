// Engine process helpers shared by Pi and Codex adapters: probe errors, isolated environment,
// trusted-path discovery, JSONL framing and the child-process RPC transport.
import { Buffer } from 'node:buffer'
import type { ChildProcess } from 'node:child_process'
import { realpath, stat } from 'node:fs/promises'
import { delimiter, isAbsolute, relative } from 'node:path'
import process from 'node:process'
import { setTimeout as delay } from 'node:timers/promises'
import { TextDecoder } from 'node:util'
import { abortable, asRecord, type RpcIssue } from './contract.js'

export interface ProbeError extends Error {
  code: string
}

export function probeError(code: string): ProbeError {
  return Object.assign(new Error(code), { code })
}

/** Reads the string `code` property from an error-like value thrown across engine boundaries. */
export function errorCode(error: unknown): string | undefined {
  const code = asRecord(error)?.code
  return typeof code === 'string' ? code : undefined
}

export function contains(parent: string, path: string): boolean {
  const rel = relative(parent, path)
  return !isAbsolute(rel) && rel.split(process.platform === 'win32' ? '\\' : '/')[0] !== '..'
}

// 拒绝位于父目录内、类型不符或属主/权限不合规的候选路径，防止加载未信任的引擎安装。
export async function trustedPath(path: string, cwd: string, directory = false): Promise<string | null> {
  const canonical = await realpath(path)
  const info = await stat(canonical)
  if (contains(cwd, canonical) || (directory ? !info.isDirectory() : !info.isFile())) return null
  if (process.getuid && ((info.uid !== 0 && info.uid !== process.getuid()) || (info.mode & 0o022))) return null
  return canonical
}

export function absoluteSearchDirectories(): string[] {
  return (process.env.PATH ?? '').split(delimiter).filter(isAbsolute)
}

// 子进程环境只保留系统必需变量与指向私有执行根的家目录；不继承父进程凭证或宿主路径。
export function safeEnvironment(root: string, extra: Record<string, string> = {}): Record<string, string> {
  const system = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    /^(systemroot|windir|systemdrive)$/i.test(key)))
  // libuv fills certain missing Windows keys from the parent environment.
  const windows = process.platform === 'win32' ? {
    HOMEDRIVE: '', HOMEPATH: root, LOGONSERVER: '', USERDOMAIN: '', USERNAME: '',
  } : {}
  const inherited = Object.fromEntries(Object.entries(system)
    .filter((entry): entry is [string, string] => typeof entry[1] === 'string'))
  return {
    ...inherited, ...windows, ...(process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {}),
    PATH: root, HOME: root, USERPROFILE: root, APPDATA: root, LOCALAPPDATA: root,
    XDG_CONFIG_HOME: root, XDG_DATA_HOME: root, XDG_CACHE_HOME: root,
    PWD: root, TEMP: root, TMP: root, TMPDIR: root, NO_COLOR: '1',
    ...extra,
  }
}

export const defaultMaxLineBytes = 2 * 1024 * 1024
export const defaultMaxOutputBytes = 64 * 1024 * 1024

export interface JsonlDecoderOptions {
  maxLine?: number | undefined
  maxOutput?: number | undefined
}

export interface JsonlDecoder {
  push(chunk: Buffer): void
  finish(): void
}

/** Splits a UTF-8 byte stream into validated JSONL records with bounded line and total sizes. */
export function createJsonlDecoder<T>(
  emit: (record: T) => void,
  parseLine: (line: string) => T,
  { maxLine = defaultMaxLineBytes, maxOutput = defaultMaxOutputBytes }: JsonlDecoderOptions = {},
): JsonlDecoder {
  const utf8 = new TextDecoder('utf-8', { fatal: true })
  let bytes = 0
  let remaining: Buffer = Buffer.alloc(0)
  return {
    push(chunk: Buffer) {
      bytes += chunk.length
      if (bytes > maxOutput) throw probeError('rpc_output_limit')
      const buffer = remaining.length ? Buffer.concat([remaining, chunk]) : chunk
      let offset = 0
      for (let newline = buffer.indexOf(10); newline !== -1; newline = buffer.indexOf(10, offset)) {
        if (newline - offset > maxLine) throw probeError('rpc_line_limit')
        const line = utf8.decode(buffer.subarray(offset, newline))
        if (line.trim()) emit(parseLine(line))
        offset = newline + 1
      }
      remaining = buffer.subarray(offset)
      if (remaining.length > maxLine) throw probeError('rpc_line_limit')
    },
    finish() {
      if (remaining.length) throw probeError('rpc_incomplete_line')
    },
  }
}

export interface RpcResponseRecord {
  id: string
  /** Echoed correlation token, when the protocol includes one (Pi `command`). */
  correlation?: string | undefined
  ok: boolean
  data?: unknown
}

export interface JsonlRpcOptions<TRecord, TFailure extends string> {
  child: ChildProcess
  parseLine(line: string): TRecord
  readResponse(record: TRecord): RpcResponseRecord | null
  /** Protocol envelope for an outgoing request; returns one complete JSONL frame. */
  encodeRequest(id: number, method: string, params: Record<string, unknown>): string
  /** Correlation token for a pending request; protocols without echoed correlation omit it. */
  correlationFor?(method: string): string | undefined
  onEvent(record: TRecord): void
  /** Observes a correlated response before its request promise settles. */
  onResponse?(record: TRecord, ok: boolean): void
  /** Maps framing, decode, event-callback or correlation errors to a failure code. */
  failureFor?(error: unknown): TFailure
  connectionLost?: TFailure
  childError?: TFailure
  stdinError?: TFailure
  onFailure?(failure: TFailure): void
  maxLine?: number | undefined
  maxOutput?: number | undefined
}

export interface JsonlRpcConnection<TFailure extends string> {
  readonly failed: Promise<TFailure>
  issue(): TFailure | undefined
  exit(): { code: number | null; signal: NodeJS.Signals | null } | undefined
  stderrDiagnostic(): 'stderr_truncated' | 'stderr_output' | undefined
  request(method: string, params?: Record<string, unknown>, signal?: AbortSignal): Promise<unknown>
  /** Writes one complete JSONL frame; throws once the connection has failed. */
  send(line: string): void
  /** Forces the connection into a failed state, rejecting every pending request once. */
  fail(reason: TFailure): void
  close(graceMs: number): Promise<boolean>
}

/** Shared JSONL RPC transport: pipe framing, request correlation, teardown and stderr diagnostics. */
export function createJsonlRpc<TRecord, TFailure extends string = RpcIssue>(
  options: JsonlRpcOptions<TRecord, TFailure>,
): JsonlRpcConnection<TFailure> {
  const { child } = options
  const { stdin, stdout, stderr } = child
  if (!stdin || !stdout) throw new Error('rpc_pipes_required')
  // Keep a non-null alias so nested callbacks retain the narrowed stream type.
  const input = stdin
  const connectionLost = options.connectionLost ?? ('connection_lost' as TFailure)
  const childError = options.childError ?? connectionLost
  const stdinError = options.stdinError ?? connectionLost
  const failureFor = options.failureFor ?? (() => 'protocol_error' as TFailure)
  let sequence = 0
  let issue: TFailure | undefined
  let stderrBytes = 0
  let resolveFailure!: (failure: TFailure) => void
  const failed = new Promise<TFailure>(resolve => { resolveFailure = resolve })
  const pending = new Map<string, {
    correlation: string | undefined
    resolve(value: unknown): void
    reject(error: Error): void
  }>()
  const completed = new Map<string, string | undefined>()

  function fail(reason: TFailure) {
    if (issue) return
    issue = reason
    for (const request of pending.values()) request.reject(probeError(reason))
    pending.clear()
    resolveFailure(reason)
    options.onFailure?.(reason)
  }

  function handleRecord(record: TRecord) {
    const response = options.readResponse(record)
    if (!response) {
      options.onEvent(record)
      return
    }
    const request = pending.get(response.id)
    if (!request) {
      if (completed.has(response.id) && completed.get(response.id) === response.correlation) return
      throw probeError('rpc_correlation_mismatch')
    }
    if (request.correlation !== response.correlation) throw probeError('rpc_correlation_mismatch')
    pending.delete(response.id)
    completed.set(response.id, response.correlation)
    options.onResponse?.(record, response.ok)
    if (response.ok) request.resolve(response.data)
    else request.reject(probeError('rpc_command_rejected'))
  }

  const decoder = createJsonlDecoder<TRecord>(handleRecord, options.parseLine, {
    maxLine: options.maxLine, maxOutput: options.maxOutput,
  })
  stdout.on('data', (chunk: Buffer) => {
    if (issue) return
    try {
      decoder.push(chunk)
    } catch (error) {
      fail(failureFor(error))
    }
  })
  stdout.on('end', () => {
    try {
      decoder.finish()
    } catch (error) {
      fail(failureFor(error))
    }
  })
  stderr?.on('data', (chunk: Buffer) => { stderrBytes = Math.min(16_385, stderrBytes + chunk.length) })
  stderr?.on('error', () => fail(connectionLost))
  stdout.on('error', () => fail(connectionLost))
  stdin.on('error', () => fail(stdinError))

  child.on('error', () => fail(childError))
  let exit: { code: number | null; signal: NodeJS.Signals | null } | undefined
  const closed = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(resolve => {
    child.once('close', (code, signal) => {
      const observed = { code, signal }
      exit = observed
      fail(connectionLost)
      resolve(observed)
    })
  })

  function send(line: string) {
    if (issue) throw probeError(issue)
    input.write(line)
  }

  function request(method: string, params: Record<string, unknown> = {}, signal?: AbortSignal): Promise<unknown> {
    if (issue || signal?.aborted) return Promise.reject(probeError(issue ?? 'rpc_cancelled'))
    const id = ++sequence
    const key = String(id)
    const response = new Promise<unknown>((resolve, reject) => {
      pending.set(key, { correlation: options.correlationFor?.(method), resolve, reject })
      try {
        input.write(options.encodeRequest(id, method, params))
      } catch (error) {
        pending.delete(key)
        reject(error instanceof Error ? error : new Error('rpc_write_failed'))
      }
    })
    return signal ? abortable(response, signal) : response
  }

  async function close(graceMs: number): Promise<boolean> {
    if (exit) return true
    input.end()
    async function wait(ms: number): Promise<boolean> {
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
  }

  return {
    failed,
    issue: () => issue,
    exit: () => exit,
    stderrDiagnostic: () => stderrBytes > 16_384 ? 'stderr_truncated' : stderrBytes ? 'stderr_output' : undefined,
    request,
    send,
    fail,
    close,
  }
}

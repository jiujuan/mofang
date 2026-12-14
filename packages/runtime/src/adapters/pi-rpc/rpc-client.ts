import { Buffer } from 'node:buffer'
import type { ChildProcess } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import { TextDecoder } from 'node:util'
import { rpcRecord } from './pi-probe-rpc.mjs'

type PiRecord = { type: string } & Record<string, unknown>
type RpcIssue = 'connection_lost' | 'protocol_error'

export function createRpcDecoder(emit: (record: PiRecord) => void, maxLine = 2 * 1024 * 1024, maxOutput = 64 * 1024 * 1024) {
  const utf8 = new TextDecoder('utf-8', { fatal: true })
  let bytes = 0
  let remaining: Buffer<ArrayBufferLike> = Buffer.alloc(0)
  return {
    push(chunk: Buffer) {
      bytes += chunk.length
      if (bytes > maxOutput) throw new Error('rpc_output_limit')
      const buffer = remaining.length ? Buffer.concat([remaining, chunk]) : chunk
      let offset = 0
      for (let newline = buffer.indexOf(10); newline !== -1; newline = buffer.indexOf(10, offset)) {
        if (newline - offset > maxLine) throw new Error('rpc_line_limit')
        const line = utf8.decode(buffer.subarray(offset, newline))
        if (line.trim()) emit(rpcRecord(line) as PiRecord)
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

export function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason)
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
    if (signal.aborted) abort()
    else signal.addEventListener('abort', abort, { once: true })
  })
}

export function connectPiRpc(child: ChildProcess, onEvent: (event: PiRecord) => void) {
  const { stdin, stdout, stderr } = child
  if (!stdin || !stdout || !stderr) throw new Error('rpc_pipes_required')
  let sequence = 0
  let issue: RpcIssue | undefined
  let stderrBytes = 0
  let resolveFailure!: (issue: RpcIssue) => void
  const failed = new Promise<RpcIssue>(resolve => { resolveFailure = resolve })
  const pending = new Map<string, { type: string; resolve(value: unknown): void; reject(error: Error): void }>()
  const completed = new Map<string, string>()
  function fail(reason: RpcIssue) {
    if (issue) return
    issue = reason
    for (const request of pending.values()) request.reject(new Error(reason))
    pending.clear()
    resolveFailure(reason)
  }
  const decoder = createRpcDecoder(record => {
    if (record.type !== 'response') {
      onEvent(record)
      return
    }
    // rpcRecord validates both correlation fields for response records.
    const id = record.id as string
    const command = record.command as string
    const request = pending.get(id)
    if (!request && completed.get(id) === command) return
    if (!request || request.type !== command) throw new Error('rpc_correlation_mismatch')
    pending.delete(id)
    completed.set(id, command)
    if (record.success) request.resolve(record.data)
    else request.reject(new Error('rpc_command_rejected'))
  })
  stdout.on('data', (chunk: Buffer) => {
    if (issue) return
    try { decoder.push(chunk) } catch { fail('protocol_error') }
  })
  stdout.on('end', () => {
    try { decoder.finish() } catch { fail('protocol_error') }
  })
  stderr.on('data', (chunk: Buffer) => { stderrBytes = Math.min(16_385, stderrBytes + chunk.length) })
  stderr.on('error', () => fail('connection_lost'))
  stdout.on('error', () => fail('connection_lost'))
  stdin.on('error', () => fail('connection_lost'))
  child.on('error', () => fail('connection_lost'))
  let exit: { code: number | null; signal: NodeJS.Signals | null } | undefined
  const closed = new Promise<NonNullable<typeof exit>>(resolve => child.once('close', (code, signal) => {
    exit = { code, signal }
    fail('connection_lost')
    resolve(exit)
  }))
  return {
    failed,
    issue: () => issue,
    exit: () => exit,
    stderrDiagnostic: () => stderrBytes > 16_384 ? 'stderr_truncated' as const : stderrBytes ? 'stderr_output' as const : undefined,
    request(type: string, data: Record<string, unknown> = {}, signal?: AbortSignal) {
      if (issue || signal?.aborted) return Promise.reject(new Error(issue ?? 'rpc_cancelled'))
      const id = String(++sequence)
      const response = new Promise<unknown>((resolve, reject) => {
        pending.set(id, { type, resolve, reject })
        stdin.write(JSON.stringify({ ...data, type, id }) + '\n')
      })
      return signal ? abortable(response, signal) : response
    },
    async close(graceMs: number) {
      if (exit) return true
      stdin.end()
      async function wait(ms: number) {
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

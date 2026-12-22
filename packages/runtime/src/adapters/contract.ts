// Shared adapter contract: engine-neutral execution lifecycle, progress buffering and evidence
// helpers used by every runtime adapter. Adapters keep only protocol vocabulary, answer
// extraction and tool interception.
import { Buffer } from 'node:buffer'
import { clearTimeout, setTimeout } from 'node:timers'
import type { RuntimeEvidence, RuntimeKind, WorkerReport } from '@mofang/contracts/internal'
import type {
  ExecutionHooks, ExecutionPhase, ExecutionResult, ProgressChannel, ProgressEmission, RuntimeAdapter,
  RuntimeExecution, StartCommand,
} from './adapter.js'

type UnknownEvidence = Extract<RuntimeEvidence, { outcome: 'unknown' }>
type Diagnostics = NonNullable<WorkerReport['diagnostics']>

export type UnknownReason = UnknownEvidence['reason']
export type RpcIssue = 'connection_lost' | 'protocol_error'

// Answer and progress caps shared by both engines. They bound what the Worker buffers and
// reports so a chatty engine cannot grow Worker memory without limit.
export const maxAnswerBytes = 1024 * 1024
export const maxProgressDeltaBytes = 512
export const maxThinkingBytes = 64 * 1024
export const maxStreamedAnswerBytes = 1024 * 1024
export const progressFlushMs = 40
export const defaultSetupMs = 15_000
export const defaultStopMs = 5_000
export const defaultExitGraceMs = 1500

/** Splits text at the last code point boundary that fits in `maxBytes` UTF-8 bytes. */
export function takeUtf8(text: string, maxBytes: number): [string, string] {
  if (Buffer.byteLength(text) <= maxBytes) return [text, '']
  let bytes = 0
  let index = 0
  for (const character of text) {
    const size = Buffer.byteLength(character)
    if (bytes + size > maxBytes) break
    bytes += size
    index += character.length
  }
  return [text.slice(0, index), text.slice(index)]
}

export const asRecord = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined

export const unknownEvidence = (reason: UnknownReason): UnknownEvidence =>
  ({ outcome: 'unknown', evidence: 'unconfirmed', reason })
export const notStarted = (code: Extract<RuntimeEvidence, { evidence: 'not_started' }>['code']): RuntimeEvidence =>
  ({ outcome: 'failed', evidence: 'not_started', code })
export const settledFailure = (code: Extract<RuntimeEvidence, { evidence: 'settled_with_failure' }>['code']): RuntimeEvidence =>
  ({ outcome: 'failed', evidence: 'settled_with_failure', code })

export function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason)
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
    if (signal.aborted) abort()
    else signal.addEventListener('abort', abort, { once: true })
  })
}

export interface ProgressBuffer {
  /** Buffers a delta; flushes once the pending window is full or the flush timer elapses. */
  push(channel: ProgressChannel, delta: string, messageId?: string): void
  /** Emits a message start boundary after draining any pending delta from the previous message. */
  begin(channel: ProgressChannel, messageId: string): void
  /** Emits a message end boundary after draining pending deltas for the same message. */
  end(channel: ProgressChannel, messageId: string): void
  flush(): void
  /** Stops accepting deltas once the engine has settled. */
  close(): void
  /** Text already buffered on a channel, used to fill gaps when the engine sends final blocks. */
  streamed(channel: ProgressChannel): string
}

export function createProgressBuffer(
  onProgress: ((emission: ProgressEmission) => void) | undefined,
): ProgressBuffer {
  const pending: Record<ProgressChannel, { text: string; messageId?: string | undefined }> = {
    thinking: { text: '' }, answer: { text: '' },
  }
  const streamedText: Record<ProgressChannel, string> = { thinking: '', answer: '' }
  const streamedBytes: Record<ProgressChannel, number> = { thinking: 0, answer: 0 }
  const messageIds: Record<ProgressChannel, string | undefined> = { thinking: undefined, answer: undefined }
  let progressTimer: ReturnType<typeof setTimeout> | undefined
  let closed = false

  function emit(emission: ProgressEmission) {
    try {
      onProgress?.(emission)
    } catch {
      // Progress is a best-effort preview; delivery evidence never depends on it.
    }
  }

  function flush() {
    if (progressTimer !== undefined) {
      clearTimeout(progressTimer)
      progressTimer = undefined
    }
    for (const channel of ['thinking', 'answer'] as const) {
      while (pending[channel].text) {
        const [chunk, rest] = takeUtf8(pending[channel].text, maxProgressDeltaBytes)
        if (!chunk) break
        pending[channel].text = rest
        emit({ channel, phase: 'delta', delta: chunk, messageId: pending[channel].messageId })
      }
    }
  }

  return {
    push(channel, delta, messageId) {
      if (!onProgress || !delta || closed) return
      if (messageId && messageId !== messageIds[channel]) {
        flush()
        messageIds[channel] = messageId
      }
      const limit = channel === 'thinking' ? maxThinkingBytes : maxStreamedAnswerBytes
      const [piece] = takeUtf8(delta, limit - streamedBytes[channel])
      if (!piece) return
      streamedBytes[channel] += Buffer.byteLength(piece)
      streamedText[channel] += piece
      pending[channel].text += piece
      pending[channel].messageId = messageIds[channel]
      if (Buffer.byteLength(pending[channel].text) >= maxProgressDeltaBytes) flush()
      else progressTimer ??= setTimeout(flush, progressFlushMs)
    },
    begin(channel, messageId) {
      if (!onProgress || closed) return
      flush()
      messageIds[channel] = messageId
      emit({ channel, phase: 'start', delta: '', messageId })
    },
    end(channel, messageId) {
      if (!onProgress || closed) return
      flush()
      if (messageIds[channel] !== messageId) return
      emit({ channel, phase: 'end', delta: '', messageId })
      messageIds[channel] = undefined
    },
    flush,
    close() {
      closed = true
    },
    streamed(channel) {
      return streamedText[channel]
    },
  }
}

// Minimal view of an engine RPC client needed for teardown and diagnostics. Adapters keep their
// own concrete client type for protocol calls.
export interface ExecutionRpcConnection {
  issue(): RpcIssue | undefined
  exit(): { code: number | null; signal: string | null } | undefined
  close(graceMs: number): Promise<boolean>
  stderrDiagnostic(): 'stderr_truncated' | 'stderr_output' | undefined
}

export interface InterruptibleRpcConnection extends ExecutionRpcConnection {
  request(method: string, params?: Record<string, unknown>, signal?: AbortSignal): Promise<unknown>
}

export interface ExecutionLifecycleOptions<TRpc extends InterruptibleRpcConnection> {
  /** Runs the adapter's start/observe protocol and returns raw execution evidence. */
  run(): Promise<RuntimeEvidence>
  progress: ProgressBuffer
  /** True once the adapter has sent its prompt or turn request. */
  started(): boolean
  rpc(): TRpc | undefined
  cleanup(): (() => Promise<void>) | undefined
  /** Error code raised when launch cleanup fails, e.g. `pi_cleanup_failed`. */
  cleanupFailureCode: string
  stopMs: number
  exitGraceMs: number
}

export interface PendingInterrupt {
  id: string
  accepted: Promise<boolean>
}

export interface ExecutionLifecycle<TRpc extends InterruptibleRpcConnection> {
  readonly cancel: AbortController
  readonly settlement: Promise<void>
  readonly done: Promise<ExecutionResult>
  /** True once an interrupt command has been accepted for this execution. */
  readonly interrupted: boolean
  /** The accepted interrupt command, if any; used to attribute an aborted settlement. */
  currentInterrupt(): PendingInterrupt | undefined
  settle(): void
  interrupt(
    commandId: string,
    requestStop: (rpc: TRpc, signal: AbortSignal) => Promise<unknown>,
    canStop?: (rpc: TRpc) => boolean,
  ): Promise<boolean> | undefined
  close(): Promise<ExecutionResult>
}

export function createExecutionLifecycle<TRpc extends InterruptibleRpcConnection>(
  options: ExecutionLifecycleOptions<TRpc>,
): ExecutionLifecycle<TRpc> {
  const cancel = new AbortController()
  let interruptState: PendingInterrupt | undefined
  let finalizing = false
  let settle!: () => void
  const settlement = new Promise<void>(resolve => { settle = resolve })

  function interrupt(
    commandId: string,
    requestStop: (rpc: TRpc, signal: AbortSignal) => Promise<unknown>,
    canStop?: (rpc: TRpc) => boolean,
  ): Promise<boolean> | undefined {
    if (interruptState || finalizing) return undefined
    const connection = options.rpc()
    if (!options.started() || !connection) {
      interruptState = { id: commandId, accepted: Promise.resolve(true) }
      cancel.abort()
    } else if (canStop && !canStop(connection)) {
      // A stop request sent before its correlation id is known cannot be confirmed.
      interruptState = { id: commandId, accepted: Promise.resolve(false) }
      cancel.abort()
    } else {
      const stopBudget = AbortSignal.timeout(options.stopMs)
      const request = requestStop(connection, stopBudget)
      interruptState = { id: commandId, accepted: request.then(() => true, () => false) }
      void abortable(settlement, stopBudget).catch(() => cancel.abort())
    }
    return interruptState.accepted
  }

  const done = Promise.resolve().then(async (): Promise<ExecutionResult> => {
    let evidence: RuntimeEvidence
    const diagnostics: Diagnostics = []
    try {
      evidence = await options.run()
    } catch (error) {
      if (asRecord(error)?.code === options.cleanupFailureCode) diagnostics.push('cleanup_failed')
      const reason = cancel.signal.aborted || (error instanceof Error && error.name === 'TimeoutError')
        ? 'timeout' : options.rpc()?.issue() ?? 'protocol_error'
      evidence = options.started() ? unknownEvidence(reason) : notStarted('rpc_setup_failed')
    }
    options.progress.flush()
    finalizing = true
    if (!options.started() && interruptState) {
      evidence = { outcome: 'interrupted', evidence: 'stopped_before_prompt', interrupt_command_id: interruptState.id }
    }
    // Only an observed exit before our teardown can explain an unsolicited process failure.
    const exit = options.rpc()?.exit()
    if (evidence.outcome === 'unknown' && evidence.reason === 'connection_lost' && exit &&
        (exit.code !== null || exit.signal)) {
      evidence = { outcome: 'failed', evidence: 'owned_process_exited', exit_code: exit.code, signal: exit.signal }
    }
    let ownedExit = !options.rpc()
    try {
      const connection = options.rpc()
      if (connection) ownedExit = await connection.close(options.exitGraceMs)
      if (!ownedExit) throw new Error('runtime_exit_unconfirmed')
      await options.cleanup()?.()
    } catch {
      diagnostics.push('cleanup_failed')
    }
    const stderr = options.rpc()?.stderrDiagnostic()
    if (stderr) diagnostics.push(stderr)
    return { evidence, diagnostics, ownedExit }
  })

  return {
    cancel,
    settlement,
    done,
    get interrupted() {
      return interruptState !== undefined
    },
    currentInterrupt() {
      return interruptState
    },
    settle,
    interrupt,
    close() {
      if (!finalizing) cancel.abort()
      return done
    },
  }
}

/** Hooks the Worker forwards into every adapter's `open` call. */
type RuntimeHookDeps = Pick<ExecutionHooks, 'onProgress' | 'onNativeSession' | 'requestTool' | 'reportToolEvent' | 'reportToolDenial'>

/** Builds an adapter from an engine factory by layering the Worker's live hooks over static deps. */
export function openRuntimeAdapter<TDeps extends RuntimeHookDeps>(
  runtime: RuntimeKind,
  create: (command: StartCommand, onPhase: (state: ExecutionPhase) => void, deps: TDeps) => RuntimeExecution,
  deps: TDeps,
): RuntimeAdapter {
  return {
    runtime,
    open(command, hooks) {
      const merged: RuntimeHookDeps = { ...deps }
      if (hooks.onProgress) merged.onProgress = hooks.onProgress
      if (hooks.onNativeSession) merged.onNativeSession = hooks.onNativeSession
      if (hooks.requestTool) merged.requestTool = hooks.requestTool
      if (hooks.reportToolEvent) merged.reportToolEvent = hooks.reportToolEvent
      if (hooks.reportToolDenial) merged.reportToolDenial = hooks.reportToolDenial
      return create(command, hooks.onPhase, merged as TDeps)
    },
  }
}

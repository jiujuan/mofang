import { Buffer } from 'node:buffer'
import { clearTimeout, setTimeout } from 'node:timers'
import type { RuntimeEvidence, WorkerCommand, WorkerReport } from '@mofang/contracts/internal'
import type {
  RuntimeAdapter, ToolLifecycleEvent, ToolRequestInput, ToolRequestResult,
} from '../adapter.js'
import { symlinkPrefixes } from '../tool-facts.js'
import { piPromptForPlan } from '../context.js'
import { locatePiGateway } from './magpie-probe.js'
import { findPi, launchPi, piProvider, piVersionAllowed, routes } from './pi-probe-rpc.mjs'
import { abortable, connectPiRpc } from './rpc-client.js'

type StartCommand = Extract<WorkerCommand, { command: 'start' }>
type UnknownEvidence = Extract<RuntimeEvidence, { outcome: 'unknown' }>
type Diagnostics = NonNullable<WorkerReport['diagnostics']>
type Phase = 'starting' | 'running'
export type ProgressChannel = 'thinking' | 'answer'

export interface PiExecutionDependencies {
  find?: typeof findPi
  locateGateway?: typeof locatePiGateway
  launch?: typeof launchPi
  parent?: string
  onProgress?: (channel: ProgressChannel, delta: string) => void
  /**
   * Receives Pi's native `get_state.sessionId` (UUIDv7) once session setup is verified.
   * Pi 1.10.0 still creates and exposes this session id under `--no-session`; the session lives
   * only in process memory and is not persisted to a Pi session file, so it identifies the
   * execution's native conversation for provenance/binding without enabling resume.
   */
  onNativeSession?: (nativeSessionId: string) => void
  requestTool?: (input: ToolRequestInput) => Promise<ToolRequestResult>
  reportToolEvent?: (result: ToolRequestResult, event: ToolLifecycleEvent) => void
  setupMs?: number
  executionMs?: number
  stopMs?: number
  exitGraceMs?: number
}
const maxAnswerBytes = 1024 * 1024
const maxProgressDeltaBytes = 2048
const maxThinkingBytes = 64 * 1024
const maxStreamedAnswerBytes = 512 * 1024
const progressFlushMs = 120

function takeUtf8(text: string, maxBytes: number): [string, string] {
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

const unknown = (reason: UnknownEvidence['reason']): UnknownEvidence => ({ outcome: 'unknown', evidence: 'unconfirmed', reason })
const notStarted = (code: Extract<RuntimeEvidence, { evidence: 'not_started' }>['code']): RuntimeEvidence =>
  ({ outcome: 'failed', evidence: 'not_started', code })
const settledFailure = (code: Extract<RuntimeEvidence, { evidence: 'settled_with_failure' }>['code']): RuntimeEvidence =>
  ({ outcome: 'failed', evidence: 'settled_with_failure', code })
const object = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined

export function createPiExecution({ plan, execution_id }: StartCommand, onPhase: (state: Phase) => void, {
  find = findPi, locateGateway = locatePiGateway, launch = launchPi, parent, onProgress, onNativeSession,
  requestTool, reportToolEvent, setupMs = 15_000, executionMs, stopMs = 5_000, exitGraceMs = 1500,
}: PiExecutionDependencies = {}) {
  const cancel = new AbortController()
  let rpc: ReturnType<typeof connectPiRpc> | undefined
  let cleanup: (() => Promise<void>) | undefined
  let executionRoot: string | undefined
  let promptSent = false
  let nativeStarted = false
  let nativeEnded = false
  let disposition: 'started' | 'queued' | undefined
  let settled: boolean | undefined
  let assistant: { reason: unknown; text: string } | undefined
  let interrupt: { id: string; accepted: Promise<boolean> } | undefined
  let finalizing = false
  let reportedRunning = false
  let settle!: () => void
  const settlement = new Promise<void>(resolve => { settle = resolve })
  const pendingProgress: Record<ProgressChannel, string> = { thinking: '', answer: '' }
  const streamedProgress: Record<ProgressChannel, string> = { thinking: '', answer: '' }
  const streamedBytes: Record<ProgressChannel, number> = { thinking: 0, answer: 0 }
  let progressTimer: ReturnType<typeof setTimeout> | undefined

  function flushProgress() {
    if (progressTimer !== undefined) {
      clearTimeout(progressTimer)
      progressTimer = undefined
    }
    for (const channel of ['thinking', 'answer'] as const) {
      while (pendingProgress[channel]) {
        const [chunk, rest] = takeUtf8(pendingProgress[channel], maxProgressDeltaBytes)
        if (!chunk) break
        pendingProgress[channel] = rest
        try {
          onProgress?.(channel, chunk)
        } catch {
          // Progress is a best-effort preview; delivery evidence never depends on it.
        }
      }
    }
  }

  function pushProgress(channel: ProgressChannel, delta: string) {
    if (!onProgress || !delta || settled !== undefined) return
    const limit = channel === 'thinking' ? maxThinkingBytes : maxStreamedAnswerBytes
    const [piece] = takeUtf8(delta, limit - streamedBytes[channel])
    if (!piece) return
    streamedBytes[channel] += Buffer.byteLength(piece)
    streamedProgress[channel] += piece
    pendingProgress[channel] += piece
    if (Buffer.byteLength(pendingProgress[channel]) >= maxProgressDeltaBytes) flushProgress()
    else progressTimer ??= setTimeout(flushProgress, progressFlushMs)
  }

  function reportRunning() {
    if (!reportedRunning && !interrupt && (disposition === 'started' || (disposition === 'queued' && nativeStarted))) {
      reportedRunning = true
      onPhase('running')
    }
  }

  // Pi 1.10's native tool_execution_* lifecycle is the integration point: every call is
  // routed through the Host decision first and only allowed calls publish unified events.
  interface PiToolState {
    toolName: string
    startedAt: number
    result?: ToolRequestResult
    started: boolean
    completed?: { failed: boolean }
    finished: boolean
  }
  const piTools = new Map<string, PiToolState>()
  let piToolSequence = 0

  function reportTool(state: PiToolState, event: ToolLifecycleEvent) {
    if (!state.result) return
    try {
      reportToolEvent?.(state.result, event)
    } catch {
      // Lifecycle reporting must not disturb settlement evidence.
    }
  }

  function finishPiTool(state: PiToolState) {
    if (!state.result || !state.started || state.completed === undefined || state.finished) return
    state.finished = true
    const failed = state.completed.failed
    reportTool(state, {
      status: failed ? 'failed' : 'finished',
      detail: failed ? 'tool_execution_failed' : 'tool_execution_completed',
      duration_ms: Math.max(0, Date.now() - state.startedAt),
    })
  }

  function resolvePiTool(state: PiToolState, result: ToolRequestResult) {
    state.result = result
    if (result.decision !== 'allow') return
    if (!state.started) {
      state.started = true
      reportTool(state, { status: 'started' })
    }
    finishPiTool(state)
  }

  function beginPiTool(key: string, toolName: string, args: Record<string, unknown>) {
    const state: PiToolState = { toolName, startedAt: Date.now(), started: false, finished: false }
    piTools.set(key, state)
    const input: ToolRequestInput = {
      tool_name: toolName, args,
      symlinks: symlinkPrefixes(executionRoot, args.path),
    }
    const request = requestTool
      ? requestTool(input)
      : Promise.resolve({ request_id: '', decision: 'deny' as const, reason_code: 'default_deny' })
    void request.then(
      result => resolvePiTool(state, result),
      () => resolvePiTool(state, { request_id: '', decision: 'deny', reason_code: 'default_deny' }),
    )
  }

  function endPiTool(key: string, failed: boolean) {
    const state = piTools.get(key)
    if (!state) return
    state.completed = { failed }
    if (state.result && state.result.decision === 'allow' && !state.started) {
      state.started = true
      reportTool(state, { status: 'started' })
    }
    finishPiTool(state)
  }

  function observe(event: { type: string } & Record<string, unknown>) {
    if (!promptSent || settled !== undefined) return
    switch (event.type) {
      case 'agent_start':
        nativeStarted = true
        reportRunning()
        break
      case 'message_update': {
        const update = object(event.assistantMessageEvent)
        const delta = update?.delta
        if (typeof delta !== 'string') break
        if (update?.type === 'thinking_delta') pushProgress('thinking', delta)
        else if (update?.type === 'text_delta') pushProgress('answer', delta)
        break
      }
      case 'message_end': {
        const message = object(event.message)
        if (message?.role === 'assistant') {
          const parts = Array.isArray(message.content) ? message.content.map(object) : []
          const thinking = parts.map(part => part?.type === 'thinking' && typeof part.thinking === 'string' ? part.thinking : '').join('')
          const text = parts.map(part => part?.type === 'text' && typeof part.text === 'string' ? part.text : '').join('')
          // Fill any gap when the provider sent final blocks without incremental deltas.
          if (thinking.startsWith(streamedProgress.thinking)) pushProgress('thinking', thinking.slice(streamedProgress.thinking.length))
          if (text.startsWith(streamedProgress.answer)) pushProgress('answer', text.slice(streamedProgress.answer.length))
          assistant = { reason: message.stopReason, text }
        }
        break
      }
      case 'tool_execution_start': {
        const key = typeof event.toolCallId === 'string' && event.toolCallId.trim()
          ? event.toolCallId.slice(0, 128) : 'tool-' + ++piToolSequence
        const toolName = typeof event.toolName === 'string' && event.toolName.trim()
          ? event.toolName.trim().slice(0, 128) : 'unknown'
        beginPiTool(key, toolName, object(event.args) ?? {})
        break
      }
      case 'tool_execution_update':
        break
      case 'tool_execution_end': {
        const key = typeof event.toolCallId === 'string' && event.toolCallId.trim()
          ? event.toolCallId.slice(0, 128) : 'tool-' + piToolSequence
        endPiTool(key, event.isError === true)
        break
      }
      case 'agent_end':
        nativeEnded = true
        break
      case 'agent_settled':
        flushProgress()
        settled = event.aborted as boolean
        settle()
        break
      case 'auto_retry_start':
      case 'auto_retry_end':
        throw new Error('unexpected_pi_retry')
    }
  }

  async function run(): Promise<RuntimeEvidence> {
    if (!routes.includes(plan.route)) return notStarted('routing_unavailable')
    const setup = AbortSignal.any([cancel.signal, AbortSignal.timeout(setupMs)])
    const [pi, gateway] = await abortable(Promise.all([find(), locateGateway(plan.route, setup)]), setup)
    if (!pi || !piVersionAllowed(pi.version)) return notStarted('runtime_unavailable')
    if (!gateway) return notStarted('routing_unavailable')
    // launch owns its cleanup on a failed or cancelled setup.
    const launched = await launch(pi, {
      origin: gateway.origin, route: plan.route, signal: setup, stderr: 'pipe', parent,
      switchTo: undefined, localKey: 'mofang-local', maxTokens: 16_384,
      headers: { 'x-magpie-account': gateway.accountPin, 'x-magpie-session': 'mofang-' + execution_id },
    })
    cleanup = launched.cleanup
    executionRoot = launched.root
    rpc = connectPiRpc(launched.child, observe)
    await rpc.request('set_auto_retry', { enabled: false }, setup)
    const state = object(await rpc.request('get_state', {}, setup))
    const model = object(state?.model)
    if (model?.provider !== piProvider || model.id !== plan.route) return notStarted('model_mismatch')
    if (state?.autoCompactionEnabled !== false || state.isStreaming === true) return notStarted('rpc_setup_failed')
    // Pi creates a native session (UUIDv7) even with --no-session. We report it only after the
    // model/compaction/streaming checks pass so setup failures are not bound to an unusable
    // session. The id stays empty unless it fits the worker report contract (1..512 trimmed
    // chars); Pi's own session-id grammar also excludes whitespace and path characters.
    // Platform history keeps this as native session evidence (runtime='pi' in
    // runtime_session_bindings); platform task/session ids are never derived from it.
    const nativeSessionId = typeof state.sessionId === 'string' ? state.sessionId.trim() : ''
    if (!nativeSessionId || nativeSessionId.length > 512) return notStarted('rpc_setup_failed')
    setup.throwIfAborted()
    onNativeSession?.(nativeSessionId)
    // The released profile's budget travels in the start plan; a local override is only for tests.
    const budget = AbortSignal.timeout(executionMs ?? plan.execution_timeout_ms)
    const signal = AbortSignal.any([cancel.signal, budget])
    onPhase('starting')
    setup.throwIfAborted()
    const message = piPromptForPlan(plan)
    promptSent = true
    const ack = object(await rpc.request('prompt', { message }, signal))
    if (ack?.disposition === 'handled' && !nativeStarted && settled === undefined) return notStarted('prompt_handled')
    if (ack?.disposition !== 'started' && ack?.disposition !== 'queued') return unknown('protocol_error')
    disposition = ack.disposition
    reportRunning()
    await abortable(Promise.race([settlement, rpc.failed]), signal)
    const issue = rpc.issue()
    if (issue === 'protocol_error') return unknown(issue)
    if (settled === undefined) return unknown(issue ?? 'missing_settled')
    if (disposition === 'queued' && !nativeStarted) return unknown('missing_settled')
    if (settled) {
      if (nativeEnded && assistant?.reason === 'aborted' && interrupt && await interrupt.accepted) {
        return { outcome: 'interrupted', evidence: 'settled_aborted', interrupt_command_id: interrupt.id }
      }
      return unknown('missing_settled')
    }
    if (!nativeEnded) return unknown('missing_settled')
    if (assistant?.reason === 'error') return settledFailure('request_failed')
    if (assistant?.reason === 'length') return settledFailure('stream_incomplete')
    if (assistant?.reason !== 'stop' || !assistant.text.trim() || Buffer.byteLength(assistant.text) > maxAnswerBytes) {
      return settledFailure('invalid_answer')
    }
    return { outcome: 'normal', evidence: 'settled_with_final_answer', actual_route: null, candidate_text: assistant.text }
  }

  const done = Promise.resolve().then(async () => {
    let evidence: RuntimeEvidence
    const diagnostics: Diagnostics = []
    try {
      evidence = await run()
    } catch (error) {
      if (object(error)?.code === 'pi_cleanup_failed') diagnostics.push('cleanup_failed')
      const reason = cancel.signal.aborted || (error instanceof Error && error.name === 'TimeoutError')
        ? 'timeout' : rpc?.issue() ?? 'protocol_error'
      evidence = promptSent ? unknown(reason) : notStarted('rpc_setup_failed')
    }
    flushProgress()
    finalizing = true
    if (!promptSent && interrupt) {
      evidence = { outcome: 'interrupted', evidence: 'stopped_before_prompt', interrupt_command_id: interrupt.id }
    }
    // Only an observed exit before our teardown can explain an unsolicited process failure.
    const exit = rpc?.exit()
    if (evidence.outcome === 'unknown' && evidence.reason === 'connection_lost' && exit && (exit.code !== null || exit.signal)) {
      evidence = { outcome: 'failed', evidence: 'owned_process_exited', exit_code: exit.code, signal: exit.signal }
    }
    let ownedExit = !rpc
    try {
      if (rpc) ownedExit = await rpc.close(exitGraceMs)
      if (!ownedExit) throw new Error('pi_exit_unconfirmed')
      await cleanup?.()
    } catch {
      diagnostics.push('cleanup_failed')
    }
    const stderr = rpc?.stderrDiagnostic()
    if (stderr) diagnostics.push(stderr)
    return { evidence, diagnostics, ownedExit }
  })

  return {
    done,
    interrupt(commandId: string) {
      if (interrupt || finalizing) return
      if (!promptSent || !rpc) {
        interrupt = { id: commandId, accepted: Promise.resolve(true) }
        cancel.abort()
      } else {
        const stopBudget = AbortSignal.timeout(stopMs)
        const request = rpc.request('abort', {}, stopBudget)
        interrupt = { id: commandId, accepted: request.then(() => true, () => false) }
        void abortable(settlement, stopBudget).catch(() => cancel.abort())
      }
      return interrupt.accepted
    },
    close() {
      if (!finalizing) cancel.abort()
      return done
    },
  }
}

export function createPiAdapter(deps: Omit<PiExecutionDependencies, 'onProgress'> = {}): RuntimeAdapter {
  return {
    runtime: 'pi',
    open(command, hooks) {
      return createPiExecution(command, hooks.onPhase, {
        ...deps,
        ...(hooks.onProgress ? { onProgress: hooks.onProgress } : {}),
        // Forward the Pi session id so Worker reports and bindings behave like Codex threads.
        ...(hooks.onNativeSession ? { onNativeSession: hooks.onNativeSession } : {}),
        ...(hooks.requestTool ? { requestTool: hooks.requestTool } : {}),
        ...(hooks.reportToolEvent ? { reportToolEvent: hooks.reportToolEvent } : {}),
      })
    },
  }
}

// Pi RPC execution adapter: prompt/abort protocol, event mapping, answer extraction and tool interception.
import { Buffer } from 'node:buffer'
import type { RuntimeEvidence, WorkerCommand } from '@mofang/contracts/internal'
import type {
  ExecutionPhase, ProgressChannel, RuntimeAdapter, RuntimeExecution, ToolLifecycleEvent, ToolRequestInput,
  ToolRequestResult,
} from '../adapter.js'
import {
  abortable, asRecord, createExecutionLifecycle, createProgressBuffer, defaultExitGraceMs, defaultSetupMs,
  defaultStopMs, maxAnswerBytes, notStarted, openRuntimeAdapter, settledFailure, unknownEvidence,
} from '../contract.js'
import { symlinkPrefixes } from '../tool-facts.js'
import { piPromptForPlan } from '../context.js'
import { checkWorkspacePlan } from '../../workspace/staging.js'
import { locatePiGateway } from './magpie-probe.js'
import { findPi, launchPi, piProvider, piVersionAllowed, routes } from './pi-probe-rpc.js'
import { connectPiRpc } from './rpc-client.js'

type StartCommand = Extract<WorkerCommand, { command: 'start' }>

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

export function createPiExecution({ plan, execution_id }: StartCommand, onPhase: (state: ExecutionPhase) => void, {
  find = findPi, locateGateway = locatePiGateway, launch = launchPi, parent, onProgress, onNativeSession,
  requestTool, reportToolEvent, setupMs = defaultSetupMs, executionMs, stopMs = defaultStopMs, exitGraceMs = defaultExitGraceMs,
}: PiExecutionDependencies = {}): RuntimeExecution {
  let rpc: ReturnType<typeof connectPiRpc> | undefined
  let cleanup: (() => Promise<void>) | undefined
  let executionRoot: string | undefined
  let promptSent = false
  let nativeStarted = false
  let nativeEnded = false
  let disposition: 'started' | 'queued' | undefined
  let settled: boolean | undefined
  let assistant: { reason: unknown; text: string } | undefined
  let reportedRunning = false
  const progress = createProgressBuffer(onProgress)

  const lifecycle = createExecutionLifecycle({
    run,
    progress,
    started: () => promptSent,
    rpc: () => rpc,
    cleanup: () => cleanup,
    cleanupFailureCode: 'pi_cleanup_failed',
    stopMs,
    exitGraceMs,
  })
  const { cancel, settlement } = lifecycle

  function reportRunning() {
    if (!reportedRunning && !lifecycle.interrupted && (disposition === 'started' || (disposition === 'queued' && nativeStarted))) {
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
        const update = asRecord(event.assistantMessageEvent)
        const delta = update?.delta
        if (typeof delta !== 'string') break
        if (update?.type === 'thinking_delta') progress.push('thinking', delta)
        else if (update?.type === 'text_delta') progress.push('answer', delta)
        break
      }
      case 'message_end': {
        const message = asRecord(event.message)
        if (message?.role === 'assistant') {
          const parts = Array.isArray(message.content) ? message.content.map(asRecord) : []
          const thinking = parts.map(part => part?.type === 'thinking' && typeof part.thinking === 'string' ? part.thinking : '').join('')
          const text = parts.map(part => part?.type === 'text' && typeof part.text === 'string' ? part.text : '').join('')
          // Fill any gap when the provider sent final blocks without incremental deltas.
          const streamedThinking = progress.streamed('thinking')
          if (thinking.startsWith(streamedThinking)) progress.push('thinking', thinking.slice(streamedThinking.length))
          const streamedAnswer = progress.streamed('answer')
          if (text.startsWith(streamedAnswer)) progress.push('answer', text.slice(streamedAnswer.length))
          assistant = { reason: message.stopReason, text }
        }
        break
      }
      case 'tool_execution_start': {
        const key = typeof event.toolCallId === 'string' && event.toolCallId.trim()
          ? event.toolCallId.slice(0, 128) : 'tool-' + ++piToolSequence
        const toolName = typeof event.toolName === 'string' && event.toolName.trim()
          ? event.toolName.trim().slice(0, 128) : 'unknown'
        beginPiTool(key, toolName, asRecord(event.args) ?? {})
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
        progress.flush()
        progress.close()
        settled = event.aborted as boolean
        lifecycle.settle()
        break
      case 'auto_retry_start':
      case 'auto_retry_end':
        throw new Error('unexpected_pi_retry')
    }
  }

  async function run(): Promise<RuntimeEvidence> {
    if (!routes.includes(plan.route)) return notStarted('routing_unavailable')
    const checkedWorkspace = plan.workspace ? await checkWorkspacePlan('pi', plan.workspace) : undefined
    if (checkedWorkspace && !checkedWorkspace.ok) return notStarted(checkedWorkspace.code)
    const workspace = checkedWorkspace?.ok ? checkedWorkspace.plan : undefined
    const setup = AbortSignal.any([cancel.signal, AbortSignal.timeout(setupMs)])
    const [pi, gateway] = await abortable(Promise.all([find(), locateGateway(plan.route, setup)]), setup)
    if (!pi || !piVersionAllowed(pi.version)) return notStarted('runtime_unavailable')
    if (!gateway) return notStarted('routing_unavailable')
    // launch owns its cleanup on a failed or cancelled setup.
    const launched = await launch(pi, {
      origin: gateway.origin, route: plan.route, signal: setup, stderr: 'pipe',
      parent: workspace ? workspace.execution_root : parent,
      ...(workspace ? { cwd: workspace.work_root } : {}),
      switchTo: undefined, localKey: 'mofang-local', maxTokens: 16_384,
      headers: { 'x-magpie-account': gateway.accountPin, 'x-magpie-session': 'mofang-' + execution_id },
    })
    cleanup = launched.cleanup
    executionRoot = launched.root
    rpc = connectPiRpc(launched.child, observe)
    await rpc.request('set_auto_retry', { enabled: false }, setup)
    const state = asRecord(await rpc.request('get_state', {}, setup))
    const model = asRecord(state?.model)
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
    const ack = asRecord(await rpc.request('prompt', { message }, signal))
    if (ack?.disposition === 'handled' && !nativeStarted && settled === undefined) return notStarted('prompt_handled')
    if (ack?.disposition !== 'started' && ack?.disposition !== 'queued') return unknownEvidence('protocol_error')
    disposition = ack.disposition
    reportRunning()
    await abortable(Promise.race([settlement, rpc.failed]), signal)
    const issue = rpc.issue()
    if (issue === 'protocol_error') return unknownEvidence(issue)
    if (settled === undefined) return unknownEvidence(issue ?? 'missing_settled')
    if (disposition === 'queued' && !nativeStarted) return unknownEvidence('missing_settled')
    if (settled) {
      const pendingInterrupt = lifecycle.currentInterrupt()
      if (nativeEnded && assistant?.reason === 'aborted' && pendingInterrupt && await pendingInterrupt.accepted) {
        return { outcome: 'interrupted', evidence: 'settled_aborted', interrupt_command_id: pendingInterrupt.id }
      }
      return unknownEvidence('missing_settled')
    }
    if (!nativeEnded) return unknownEvidence('missing_settled')
    if (assistant?.reason === 'error') return settledFailure('request_failed')
    if (assistant?.reason === 'length') return settledFailure('stream_incomplete')
    if (assistant?.reason !== 'stop' || !assistant.text.trim() || Buffer.byteLength(assistant.text) > maxAnswerBytes) {
      return settledFailure('invalid_answer')
    }
    return { outcome: 'normal', evidence: 'settled_with_final_answer', actual_route: null, candidate_text: assistant.text }
  }

  return {
    done: lifecycle.done,
    interrupt(commandId: string) {
      return lifecycle.interrupt(
        commandId,
        (connection, stopBudget) => connection.request('abort', {}, stopBudget),
      )
    },
    close() {
      return lifecycle.close()
    },
  }
}

export function createPiAdapter(deps: Omit<PiExecutionDependencies, 'onProgress'> = {}): RuntimeAdapter {
  return openRuntimeAdapter('pi', createPiExecution, deps)
}

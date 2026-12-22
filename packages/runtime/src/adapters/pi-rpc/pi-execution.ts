// Pi RPC execution adapter: prompt/abort protocol, event mapping, answer extraction and tool lifecycle reporting.
import { defaultMaxOutputTokens, type RuntimeEvidence, type WorkerCommand } from '@mofang/contracts/internal'
import type {
  ExecutionPhase, ProgressChannel, ProgressEmission, RuntimeAdapter, RuntimeExecution, ToolDenialInput,
  ToolLifecycleEvent, ToolRequestInput, ToolRequestResult,
} from '../adapter.js'
import {
  abortable, asRecord, createExecutionLifecycle, createProgressBuffer, defaultExitGraceMs, defaultSetupMs,
  defaultStopMs, notStarted, openRuntimeAdapter, unknownEvidence,
} from '../contract.js'
import { piPromptForPlan } from '../context.js'
import { checkWorkspacePlan } from '../../workspace/staging.js'
import { locatePiGateway } from './magpie-probe.js'
import { createContinuation } from './pi-continuation.js'
import { settlePiAnswer } from './pi-settlement.js'
import { findPi, launchPi, piProvider, piVersionAllowed, routes, type PiRpcRecord } from './pi-probe-rpc.js'
import { piToolGuardReady } from './pi-tool-guard-source.js'
import { createPiToolBridge, type PiToolBridge } from './pi-tool-bridge.js'
import { connectPiRpc } from './rpc-client.js'

type StartCommand = Extract<WorkerCommand, { command: 'start' }>

export interface PiExecutionDependencies {
  find?: typeof findPi
  locateGateway?: typeof locatePiGateway
  launch?: typeof launchPi
  parent?: string
  onProgress?: (emission: ProgressEmission) => void
  /**
   * Receives Pi's native `get_state.sessionId` (UUIDv7) once session setup is verified.
   * Pi 1.10.0 still creates and exposes this session id under `--no-session`; the session lives
   * only in process memory and is not persisted to a Pi session file, so it identifies the
   * execution's native conversation for provenance/binding without enabling resume.
   */
  onNativeSession?: (nativeSessionId: string) => void
  requestTool?: (input: ToolRequestInput) => Promise<ToolRequestResult>
  reportToolEvent?: (result: ToolRequestResult, event: ToolLifecycleEvent) => void
  reportToolDenial?: (denial: ToolDenialInput) => void
  setupMs?: number
  executionMs?: number
  stopMs?: number
  exitGraceMs?: number
}

export function createPiExecution({ plan, execution_id }: StartCommand, onPhase: (state: ExecutionPhase) => void, {
  find = findPi, locateGateway = locatePiGateway, launch = launchPi, parent, onProgress, onNativeSession,
  requestTool, reportToolEvent, reportToolDenial, setupMs = defaultSetupMs, executionMs, stopMs = defaultStopMs, exitGraceMs = defaultExitGraceMs,
}: PiExecutionDependencies = {}): RuntimeExecution {
  let rpc: ReturnType<typeof connectPiRpc> | undefined
  let cleanup: (() => Promise<void>) | undefined
  let workspaceRoot: string | undefined
  let promptSent = false
  let nativeStarted = false
  let nativeEnded = false
  let disposition: 'started' | 'queued' | undefined
  let settled: boolean | undefined
  let assistant: { reason: unknown; text: string } | undefined
  let reportedRunning = false
  let guardReady = false
  let resolveGuardReady!: () => void
  const guardReadyPromise = new Promise<void>(resolve => { resolveGuardReady = resolve })
  let bridge: PiToolBridge | undefined
  let messageSequence = 0
  let activeMessageId: string | undefined
  const activeChannels = new Set<ProgressChannel>()
  const progress = createProgressBuffer(onProgress)

  function endActiveMessage() {
    if (!activeMessageId) return
    for (const channel of activeChannels) progress.end(channel, activeMessageId)
    activeChannels.clear()
    activeMessageId = undefined
  }

  function ensureMessage(): string {
    if (!activeMessageId) activeMessageId = `${execution_id}-m${++messageSequence}`
    return activeMessageId
  }
  const continuation = createContinuation({ budgetMs: executionMs ?? plan.execution_timeout_ms })
  let pendingContinuationPrompt: string | undefined
  let roundResolve: ((outcome: 'continue' | 'done') => void) | undefined
  const nextRound = () => new Promise<'continue' | 'done'>(resolve => { roundResolve = resolve })
  let round = nextRound()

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

  // The Host decision is obtained by the injected guard *before* Pi executes a tool.
  // tool_execution_* events only report the lifecycle of already-authorized calls.
  interface PiToolState {
    toolName: string
    startedAt: number
    decision?: ToolRequestResult | undefined
    piStarted: boolean
    reportedStarted: boolean
    completed?: { failed: boolean } | undefined
    finished: boolean
  }
  const piTools = new Map<string, PiToolState>()
  let piToolSequence = 0

  function reportTool(state: PiToolState, event: ToolLifecycleEvent) {
    if (!state.decision) return
    try {
      reportToolEvent?.(state.decision, event)
    } catch {
      // Lifecycle reporting must not disturb settlement evidence.
    }
  }

  function finishPiTool(state: PiToolState) {
    if (!state.decision || !state.reportedStarted || state.completed === undefined || state.finished) return
    state.finished = true
    const failed = state.completed.failed
    reportTool(state, {
      status: failed ? 'failed' : 'finished',
      detail: failed ? 'tool_execution_failed' : 'tool_execution_completed',
      duration_ms: Math.max(0, Date.now() - state.startedAt),
    })
  }

  // Pi emits tool_execution_start before the guard's confirm request, so `started` is
  // published only once both the Pi lifecycle and an allow decision have arrived.
  function resolvePiTool(state: PiToolState) {
    if (!state.piStarted || state.reportedStarted || state.decision?.decision !== 'allow') return
    state.reportedStarted = true
    reportTool(state, { status: 'started' })
    finishPiTool(state)
  }

  function beginPiTool(key: string, toolName: string) {
    const state: PiToolState = {
      toolName, startedAt: Date.now(), decision: bridge?.decisionFor(key),
      piStarted: true, reportedStarted: false, finished: false,
    }
    piTools.set(key, state)
    resolvePiTool(state)
  }

  function endPiTool(key: string, failed: boolean) {
    const state = piTools.get(key)
    if (!state) return
    state.completed = { failed }
    resolvePiTool(state)
    finishPiTool(state)
  }

  function handleExtensionUiRequest(event: PiRpcRecord) {
    if (event.type === 'extension_ui_request' && event.method === 'notify' &&
        event.message === piToolGuardReady) {
      guardReady = true
      resolveGuardReady()
      return
    }
    bridge?.handleExtensionUiRequest(event)
  }

  function observe(event: { type: string } & Record<string, unknown>) {
    if (!promptSent || settled !== undefined) return
    switch (event.type) {
      case 'agent_start':
        nativeStarted = true
        reportRunning()
        break
      case 'message_start':
        endActiveMessage()
        ensureMessage()
        break
      case 'message_update': {
        const update = asRecord(event.assistantMessageEvent)
        const delta = update?.delta
        if (typeof delta !== 'string') break
        const channel = update?.type === 'thinking_delta' ? 'thinking'
          : update?.type === 'text_delta' ? 'answer' : undefined
        if (!channel) break
        const messageId = ensureMessage()
        if (!activeChannels.has(channel)) {
          progress.begin(channel, messageId)
          activeChannels.add(channel)
        }
        progress.push(channel, delta, messageId)
        break
      }
      case 'message_end': {
        const message = asRecord(event.message)
        if (message?.role === 'assistant') {
          const messageId = ensureMessage()
          const parts = Array.isArray(message.content) ? message.content.map(asRecord) : []
          const thinking = parts.map(part => part?.type === 'thinking' && typeof part.thinking === 'string' ? part.thinking : '').join('')
          const text = parts.map(part => part?.type === 'text' && typeof part.text === 'string' ? part.text : '').join('')
          // Fill any gap when the provider sent final blocks without incremental deltas.
          const streamedThinking = progress.streamed('thinking')
          if (thinking.startsWith(streamedThinking)) {
            const gap = thinking.slice(streamedThinking.length)
            if (gap) progress.push('thinking', gap, messageId)
          }
          const streamedAnswer = progress.streamed('answer')
          if (text.startsWith(streamedAnswer)) {
            const gap = text.slice(streamedAnswer.length)
            if (gap) progress.push('answer', gap, messageId)
          }
          assistant = { reason: message.stopReason, text }
        }
        endActiveMessage()
        break
      }
      case 'tool_execution_start': {
        const key = typeof event.toolCallId === 'string' && event.toolCallId.trim()
          ? event.toolCallId.slice(0, 128) : 'tool-' + ++piToolSequence
        const toolName = typeof event.toolName === 'string' && event.toolName.trim()
          ? event.toolName.trim().slice(0, 128) : 'unknown'
        beginPiTool(key, toolName)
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
      case 'agent_settled': {
        bridge?.cancelPending()
        endActiveMessage()
        progress.flush()
        const aborted = event.aborted === true
        const decision = continuation.observe({ reason: assistant?.reason, text: assistant?.text ?? '' })
        if (!aborted && decision.action === 'continue') {
          // Keep the progress buffer open so the continuation streams into the same answer channel.
          nativeEnded = false
          assistant = undefined
          pendingContinuationPrompt = decision.prompt
          roundResolve?.('continue')
        } else {
          progress.close()
          settled = aborted
          lifecycle.settle()
          roundResolve?.('done')
        }
        break
      }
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
      switchTo: undefined, localKey: 'mofang-local', maxTokens: plan.max_output_tokens ?? defaultMaxOutputTokens,
      headers: { 'x-magpie-account': gateway.accountPin, 'x-magpie-session': 'mofang-' + execution_id },
    })
    cleanup = launched.cleanup
    // Relative tool paths resolve against the task copy when a workspace plan is present;
    // without one Pi runs inside its private execution root.
    workspaceRoot = workspace ? workspace.work_root : launched.root
    bridge = createPiToolBridge({
      requestTool,
      workspaceRoot,
      sendResponse: (id, response) => rpc?.sendExtensionUiResponse(id, response),
      onDenied: reportToolDenial,
      onDecision: (toolCallId, result) => {
        const state = piTools.get(toolCallId)
        if (state) {
          state.decision = result
          resolvePiTool(state)
          finishPiTool(state)
        }
      },
    })
    rpc = connectPiRpc(launched.child, observe, handleExtensionUiRequest)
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
    // Fail closed if the injected guard did not announce itself before any prompt can run.
    if (!guardReady) {
      try {
        await abortable(guardReadyPromise, setup)
      } catch {
        return notStarted('rpc_setup_failed')
      }
    }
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
    while (true) {
      const outcome = await abortable(Promise.race([round, rpc.failed]), signal)
      if (outcome !== 'continue') break
      const prompt = pendingContinuationPrompt
      pendingContinuationPrompt = undefined
      round = nextRound()
      if (!prompt) return unknownEvidence('protocol_error')
      const next = asRecord(await rpc.request('prompt', { message: prompt }, signal))
      if (next?.disposition !== 'started' && next?.disposition !== 'queued') return unknownEvidence('protocol_error')
    }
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
    return settlePiAnswer({ reason: assistant?.reason, text: continuation.text })
  }

  return {
    done: lifecycle.done,
    interrupt(commandId: string) {
      bridge?.cancelPending()
      return lifecycle.interrupt(
        commandId,
        (connection, stopBudget) => connection.request('abort', {}, stopBudget),
      )
    },
    close() {
      bridge?.cancelPending()
      return lifecycle.close()
    },
  }
}

export function createPiAdapter(deps: Omit<PiExecutionDependencies, 'onProgress'> = {}): RuntimeAdapter {
  return openRuntimeAdapter('pi', createPiExecution, deps)
}

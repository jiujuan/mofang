// Codex App Server execution: initialize, thread/turn input translation, event mapping, stop and cleanup.
import { Buffer } from 'node:buffer'
import { clearTimeout, setTimeout } from 'node:timers'
import type { RuntimeEvidence, WorkerCommand, WorkerReport } from '@mofang/contracts/internal'
import type {
  RuntimeAdapter, RuntimeExecution, ToolLifecycleEvent, ToolRequestInput, ToolRequestResult,
} from '../adapter.js'
import { symlinkPrefixes } from '../tool-facts.js'
import { codexInputForPlan } from '../context.js'
import {
  abortable, adapterVersion, codexVersionAllowed, connectCodex, findCodex, launchCodex, supportedProtocolVersion,
} from './codex-app-server.mjs'

type StartCommand = Extract<WorkerCommand, { command: 'start' }>
type UnknownEvidence = Extract<RuntimeEvidence, { outcome: 'unknown' }>
type Diagnostics = NonNullable<WorkerReport['diagnostics']>
type Phase = 'starting' | 'running'
export type CodexProgressChannel = 'thinking' | 'answer'

export interface CodexExecutionDependencies {
  find?: typeof findCodex
  launch?: typeof launchCodex
  parent?: string
  onProgress?: (channel: CodexProgressChannel, delta: string) => void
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
const toolItemTypes = new Set([
  'commandExecution', 'fileChange', 'mcpToolCall', 'dynamicToolCall', 'webSearch', 'toolCall', 'localShellCall',
])
const approvalToolMethods = new Map<string, 'shell.exec' | 'fs.write'>([
  ['item/commandExecution/requestApproval', 'shell.exec'],
  ['execCommandApproval', 'shell.exec'],
  ['item/fileChange/requestApproval', 'fs.write'],
  ['applyPatchApproval', 'fs.write'],
])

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

const unknown = (reason: UnknownEvidence['reason']): UnknownEvidence => ({
  outcome: 'unknown', evidence: 'unconfirmed', reason,
})
const notStarted = (code: Extract<RuntimeEvidence, { evidence: 'not_started' }>['code']): RuntimeEvidence =>
  ({ outcome: 'failed', evidence: 'not_started', code })
const settledFailure = (code: Extract<RuntimeEvidence, { evidence: 'settled_with_failure' }>['code']): RuntimeEvidence =>
  ({ outcome: 'failed', evidence: 'settled_with_failure', code })
const object = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
const textOf = (field: unknown): string | undefined => typeof field === 'string' ? field : undefined

function threadIdFrom(value: unknown): string | undefined {
  const record = object(value)
  const thread = object(record?.thread)
  const id = textOf(thread?.id) ?? textOf(record?.threadId) ?? textOf(record?.id)
  return id && id.trim() && id.length <= 512 ? id : undefined
}

function turnIdFrom(value: unknown): string | undefined {
  const record = object(value)
  const turn = object(record?.turn)
  const id = textOf(turn?.id) ?? textOf(record?.turnId) ?? textOf(record?.id)
  return id && id.trim() && id.length <= 512 ? id : undefined
}

function itemText(item: Record<string, unknown> | undefined): string | undefined {
  if (!item) return undefined
  if (typeof item.text === 'string') return item.text
  if (Array.isArray(item.content)) {
    const text = item.content
      .map(part => {
        const entry = object(part)
        return entry?.type === 'text' && typeof entry.text === 'string' ? entry.text : ''
      }).join('')
    return text || undefined
  }
  return undefined
}

export function createCodexExecution({ plan }: StartCommand, onPhase: (state: Phase) => void, {
  find = findCodex, launch = launchCodex, parent, onProgress, onNativeSession, requestTool, reportToolEvent,
  setupMs = 15_000, executionMs, stopMs = 5_000, exitGraceMs = 1500,
}: CodexExecutionDependencies = {}): RuntimeExecution {
  const cancel = new AbortController()
  let rpc: ReturnType<typeof connectCodex> | undefined
  let cleanup: (() => Promise<void>) | undefined
  let executionRoot: string | undefined
  let turnRequested = false
  let threadId: string | undefined
  let turnId: string | undefined
  let turnStarted = false
  let turnStatus: 'completed' | 'interrupted' | 'failed' | undefined
  let unsupportedRequest = false
  let finalText: string | undefined
  let interrupt: { id: string; accepted: Promise<boolean> } | undefined
  let finalizing = false
  let reportedRunning = false
  let settle!: () => void
  const settlement = new Promise<void>(resolve => { settle = resolve })
  const pendingProgress: Record<CodexProgressChannel, string> = { thinking: '', answer: '' }
  const streamedProgress: Record<CodexProgressChannel, string> = { thinking: '', answer: '' }
  const streamedBytes: Record<CodexProgressChannel, number> = { thinking: 0, answer: 0 }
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

  function pushProgress(channel: CodexProgressChannel, delta: string) {
    if (!onProgress || !delta || turnStatus !== undefined) return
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
    if (!reportedRunning && !interrupt && turnStarted) {
      reportedRunning = true
      onPhase('running')
    }
  }

  function bindThread(next: string | undefined) {
    if (!next || next === threadId) return
    threadId = next
    try {
      onNativeSession?.(next)
    } catch {
      // A binding notification observer must not disturb evidence collection.
    }
  }

  interface ToolItemState {
    result?: ToolRequestResult
    started: boolean
    startedAt: number
    completed?: { failed: boolean }
    finished: boolean
  }
  const toolItems = new Map<string, ToolItemState>()

  function toolItem(itemId: string): ToolItemState {
    let state = toolItems.get(itemId)
    if (!state) {
      state = { started: false, startedAt: Date.now(), finished: false }
      toolItems.set(itemId, state)
    }
    return state
  }

  function finishToolItem(state: ToolItemState) {
    if (!state.result || !state.started || state.completed === undefined || state.finished) return
    state.finished = true
    const failed = state.completed.failed
    try {
      reportToolEvent?.(state.result, {
        status: failed ? 'failed' : 'finished',
        detail: failed ? 'tool_item_failed' : 'tool_item_completed',
        duration_ms: Math.max(0, Date.now() - state.startedAt),
      })
    } catch {
      // Lifecycle reporting must not disturb settlement evidence.
    }
  }

  function startToolItem(itemId: string) {
    const state = toolItem(itemId)
    state.startedAt = Date.now()
    if (state.result && !state.started) {
      state.started = true
      try {
        reportToolEvent?.(state.result, { status: 'started' })
      } catch {
        // Lifecycle reporting must not disturb settlement evidence.
      }
    }
    finishToolItem(state)
  }

  function completeToolItem(itemId: string, failed: boolean) {
    const state = toolItem(itemId)
    state.completed = { failed }
    if (state.result && !state.started) {
      state.started = true
      try {
        reportToolEvent?.(state.result, { status: 'started' })
      } catch {
        // Lifecycle reporting must not disturb settlement evidence.
      }
    }
    finishToolItem(state)
  }

  function mappedRequest(method: string, params: Record<string, unknown> | undefined): ToolRequestInput | undefined {
    const toolName = approvalToolMethods.get(method)
    if (!toolName) return undefined
    if (toolName === 'shell.exec') {
      const command = textOf(params?.command) ?? ''
      const rawArgs = params?.args
      return { tool_name: toolName, args: { command, args: Array.isArray(rawArgs) ? rawArgs : [] } }
    }
    const path = textOf(params?.path) ?? ''
    const content = textOf(params?.content) ?? ''
    return {
      tool_name: toolName, args: { path, content },
      symlinks: symlinkPrefixes(executionRoot, path),
    }
  }

  async function handleServerRequest(id: string | number, input: ToolRequestInput, itemId: string | undefined) {
    let result: ToolRequestResult
    try {
      result = requestTool
        ? await requestTool(input)
        : { request_id: '', decision: 'deny', reason_code: 'default_deny' }
    } catch {
      result = { request_id: '', decision: 'deny', reason_code: 'default_deny' }
    }
    const allowed = result.decision === 'allow'
    try {
      rpc?.respond(id, { decision: allowed ? 'accept' : 'decline' })
    } catch {
      // The connection may already be closing.
    }
    if (!allowed || !itemId) return
    const state = toolItem(itemId)
    state.result = result
    state.startedAt = Date.now()
    if (!state.started) {
      state.started = true
      try {
        reportToolEvent?.(result, { status: 'started' })
      } catch {
        // Lifecycle reporting must not disturb settlement evidence.
      }
    }
    finishToolItem(state)
  }

  function observe(event: { type: string } & Record<string, unknown>) {
    if (event.type === 'request') {
      const id = event.id
      if (!(typeof id === 'string' || typeof id === 'number')) return
      const method = textOf(event.method)
      const params = object(event.params)
      const mapped = method ? mappedRequest(method, params) : undefined
      if (!mapped) {
        unsupportedRequest = true
        try {
          rpc?.respondError(id, -32601, 'unsupported_server_request')
        } catch {
          // The connection may already be closing.
        }
        return
      }
      void handleServerRequest(id, mapped, textOf(params?.itemId))
      return
    }
    if (event.type !== 'notification' || typeof event.method !== 'string') return
    const params = object(event.params)
    if (event.method === 'thread/started') {
      bindThread(threadIdFrom(params))
      return
    }
    if (turnStatus !== undefined) return
    switch (event.method) {
      case 'turn/started':
        turnStarted = true
        turnId ??= turnIdFrom(params)
        reportRunning()
        break
      case 'item/agentMessage/delta': {
        const delta = textOf(params?.delta)
        if (delta) pushProgress('answer', delta)
        break
      }
      case 'item/reasoning/summaryTextDelta':
      case 'item/reasoning/textDelta': {
        const delta = textOf(params?.delta)
        if (delta) pushProgress('thinking', delta)
        break
      }
      case 'item/started':
      case 'item/completed': {
        const item = object(params?.item)
        const type = textOf(item?.type)
        if (type && toolItemTypes.has(type)) {
          const itemId = textOf(item?.id)
          if (itemId) {
            if (event.method === 'item/started') startToolItem(itemId)
            else {
              const failed = textOf(item?.status) === 'failed' || item?.error !== undefined
              completeToolItem(itemId, failed)
            }
          }
          break
        }
        if (event.method === 'item/completed' && type === 'agentMessage') {
          const text = itemText(item)
          if (text !== undefined) {
            finalText = text
            // Fill any gap when the provider sent the final message without incremental deltas.
            if (text.startsWith(streamedProgress.answer)) {
              pushProgress('answer', text.slice(streamedProgress.answer.length))
            }
          }
        }
        break
      }
      case 'turn/completed': {
        const turn = object(params?.turn)
        const raw = textOf(turn?.status) ?? textOf(params?.status)
        if (raw === 'completed' || raw === 'interrupted' || raw === 'failed') {
          turnStatus = raw
        } else {
          turnStatus = 'failed'
        }
        turnId ??= turnIdFrom(params)
        flushProgress()
        settle()
        break
      }
      case 'turn/diff/updated':
      case 'turn/plan/updated':
      case 'thread/status/changed':
      case 'thread/tokenUsage/updated':
      case 'item/commandExecution/outputDelta':
      case 'serverRequest/resolved':
      case 'warning':
      case 'configWarning':
        break
    }
  }

  async function run(): Promise<RuntimeEvidence> {
    if (!/^[A-Za-z0-9._-]+\/[^/\r\n]+$/.test(plan.route)) return notStarted('routing_unavailable')
    const setup = AbortSignal.any([cancel.signal, AbortSignal.timeout(setupMs)])
    const codex = await abortable(Promise.resolve().then(find), setup)
    if (!codex || !codexVersionAllowed(codex.version)) return notStarted('runtime_unavailable')
    const launched = await launch(codex, {
      signal: setup, stderr: 'pipe', ...(parent !== undefined ? { parent } : {}),
    })
    cleanup = launched.cleanup
    executionRoot = launched.root
    rpc = connectCodex(launched.child, observe)
    const initialize = object(await rpc.request('initialize', {
      clientInfo: { name: 'mofang-worker', title: 'Mofang Worker', version: adapterVersion },
    }, setup))
    if (initialize?.protocolVersion !== undefined &&
        String(initialize.protocolVersion) !== supportedProtocolVersion) return notStarted('rpc_setup_failed')
    rpc.notify('initialized', {})
    const thread = await rpc.request('thread/start', {
      cwd: launched.root, model: plan.route, approvalPolicy: 'never', sandbox: 'read-only',
    }, setup)
    if (!threadId) bindThread(threadIdFrom(thread))
    if (!threadId) return notStarted('rpc_setup_failed')
    setup.throwIfAborted()
    // The released profile's budget travels in the start plan; a local override is only for tests.
    const budget = AbortSignal.timeout(executionMs ?? plan.execution_timeout_ms)
    const signal = AbortSignal.any([cancel.signal, budget])
    onPhase('starting')
    setup.throwIfAborted()
    turnRequested = true
    const turn = await rpc.request('turn/start', {
      threadId, input: codexInputForPlan(plan),
    }, signal)
    turnId ??= turnIdFrom(turn)
    if (!turnId) return unknown('protocol_error')
    reportRunning()
    await abortable(Promise.race([settlement, rpc.failed]), signal)
    if (turnStatus === undefined) {
      const issue = rpc.issue()
      if (issue === 'protocol_error') return unknown(issue)
      return unknown(issue ?? 'missing_settled')
    }
    if (turnStatus === 'interrupted') {
      if (interrupt && await interrupt.accepted) {
        return { outcome: 'interrupted', evidence: 'settled_aborted', interrupt_command_id: interrupt.id }
      }
      return unknown('missing_settled')
    }
    if (turnStatus === 'failed') return settledFailure('request_failed')
    // Unsupported server requests still fail closed; controlled tool requests settle with the final answer.
    if (unsupportedRequest) return settledFailure('invalid_answer')
    if (!turnStarted) return unknown('missing_settled')
    if (finalText === undefined || !finalText.trim() || Buffer.byteLength(finalText) > maxAnswerBytes) {
      return settledFailure('invalid_answer')
    }
    return { outcome: 'normal', evidence: 'settled_with_final_answer', actual_route: null, candidate_text: finalText }
  }

  const done = Promise.resolve().then(async () => {
    let evidence: RuntimeEvidence
    const diagnostics: Diagnostics = []
    try {
      evidence = await run()
    } catch (error) {
      if (object(error)?.code === 'codex_cleanup_failed') diagnostics.push('cleanup_failed')
      const reason = cancel.signal.aborted || (error instanceof Error && error.name === 'TimeoutError')
        ? 'timeout' : rpc?.issue() ?? 'protocol_error'
      evidence = turnRequested ? unknown(reason) : notStarted('rpc_setup_failed')
    }
    flushProgress()
    finalizing = true
    if (!turnRequested && interrupt) {
      evidence = { outcome: 'interrupted', evidence: 'stopped_before_prompt', interrupt_command_id: interrupt.id }
    }
    // Only an observed exit before our teardown can explain an unsolicited process failure.
    const exit = rpc?.exit()
    if (evidence.outcome === 'unknown' && evidence.reason === 'connection_lost' && exit &&
        (exit.code !== null || exit.signal)) {
      evidence = { outcome: 'failed', evidence: 'owned_process_exited', exit_code: exit.code, signal: exit.signal }
    }
    let ownedExit = !rpc
    try {
      if (rpc) ownedExit = await rpc.close(exitGraceMs)
      if (!ownedExit) throw new Error('codex_exit_unconfirmed')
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
      if (!turnRequested || !rpc) {
        interrupt = { id: commandId, accepted: Promise.resolve(true) }
        cancel.abort()
      } else if (!threadId || !turnId) {
        // The turn request was sent but its correlation is not known yet; teardown cannot confirm a stop.
        interrupt = { id: commandId, accepted: Promise.resolve(false) }
        cancel.abort()
      } else {
        const stopBudget = AbortSignal.timeout(stopMs)
        const request = rpc.request('turn/interrupt', { threadId, turnId }, stopBudget)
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

export function createCodexAdapter(deps: Omit<CodexExecutionDependencies, 'onProgress' | 'onNativeSession'> = {}): RuntimeAdapter {
  return {
    runtime: 'codex',
    open(command, hooks) {
      return createCodexExecution(command, hooks.onPhase, {
        ...deps,
        ...(hooks.onProgress ? { onProgress: hooks.onProgress } : {}),
        ...(hooks.onNativeSession ? { onNativeSession: hooks.onNativeSession } : {}),
        ...(hooks.requestTool ? { requestTool: hooks.requestTool } : {}),
        ...(hooks.reportToolEvent ? { reportToolEvent: hooks.reportToolEvent } : {}),
      })
    },
  }
}

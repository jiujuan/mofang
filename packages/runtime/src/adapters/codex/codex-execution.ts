// Codex App Server execution adapter: initialize handshake, thread/turn input, event mapping,
// answer extraction and tool interception.
import { Buffer } from 'node:buffer'
import type { RuntimeEvidence, WorkerCommand } from '@mofang/contracts/internal'
import type {
  ExecutionPhase, ProgressEmission, RuntimeAdapter, RuntimeExecution, ToolLifecycleEvent,
  ToolRequestInput, ToolRequestResult,
} from '../adapter.js'
import {
  abortable, asRecord, createExecutionLifecycle, createProgressBuffer, defaultExitGraceMs, defaultSetupMs,
  defaultStopMs, maxAnswerBytes, notStarted, openRuntimeAdapter, settledFailure, unknownEvidence,
} from '../contract.js'
import { symlinkPrefixes } from '../tool-facts.js'
import { codexInputForPlan } from '../context.js'
import { checkWorkspacePlan } from '../../workspace/staging.js'
import {
  adapterVersion, codexVersionAllowed, connectCodex, findCodex, launchCodex, supportedProtocolVersion,
  type CodexRpcRecord,
} from './codex-app-server.js'

type StartCommand = Extract<WorkerCommand, { command: 'start' }>

export interface CodexExecutionDependencies {
  find?: typeof findCodex
  launch?: typeof launchCodex
  parent?: string
  onProgress?: (emission: ProgressEmission) => void
  onNativeSession?: (nativeSessionId: string) => void
  requestTool?: (input: ToolRequestInput) => Promise<ToolRequestResult>
  reportToolEvent?: (result: ToolRequestResult, event: ToolLifecycleEvent) => void
  setupMs?: number
  executionMs?: number
  stopMs?: number
  exitGraceMs?: number
}

const toolItemTypes = new Set([
  'commandExecution', 'fileChange', 'mcpToolCall', 'dynamicToolCall', 'webSearch', 'toolCall', 'localShellCall',
])
const approvalToolMethods = new Map<string, 'shell.exec' | 'fs.write'>([
  ['item/commandExecution/requestApproval', 'shell.exec'],
  ['execCommandApproval', 'shell.exec'],
  ['item/fileChange/requestApproval', 'fs.write'],
  ['applyPatchApproval', 'fs.write'],
])

const textOf = (field: unknown): string | undefined => typeof field === 'string' ? field : undefined
// Matches stableIdSchema used by worker.progress.message_id without widening the internal export surface.
const stableIdOf = (value: string | undefined): string | undefined =>
  value && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(value) ? value : undefined

function threadIdFrom(value: unknown): string | undefined {
  const record = asRecord(value)
  const thread = asRecord(record?.thread)
  const id = textOf(thread?.id) ?? textOf(record?.threadId) ?? textOf(record?.id)
  return id && id.trim() && id.length <= 512 ? id : undefined
}

function turnIdFrom(value: unknown): string | undefined {
  const record = asRecord(value)
  const turn = asRecord(record?.turn)
  const id = textOf(turn?.id) ?? textOf(record?.turnId) ?? textOf(record?.id)
  return id && id.trim() && id.length <= 512 ? id : undefined
}

function itemText(item: Record<string, unknown> | undefined): string | undefined {
  if (!item) return undefined
  if (typeof item.text === 'string') return item.text
  if (Array.isArray(item.content)) {
    const text = item.content
      .map(part => {
        const entry = asRecord(part)
        return entry?.type === 'text' && typeof entry.text === 'string' ? entry.text : ''
      }).join('')
    return text || undefined
  }
  return undefined
}

export function createCodexExecution({ plan }: StartCommand, onPhase: (state: ExecutionPhase) => void, {
  find = findCodex, launch = launchCodex, parent, onProgress, onNativeSession, requestTool, reportToolEvent,
  setupMs = defaultSetupMs, executionMs, stopMs = defaultStopMs, exitGraceMs = defaultExitGraceMs,
}: CodexExecutionDependencies = {}): RuntimeExecution {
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
  let reportedRunning = false
  let answerMessageId: string | undefined
  let answerBoundaryStarted = false
  const progress = createProgressBuffer(onProgress)

  const lifecycle = createExecutionLifecycle({
    run,
    progress,
    started: () => turnRequested,
    rpc: () => rpc,
    cleanup: () => cleanup,
    cleanupFailureCode: 'codex_cleanup_failed',
    stopMs,
    exitGraceMs,
  })
  const { cancel, settlement } = lifecycle

  function reportRunning() {
    if (!reportedRunning && !lifecycle.interrupted && turnStarted) {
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

  function observe(event: CodexRpcRecord) {
    if (event.type === 'response') return
    if (event.type === 'request') {
      const id = event.id
      if (!(typeof id === 'string' || typeof id === 'number')) return
      const method = textOf(event.method)
      const params = asRecord(event.params)
      if (!method || !params && event.params !== undefined) return
      const mapped = mappedRequest(method, params)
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
    const params = asRecord(event.params)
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
        if (!delta) break
        const itemId = stableIdOf(textOf(params?.itemId)) ?? answerMessageId
        if (itemId && !answerBoundaryStarted) {
          progress.begin('answer', itemId)
          answerBoundaryStarted = true
          answerMessageId = itemId
        }
        progress.push('answer', delta, itemId)
        break
      }
      case 'item/reasoning/summaryTextDelta':
      case 'item/reasoning/textDelta': {
        const delta = textOf(params?.delta)
        if (delta) progress.push('thinking', delta)
        break
      }
      case 'item/started':
      case 'item/completed': {
        const item = asRecord(params?.item)
        const type = textOf(item?.type)
        if (type === 'agentMessage' && event.method === 'item/started') {
          answerMessageId = stableIdOf(textOf(item?.id))
          answerBoundaryStarted = false
        }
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
            const streamedAnswer = progress.streamed('answer')
            if (text.startsWith(streamedAnswer)) {
              progress.push('answer', text.slice(streamedAnswer.length), answerMessageId)
            }
          }
          if (answerBoundaryStarted && answerMessageId) {
            progress.end('answer', answerMessageId)
            answerBoundaryStarted = false
            answerMessageId = undefined
          }
        }
        break
      }
      case 'turn/completed': {
        const turn = asRecord(params?.turn)
        const raw = textOf(turn?.status) ?? textOf(params?.status)
        if (raw === 'completed' || raw === 'interrupted' || raw === 'failed') {
          turnStatus = raw
        } else {
          turnStatus = 'failed'
        }
        turnId ??= turnIdFrom(params)
        progress.flush()
        progress.close()
        lifecycle.settle()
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
    const checkedWorkspace = plan.workspace ? await checkWorkspacePlan('codex', plan.workspace) : undefined
    if (checkedWorkspace && !checkedWorkspace.ok) return notStarted(checkedWorkspace.code)
    const workspace = checkedWorkspace?.ok ? checkedWorkspace.plan : undefined
    const setup = AbortSignal.any([cancel.signal, AbortSignal.timeout(setupMs)])
    const codex = await abortable(Promise.resolve().then(find), setup)
    if (!codex || !codexVersionAllowed(codex.version)) return notStarted('runtime_unavailable')
    const launchParent = workspace ? workspace.execution_root : parent
    const launched = await launch(codex, {
      signal: setup, stderr: 'pipe', ...(launchParent !== undefined ? { parent: launchParent } : {}),
    })
    cleanup = launched.cleanup
    executionRoot = launched.root
    rpc = connectCodex(launched.child, observe)
    const initialize = asRecord(await rpc.request('initialize', {
      clientInfo: { name: 'mofang-worker', title: 'Mofang Worker', version: adapterVersion },
    }, setup))
    if (initialize?.protocolVersion !== undefined &&
        String(initialize.protocolVersion) !== supportedProtocolVersion) return notStarted('rpc_setup_failed')
    rpc.notify('initialized', {})
    const thread = await rpc.request('thread/start', {
      cwd: workspace ? workspace.work_root : launched.root, model: plan.route, approvalPolicy: 'never', sandbox: 'read-only',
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
    if (!turnId) return unknownEvidence('protocol_error')
    reportRunning()
    await abortable(Promise.race([settlement, rpc.failed]), signal)
    if (turnStatus === undefined) {
      const issue = rpc.issue()
      if (issue === 'protocol_error') return unknownEvidence(issue)
      return unknownEvidence(issue ?? 'missing_settled')
    }
    if (turnStatus === 'interrupted') {
      const pendingInterrupt = lifecycle.currentInterrupt()
      if (pendingInterrupt && await pendingInterrupt.accepted) {
        return { outcome: 'interrupted', evidence: 'settled_aborted', interrupt_command_id: pendingInterrupt.id }
      }
      return unknownEvidence('missing_settled')
    }
    if (turnStatus === 'failed') return settledFailure('request_failed')
    // Unsupported server requests still fail closed; controlled tool requests settle with the final answer.
    if (unsupportedRequest) return settledFailure('invalid_answer')
    if (!turnStarted) return unknownEvidence('missing_settled')
    if (finalText === undefined || !finalText.trim() || Buffer.byteLength(finalText) > maxAnswerBytes) {
      return settledFailure('invalid_answer')
    }
    return { outcome: 'normal', evidence: 'settled_with_final_answer', actual_route: null, candidate_text: finalText }
  }

  return {
    done: lifecycle.done,
    interrupt(commandId: string) {
      return lifecycle.interrupt(
        commandId,
        (connection, stopBudget) => connection.request('turn/interrupt', {
          threadId: threadId as string, turnId: turnId as string,
        }, stopBudget),
        () => threadId !== undefined && turnId !== undefined,
      )
    },
    close() {
      return lifecycle.close()
    },
  }
}

export function createCodexAdapter(deps: Omit<CodexExecutionDependencies, 'onProgress' | 'onNativeSession'> = {}): RuntimeAdapter {
  return openRuntimeAdapter('codex', createCodexExecution, deps)
}

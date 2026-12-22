// Runtime Worker: owns per-execution adapters and state so Pi and Codex share one worker contract.
import { Buffer } from 'node:buffer'
import { createHash, randomUUID } from 'node:crypto'
import { clearTimeout, setTimeout } from 'node:timers'
import {
  approvalFallbackGraceMs, parseWorkerCommand, workerProgressSchema, workerReportSchema, workerResponseSchema,
  workerToolDenialSchema, workerToolEventSchema, workerToolRequestSchema, workerToolResultSchema,
  type PiCatalogProbe, type RuntimeEvidence, type RuntimeKind, type WorkerCommand, type WorkerMessage,
  type WorkerProgress, type WorkerReport, type WorkerResponse, type WorkerRunState,
} from '@mofang/contracts/internal'
import type { ToolPolicyReasonCode } from '@mofang/contracts/public'
import type {
  ExecutionHooks, ExecutionResult, RuntimeAdapter, RuntimeExecution, ToolLifecycleEvent, ToolRequestInput,
  ToolRequestResult,
} from '../adapters/adapter.js'
import { checkWorkspacePlan, type WorkspaceFailure } from '../workspace/staging.js'

type Start = Extract<WorkerCommand, { command: 'start' }>
type Interrupt = Extract<WorkerCommand, { command: 'interrupt' }>
type ExecutionCommand = Extract<WorkerCommand, { execution_id: string }>
type FailureCode = Extract<WorkerResponse, { ok: false }>['code']
type Diagnostics = NonNullable<WorkerReport['diagnostics']>

/** Bounded retention keeps long-lived Workers from accumulating finished runs or receipt digests. */
export interface RuntimeWorkerRetention {
  runs?: number
  receipts?: number
}

export interface RuntimeWorkerOptions {
  /** Runtime/storage capability probe reported to the Host. */
  probe: () => Promise<PiCatalogProbe>
  /** Engine adapter registry, composed by the Worker entry from bundled factories. */
  adapters: Record<RuntimeKind, RuntimeAdapter>
  clock?: () => number
  onProgress?: (progress: WorkerProgress) => void
  /** Explicit override for tests; production uses the Host deadline from the start plan plus grace. */
  toolDecisionTimeoutMs?: number
  retention?: RuntimeWorkerRetention
}

const defaultRetainedRuns = 64
const defaultRetainedReceipts = 1024

interface Run {
  control: RuntimeExecution | undefined
  runtime: RuntimeKind
  revision: number
  start: Pick<Start, 'command_id' | 'execution_id'>
  interrupt?: Interrupt
  state: WorkerRunState
  observedAt: string | null
  diagnostics: Diagnostics
  sequence: number
  done: boolean
  // Adapter-observed native identity (Codex thread id or Pi get_state.sessionId) attached to
  // subsequent reports so the platform can persist the binding; scoped to this execution only.
  nativeSessionId?: string
}

function executionRef(command: ExecutionCommand) {
  return { execution_id: command.execution_id, revision: command.revision }
}

function unconfirmed(reason: Extract<RuntimeEvidence, { outcome: 'unknown' }>['reason'], at: string | null): WorkerRunState {
  return { state: 'unknown', last_trusted_at: at, evidence: { outcome: 'unknown', evidence: 'unconfirmed', reason } }
}

interface PendingToolRequest {
  generation: string
  executionId: string
  requestId: string
  timer: ReturnType<typeof setTimeout> | undefined
  settle(decision: 'allow' | 'deny', reasonCode: ToolPolicyReasonCode): void
  deny(reasonCode: ToolPolicyReasonCode): void
}

function toolRequestKey(executionId: string, requestId: string): string {
  return executionId + ':' + requestId
}

// Bounded, value-free summary for the wire request; the Host recomputes its own redacted summary.
function summarizeToolRequest(toolName: string, args: Record<string, unknown>): string {
  const parts = [toolName.slice(0, 128)]
  const keys = Object.keys(args).sort()
  if (keys.length) parts.push('fields=' + keys.slice(0, 16).join(','))
  if (typeof args.content === 'string') parts.push('content_bytes=' + Buffer.byteLength(args.content))
  return parts.join(' ').slice(0, 1024)
}

export function createRuntimeWorker(generation: string, send: (message: WorkerMessage) => void, {
  probe, adapters, clock = Date.now, onProgress, toolDecisionTimeoutMs, retention,
}: RuntimeWorkerOptions) {
  const maxRuns = Math.max(1, retention?.runs ?? defaultRetainedRuns)
  const maxReceipts = Math.max(1, retention?.receipts ?? defaultRetainedReceipts)
  const runs = new Map<string, Run>()
  const pendingTools = new Map<string, PendingToolRequest>()
  let stopping: Promise<boolean> | undefined
  let unconfirmedExit = false
  const receipts = new Map<string, { digest: string; response: Promise<WorkerResponse> }>()

  // Drop the oldest finished runs once the bounded window overflows; active runs stay until they settle.
  function evictRuns() {
    for (const [executionId, run] of runs) {
      if (runs.size <= maxRuns) return
      if (run.done) runs.delete(executionId)
    }
  }

  function publish(run: Run, command: { command_id: string; execution_id: string; revision: number },
    state: WorkerRunState) {
    const occurredAt = new Date(clock()).toISOString()
    run.state = state
    if (state.state !== 'unknown') run.observedAt = occurredAt
    send(workerReportSchema.parse({
      kind: 'worker.report', version: 1, generation, command_id: command.command_id,
      execution_id: command.execution_id, revision: command.revision,
      source_key: run.start.command_id + '-' + ++run.sequence, occurred_at: occurredAt, run: state,
      ...(run.diagnostics.length ? { diagnostics: run.diagnostics } : {}),
      // Omit until the adapter knows its native id: Pi reports it before 'starting', while Codex
      // may report it later (or replace it after a thread switch); all later reports carry it.
      ...(run.nativeSessionId !== undefined ? { native_session_id: run.nativeSessionId } : {}),
    }))
  }

  function denyToolRequestsFor(executionId: string, reasonCode: ToolPolicyReasonCode) {
    for (const entry of [...pendingTools.values()]) {
      if (entry.executionId === executionId) entry.deny(reasonCode)
    }
  }

  function denyAllToolRequests(reasonCode: ToolPolicyReasonCode) {
    for (const entry of [...pendingTools.values()]) entry.deny(reasonCode)
  }

  // Worker-originated denials are reported back so the Host can persist them in the timeline and audit.
  function reportWorkerDenial(startRef: { command_id: string; execution_id: string; revision: number },
    requestId: string, reasonCode: ToolPolicyReasonCode) {
    try {
      send(workerToolResultSchema.parse({
        kind: 'worker.tool_result', version: 1, generation, command_id: startRef.command_id,
        execution_id: startRef.execution_id, revision: startRef.revision,
        request_id: requestId, reason_code: reasonCode, occurred_at: new Date(clock()).toISOString(),
      }))
    } catch {
      // A closed transport must not disturb the run; the decision is still returned to the adapter.
    }
  }

  function requestToolForRun(
    startRef: { command_id: string; execution_id: string; revision: number },
    toolDecisionTimeoutMsSafe: number,
    input: ToolRequestInput,
  ): Promise<ToolRequestResult> {
    const requestId = randomUUID()
    let serialized: string
    try {
      serialized = JSON.stringify(input.args)
    } catch {
      return Promise.resolve({ request_id: requestId, decision: 'deny', reason_code: 'invalid_arguments' })
    }
    const argumentsHash = createHash('sha256').update(serialized).digest('hex')
    const key = toolRequestKey(startRef.execution_id, requestId)
    return new Promise<ToolRequestResult>(resolve => {
      let settled = false
      const timer: { id?: ReturnType<typeof setTimeout> } = {}
      const finish = (decision: 'allow' | 'deny', reasonCode: ToolPolicyReasonCode) => {
        if (settled) return
        settled = true
        if (timer.id !== undefined) clearTimeout(timer.id)
        pendingTools.delete(key)
        resolve({ request_id: requestId, decision, reason_code: reasonCode })
      }
      const deny = (reasonCode: ToolPolicyReasonCode) => {
        if (settled) return
        finish('deny', reasonCode)
        reportWorkerDenial(startRef, requestId, reasonCode)
      }
      timer.id = setTimeout(() => deny('approval_timed_out'), toolDecisionTimeoutMsSafe)
      timer.id.unref?.()
      pendingTools.set(key, {
        generation, executionId: startRef.execution_id, requestId, timer: timer.id, settle: finish, deny,
      })
      try {
        send(workerToolRequestSchema.parse({
          kind: 'worker.tool_request', version: 1, generation, command_id: startRef.command_id,
          execution_id: startRef.execution_id, revision: startRef.revision,
          request_id: requestId, tool_name: input.tool_name, arguments: input.args,
          arguments_hash: argumentsHash, argument_summary: summarizeToolRequest(input.tool_name, input.args),
          allowed_roots: ['.'], symlinks: [...new Set(input.symlinks ?? [])].slice(0, 64),
          occurred_at: new Date(clock()).toISOString(),
        }))
      } catch {
        // Invalid or oversized requests fail closed without leaving a pending entry behind.
        deny('invalid_arguments')
      }
    })
  }

  function reportToolEventForRun(
    startRef: { command_id: string; execution_id: string; revision: number },
    result: ToolRequestResult,
    event: ToolLifecycleEvent,
  ) {
    if (!result.request_id) return
    try {
      send(workerToolEventSchema.parse({
        kind: 'worker.tool_event', version: 1, generation, command_id: startRef.command_id,
        execution_id: startRef.execution_id, revision: startRef.revision, request_id: result.request_id,
        status: event.status, occurred_at: new Date(clock()).toISOString(),
        ...(event.duration_ms === undefined ? {}
          : { duration_ms: Math.min(86_400_000, Math.max(0, Math.trunc(event.duration_ms))) }),
        ...(event.detail === undefined ? {} : { detail: event.detail.slice(0, 512) }),
      }))
    } catch {
      // Tool lifecycle events are best-effort reporting and must never disturb the run.
    }
  }

  // Calls rejected inside the adapter never became Host requests, so they carry their own id and
  // only the tool name and reason code for the timeline.
  function reportToolDenialForRun(
    startRef: { command_id: string; execution_id: string; revision: number },
    denial: { tool_name: string; reason_code: ToolPolicyReasonCode },
  ) {
    try {
      send(workerToolDenialSchema.parse({
        kind: 'worker.tool_denial', version: 1, generation, command_id: startRef.command_id,
        execution_id: startRef.execution_id, revision: startRef.revision,
        request_id: randomUUID(), tool_name: denial.tool_name, reason_code: denial.reason_code,
        occurred_at: new Date(clock()).toISOString(),
      }))
    } catch {
      // Denial visibility is best-effort reporting and must never disturb the run.
    }
  }

  function deliverToolDecision(command: Extract<WorkerCommand, { command: 'tool_decision' }>) {
    const entry = pendingTools.get(toolRequestKey(command.execution_id, command.request_id))
    if (!entry || entry.generation !== command.generation) return
    if (command.decision === 'pending_approval') return
    // A delivered Host decision is authoritative; do not report it back as a Worker denial.
    entry.settle(command.decision, command.reason_code)
  }

  function close() {
    stopping ??= (async () => {
      const controls = [...runs.values()]
        .map(run => run.control)
        .filter((control): control is RuntimeExecution => control !== undefined)
      const results = await Promise.all(controls.map(control => control.close()))
      denyAllToolRequests('execution_stopped')
      return results.every(result => result.ownedExit) && !unconfirmedExit
    })()
    return stopping
  }

  async function execute(command: Exclude<WorkerCommand, { command: 'tool_decision' }>): Promise<WorkerResponse> {
    const fields = {
      kind: 'worker.response' as const, version: 1 as const, generation, command_id: command.command_id, command: command.command,
      ...('execution_id' in command ? executionRef(command) : {}),
    }
    const reply = (body: Record<string, unknown>) => workerResponseSchema.parse({ ...fields, ...body })
    const failed = (code: FailureCode) => reply({ ok: false, code })
    if (command.command === 'close') return await close() ? reply({ ok: true, disposition: 'closed' }) : failed('runtime_error')
    if (command.command === 'probe') {
      if (stopping) return failed('invalid_state')
      const result = await probe()
      return reply({
        ok: true, runtime: result.runtime,
        ...(result.gateway ? { gateway: result.gateway } : {}),
        ...(result.engines ? { engines: result.engines } : {}),
      })
    }
    if (command.command === 'start') {
      if (stopping || runs.has(command.execution_id)) return failed('invalid_state')
      const runtime = command.plan.runtime
      const run: Run = {
        control: undefined, runtime, start: { command_id: command.command_id, execution_id: command.execution_id },
        revision: command.revision, state: { state: 'preparing' }, observedAt: null, diagnostics: [], sequence: 0, done: false,
      }
      let progressSequence = 0
      const startRef = { command_id: command.command_id, execution_id: command.execution_id, revision: command.revision }
      // The Host's approval deadline is authoritative; the Worker keeps a single, clearly longer
      // fallback so it never races ahead of the Host's own decision.
      const decisionTimeoutMs = toolDecisionTimeoutMs ?? command.plan.approval_deadline_ms + approvalFallbackGraceMs
      const hooks: ExecutionHooks = {
        onPhase(state) { publish(run, command, { state }) },
        onNativeSession(nativeSessionId) {
          // Match the worker report contract (trimmed 1..512 chars) and keep the value verbatim
          // so binding lookups keyed by the native id stay stable across repeated reports.
          if (nativeSessionId.trim() && nativeSessionId.length <= 512) run.nativeSessionId = nativeSessionId
        },
        requestTool(input) {
          if (run.done || stopping) {
            return Promise.resolve({ request_id: randomUUID(), decision: 'deny', reason_code: 'execution_stopped' })
          }
          return requestToolForRun(startRef, decisionTimeoutMs, input)
        },
        reportToolEvent(result, event) {
          reportToolEventForRun(startRef, result, event)
        },
        reportToolDenial(denial) {
          if (run.done || stopping) return
          reportToolDenialForRun(startRef, denial)
        },
        ...(onProgress ? {
          onProgress(emission) {
            try {
              onProgress(workerProgressSchema.parse({
                kind: 'worker.progress', version: 1, generation, command_id: command.command_id,
                execution_id: command.execution_id, revision: command.revision,
                source_key: command.command_id + '-p' + ++progressSequence,
                occurred_at: new Date(clock()).toISOString(),
                channel: emission.channel, phase: emission.phase, delta: emission.delta,
                ...(emission.messageId ? { message_id: emission.messageId } : {}),
              }))
            } catch {
              // Progress is optional; malformed previews must not disturb the run.
            }
          },
        } : {}),
      }
      let control: RuntimeExecution
      let openCommand = command
      let workspaceFailure: WorkspaceFailure | undefined
      if (command.plan.workspace) {
        // Validate the host-issued workspace roots before any engine process is launched.
        const checked = await checkWorkspacePlan(runtime, command.plan.workspace)
        if (checked.ok) openCommand = { ...command, plan: { ...command.plan, workspace: checked.plan } }
        else workspaceFailure = checked.code
      }
      try {
        if (workspaceFailure) {
          const evidence: RuntimeEvidence = { outcome: 'failed', evidence: 'not_started', code: workspaceFailure }
          const done = Promise.resolve<ExecutionResult>({ evidence, diagnostics: [], ownedExit: true })
          control = { done, interrupt: () => Promise.resolve(true), close: () => done }
        } else {
          control = adapters[runtime].open(openCommand, hooks)
        }
      } catch {
        return failed('runtime_error')
      }
      run.control = control
      runs.set(command.execution_id, run)
      evictRuns()
      publish(run, command, run.state)
      void control.done.then(({ evidence, ownedExit, diagnostics }) => {
        run.done = true
        run.control = undefined
        denyToolRequestsFor(command.execution_id, 'execution_stopped')
        if (!ownedExit) unconfirmedExit = true
        run.diagnostics = diagnostics
        const state: WorkerRunState = !ownedExit ? unconfirmed('identity_unconfirmed', run.observedAt)
          : evidence.outcome === 'unknown' ? unconfirmed(evidence.reason, run.observedAt) : { state: 'finished', evidence }
        publish(run, evidence.outcome === 'interrupted' && run.interrupt ? run.interrupt : command, state)
        evictRuns()
      }).catch(() => {
        // A closed transport may reject publication after resources have already been released.
      })
      return reply({ ok: true, disposition: 'accepted' })
    }
    if (command.command === 'inspect' && command.previous_generation && command.previous_generation !== generation) {
      return reply({ ok: true, run: unconfirmed('identity_unconfirmed', null) })
    }
    const run = runs.get(command.execution_id)
    if (!run || run.start.execution_id !== command.execution_id) return failed('execution_mismatch')
    if (command.revision < run.revision) return failed('stale_revision')
    if (command.command === 'inspect') {
      return reply({ ok: true, run: run.state, ...(run.diagnostics.length ? { diagnostics: run.diagnostics } : {}) })
    }
    if (run.done || run.interrupt || stopping) return failed('invalid_state')
    const accepted = run.control?.interrupt(command.command_id)
    if (!accepted) return failed('invalid_state')
    run.interrupt = command
    run.revision = command.revision
    denyToolRequestsFor(command.execution_id, 'execution_stopped')
    publish(run, command, { state: 'interrupting' })
    return await accepted ? reply({ ok: true, disposition: 'accepted' }) : failed('runtime_error')
  }

  async function handle(raw: unknown) {
    const command = parseWorkerCommand(raw, generation)
    if (!command) return
    if (command.command === 'tool_decision') {
      deliverToolDecision(command)
      return
    }
    if (command.command === 'probe' || command.command === 'inspect') return execute(command)
    const digest = createHash('sha256').update(JSON.stringify(command)).digest('hex')
    const prior = receipts.get(command.command_id)
    if (prior) {
      if (prior.digest === digest) return prior.response
      return workerResponseSchema.parse({
        kind: 'worker.response', version: 1, generation, command_id: command.command_id, command: command.command,
        ...('execution_id' in command ? executionRef(command) : {}), ok: false, code: 'invalid_state',
      })
    }
    const response = execute(command)
    receipts.set(command.command_id, { digest, response })
    for (const key of receipts.keys()) {
      if (receipts.size <= maxReceipts) break
      receipts.delete(key)
    }
    return response
  }

  return { handle, close }
}

/**
 * Legacy v0.1 name kept for existing callers. Prefer `createRuntimeWorker`: this factory serves
 * both Pi and Codex through the same per-execution runtime contract.
 */
export const createPiWorker = createRuntimeWorker

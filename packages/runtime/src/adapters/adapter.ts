// Unified adapter contract shared by Pi RPC and Codex App Server executions.
import type { RuntimeEvidence, RuntimeKind, WorkerCommand, WorkerReport } from '@mofang/contracts/internal'
import type { ToolPolicyReasonCode } from '@mofang/contracts/public'

export type StartCommand = Extract<WorkerCommand, { command: 'start' }>
export type Diagnostics = NonNullable<WorkerReport['diagnostics']>
export type ProgressChannel = 'thinking' | 'answer'
export type ProgressPhase = 'start' | 'delta' | 'end'
export interface ProgressEmission {
  channel: ProgressChannel
  phase: ProgressPhase
  delta: string
  messageId?: string | undefined
}
export type ExecutionPhase = 'starting' | 'running'

export interface ExecutionResult {
  evidence: RuntimeEvidence
  diagnostics: Diagnostics
  ownedExit: boolean
}

export interface ToolRequestInput {
  tool_name: string
  args: Record<string, unknown>
  /** Relative symlink prefixes inside the execution root that touch the requested path. */
  symlinks?: readonly string[] | undefined
}

export interface ToolRequestResult {
  request_id: string
  decision: 'allow' | 'deny'
  reason_code?: string | undefined
}

export interface ToolLifecycleEvent {
  status: 'started' | 'finished' | 'failed'
  detail?: string | undefined
  duration_ms?: number | undefined
}

/** A tool call rejected inside the adapter before any Host request was sent. */
export interface ToolDenialInput {
  tool_name: string
  reason_code: ToolPolicyReasonCode
}

export interface ExecutionHooks {
  onPhase(state: ExecutionPhase): void
  onProgress?: (emission: ProgressEmission) => void
  /**
   * Reports the runtime-native conversation identity once the adapter has observed it:
   * - Codex: `thread` id from `thread/start` or `thread/started` (may change mid-execution).
   * - Pi: session-level UUIDv7 from `get_state.sessionId` (in-memory with `--no-session`,
   *   reported once after setup checks pass; no Pi session file is persisted).
   * The Worker copies this into `worker.report.native_session_id`; execution-control persists
   * it in `runtime_session_bindings` as provenance. It never replaces platform task/session ids.
   */
  onNativeSession?: (nativeSessionId: string) => void
  /**
   * Asks the Host to decide a tool request. Resolves only on a final allow/deny; a pending
   * approval keeps waiting until the Host/Worker timeout or cancellation resolves it as deny.
   */
  requestTool?: (input: ToolRequestInput) => Promise<ToolRequestResult>
  /** Reports an allowed tool's lifecycle event to the Host for idempotent timeline persistence. */
  reportToolEvent?: (result: ToolRequestResult, event: ToolLifecycleEvent) => void
  /** Reports a tool call denied locally before any Host request was sent. */
  reportToolDenial?: (denial: ToolDenialInput) => void
}

export interface RuntimeExecution {
  done: Promise<ExecutionResult>
  interrupt(commandId: string): Promise<boolean> | undefined
  close(): Promise<ExecutionResult>
}

export interface RuntimeAdapter {
  readonly runtime: RuntimeKind
  open(command: StartCommand, hooks: ExecutionHooks): RuntimeExecution
}

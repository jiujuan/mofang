// Unified adapter contract shared by Pi RPC and Codex App Server executions.
import type { RuntimeEvidence, RuntimeKind, WorkerCommand, WorkerReport } from '@mofang/contracts/internal'

export type StartCommand = Extract<WorkerCommand, { command: 'start' }>
export type Diagnostics = NonNullable<WorkerReport['diagnostics']>
export type ProgressChannel = 'thinking' | 'answer'
export type ExecutionPhase = 'starting' | 'running'

export interface ExecutionResult {
  evidence: RuntimeEvidence
  diagnostics: Diagnostics
  ownedExit: boolean
}

export interface ExecutionHooks {
  onPhase(state: ExecutionPhase): void
  onProgress?: (channel: ProgressChannel, delta: string) => void
  /**
   * Reports the runtime-native conversation identity once the adapter has observed it:
   * - Codex: `thread` id from `thread/start` or `thread/started` (may change mid-execution).
   * - Pi: session-level UUIDv7 from `get_state.sessionId` (in-memory with `--no-session`,
   *   reported once after setup checks pass; no Pi session file is persisted).
   * The Worker copies this into `worker.report.native_session_id`; execution-control persists
   * it in `runtime_session_bindings` as provenance. It never replaces platform task/session ids.
   */
  onNativeSession?: (nativeSessionId: string) => void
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

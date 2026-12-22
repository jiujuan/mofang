// Execution control dependency ports: worker connection, scheduling, staging and workspace capabilities.
import type { WorkerCommand } from '@mofang/contracts/internal'
import type { ServiceDependencies } from '../dependencies.js'
import type { createScheduler } from './scheduler.js'
import type { ExecutionWorkspaceProvider } from './workspace-provider.js'
import type { WorkspaceChangeSealing } from './workspace-change-sealing.js'

/** Live Worker channel bound to one host generation; stale generations must not send or accept evidence. */
export interface WorkerConnection {
  generation: string
  isCurrent(): boolean
  send(command: WorkerCommand): void
  inspect(command: Extract<WorkerCommand, { command: 'inspect' }>): Promise<unknown>
}

/** Everything the execution control cluster needs from the host composition root. */
export interface ExecutionControlDependencies extends ServiceDependencies {
  queue: ReturnType<typeof createScheduler>
  connection(): WorkerConnection | undefined
  stage(executionId: string, text: string, digest: string): void
  /** Durable approval window; the start plan carries it and the Worker only adds a longer fallback. */
  approvalTtlMs?: number
  /** Host-side task copy provider used to seal or restore turns after writers exit. */
  workspaceProvider?: ExecutionWorkspaceProvider
  /** Retention window for settled task copies and platform-owned runtime directories. */
  workspaceRetentionMs?: number
  /** Seals a normal turn's manifest into a replayable changeset. */
  workspaceChangeSealing?: WorkspaceChangeSealing
}

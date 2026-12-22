// Shared plumbing for execution control modules: dependency types, redaction helpers and timeline writers.
import {
  piTaskSpecSchema,
  type WorkerCommand, type WorkerToolRequest,
} from '@mofang/contracts/internal'
import type { ToolPolicyReasonCode } from '@mofang/contracts/public'
import { filterSensitiveContent } from '../context/sensitive-filter.js'
import type { LocalTransaction, ServiceDependencies } from '../dependencies.js'
import type { TaskRecord } from '../tasks/task-repo.js'
import type { createScheduler } from './scheduler.js'
import type { ExecutionWorkspaceProvider } from './workspace-provider.js'
import type { WorkspaceChangeSealing } from './workspace-change-sealing.js'

export interface WorkerConnection {
  generation: string
  isCurrent(): boolean
  send(command: WorkerCommand): void
  inspect(command: Extract<WorkerCommand, { command: 'inspect' }>): Promise<unknown>
}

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

export interface ToolRequestOutcome {
  decision: 'allow' | 'deny' | 'pending_approval'
  reasonCode: ToolPolicyReasonCode
  toolName: string
  argumentsHash: string
  argumentSummary: string
}

export function stripControlCharacters(text: string): string {
  let result = ''
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index)
    result += code <= 0x1f || code === 0x7f ? ' ' : text[index]
  }
  return result
}

export function normalizeToolName(value: string): string {
  return stripControlCharacters(value).trim().slice(0, 128) || 'unknown'
}

export function sanitizeToolSummary(text: string, max = 1024): string {
  return stripControlCharacters(filterSensitiveContent(text)).trim().slice(0, max)
}

export function runtimeOf(row: TaskRecord): 'pi' | 'codex' {
  try {
    const parsed = piTaskSpecSchema.safeParse(JSON.parse(row.specJson))
    if (parsed.success) return parsed.data.binding.runtime
  } catch {
    // Malformed specs fall back to the default runtime for binding attribution only.
  }
  return 'pi'
}

export function writeToolEvent(
  deps: Pick<ServiceDependencies, 'clock' | 'newId'>, tx: LocalTransaction, row: TaskRecord, input: {
    type: 'tool.requested' | 'tool.decided' | 'tool.started' | 'tool.finished' | 'tool.failed'
    sourceKey: string
    payload: Record<string, unknown>
    source: 'platform' | 'adapter'
    occurredAt?: number
  },
) {
  const now = deps.clock()
  tx.events.appendContent(row, {
    id: deps.newId(), type: input.type, payloadJson: JSON.stringify(input.payload),
    sourceKey: input.sourceKey, occurredAt: input.occurredAt ?? now, now, source: input.source,
  })
}

export function writeToolDecisionEvents(
  deps: Pick<ServiceDependencies, 'clock' | 'newId'>, tx: LocalTransaction, row: TaskRecord,
  request: Pick<WorkerToolRequest, 'request_id'>, outcome: ToolRequestOutcome,
) {
  const occurredAt = deps.clock()
  writeToolEvent(deps, tx, row, {
    type: 'tool.requested', source: 'platform', sourceKey: request.request_id + '-requested', occurredAt,
    payload: {
      tool_name: outcome.toolName, arguments_hash: outcome.argumentsHash,
      argument_summary: outcome.argumentSummary,
    },
  })
  writeToolEvent(deps, tx, row, {
    type: 'tool.decided', source: 'platform', sourceKey: request.request_id + '-decided-0', occurredAt,
    payload: {
      tool_name: outcome.toolName, arguments_hash: outcome.argumentsHash,
      decision: outcome.decision === 'pending_approval' ? 'require_approval' : outcome.decision,
      reason_code: outcome.reasonCode, argument_summary: outcome.argumentSummary,
    },
  })
}

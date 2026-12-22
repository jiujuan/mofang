// Tool timeline event writers: append redacted tool lifecycle events to the session event stream.
import type { WorkerToolRequest } from '@mofang/contracts/internal'
import type { LocalTransaction, ServiceDependencies } from '../dependencies.js'
import type { TaskRecord } from '../tasks/task-repo.js'
import type { ToolRequestOutcome } from './tool-decision-outcome.js'

/** Appends one tool event to the execution's session timeline with an idempotent source key. */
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

/** Writes the paired requested/decided events for a platform-side policy decision on one request. */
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

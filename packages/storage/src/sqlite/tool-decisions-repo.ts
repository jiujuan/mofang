// SQLite implementation of durable tool decisions used for replay and lifecycle-event authorization.
import { and, eq } from 'drizzle-orm'
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3'
import type { ToolDecisionRecord, ToolDecisionsRepo } from '@mofang/platform-core/dependencies'
import { toolDecisions } from './schema/governance.js'

type ToolDecisionRow = typeof toolDecisions.$inferSelect

function toRecord(row: ToolDecisionRow): ToolDecisionRecord {
  return {
    executionId: row.executionId, requestId: row.requestId, generation: row.generation,
    commandId: row.commandId, revision: row.revision, decision: row.decision,
    reasonCode: row.reasonCode as ToolDecisionRecord['reasonCode'], toolName: row.toolName,
    argumentsHash: row.argumentsHash, argumentSummary: row.argumentSummary,
    approvalId: row.approvalId, createdAt: row.createdAt, updatedAt: row.updatedAt,
  }
}

export function createToolDecisionsRepo(database: () => BetterSQLite3Database): ToolDecisionsRepo {
  return {
    get(executionId, requestId) {
      const row = database().select().from(toolDecisions)
        .where(and(eq(toolDecisions.executionId, executionId), eq(toolDecisions.requestId, requestId))).get()
      return row ? toRecord(row) : undefined
    },
    save(record) {
      database().insert(toolDecisions).values(record).onConflictDoUpdate({
        target: [toolDecisions.executionId, toolDecisions.requestId],
        set: {
          decision: record.decision, reasonCode: record.reasonCode,
          approvalId: record.approvalId, updatedAt: record.updatedAt,
        },
      }).run()
    },
  }
}

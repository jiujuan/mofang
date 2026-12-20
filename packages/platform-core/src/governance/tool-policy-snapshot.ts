// Loads the fixed tool policy snapshot captured for an execution; malformed or legacy snapshots mean "no tools".
import { toolPolicySnapshotSchema, type ToolPolicySnapshot } from '@mofang/contracts/internal'
import type { LocalTransaction } from '../dependencies.js'

export function loadToolPolicySnapshot(
  tx: LocalTransaction, executionId: string,
): ToolPolicySnapshot | undefined {
  const contentJson = tx.context.policyContent(executionId)
  if (!contentJson) return undefined
  try {
    const parsed = JSON.parse(contentJson) as { tool_policy?: unknown }
    const policy = toolPolicySnapshotSchema.safeParse(parsed?.tool_policy)
    return policy.success ? policy.data : undefined
  } catch {
    return undefined
  }
}

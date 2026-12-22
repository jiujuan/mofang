// Task spec parsing for execution modules: one fail-closed parser for persisted task bindings.
import { piTaskSpecSchema } from '@mofang/contracts/internal'
import type { TaskRecord } from '../tasks/task-repo.js'

/** Validated task binding snapshot persisted on the task row. */
export type TaskSpec = Extract<ReturnType<typeof piTaskSpecSchema.safeParse>, { success: true }>['data']

/** Parses a persisted task spec; malformed JSON or schema mismatch yields undefined. */
export function parseTaskSpec(row: Pick<TaskRecord, 'specJson'>): TaskSpec | undefined {
  try {
    const parsed = piTaskSpecSchema.safeParse(JSON.parse(row.specJson))
    return parsed.success ? parsed.data : undefined
  } catch {
    return undefined
  }
}

/** Runtime attribution for a task; malformed specs fall back to the default runtime. */
export function runtimeOf(row: Pick<TaskRecord, 'specJson'>): 'pi' | 'codex' {
  return parseTaskSpec(row)?.binding.runtime ?? 'pi'
}

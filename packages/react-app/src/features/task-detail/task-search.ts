// Task search input normalization and result-copy helpers shared by the sidebar list and unit tests.

const maxQueryLength = 64

// The public contract trims and bounds the query and rejects SQL metacharacters. Normalize on the
// client so an invalid keystroke never turns the list into a failed request.
export function normalizeTaskSearch(value: string): string | undefined {
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > maxQueryLength) return undefined
  if (!/^[\p{L}\p{N}][\p{L}\p{M}\p{N} _.-]*$/u.test(trimmed)) return undefined
  return trimmed
}

export function taskSearchTotal(total: number | undefined, loaded: number): string {
  const count = total ?? loaded
  return `命中 ${count} 个任务`
}

export function taskEmptyMessage(searching: boolean): string {
  return searching ? '没有匹配的任务' : '暂无任务'
}

// Distinguishes an unfiltered empty list from a filter that excluded every otherwise visible task.
export function taskFilterEmptyMessage(hasFilter: boolean, searching = false): string {
  if (hasFilter) return '没有匹配筛选的任务'
  return taskEmptyMessage(searching)
}

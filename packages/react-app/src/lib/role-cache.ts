// Cache reset plan for role switches: invalidate authorization-scoped lists and remove restricted data instead of
// leaving stale responses from the previous active role in memory.
export interface RoleCacheResetEntry {
  action: 'invalidate' | 'remove'
  queryKey: readonly unknown[]
}

// Kept as data so tests and future admin domains can verify which scopes are purged and which are refetched.
export const roleCacheResetPlan: readonly RoleCacheResetEntry[] = [
  { action: 'invalidate', queryKey: ['identity'] },
  { action: 'invalidate', queryKey: ['platform', 'status'] },
  { action: 'invalidate', queryKey: ['agents'] },
  { action: 'invalidate', queryKey: ['workspaces'] },
  { action: 'remove', queryKey: ['tasks'] },
  { action: 'remove', queryKey: ['deliveries'] },
  { action: 'remove', queryKey: ['artifacts'] },
  { action: 'remove', queryKey: ['approvals'] },
  { action: 'remove', queryKey: ['audit'] },
  { action: 'remove', queryKey: ['runtime'] },
  { action: 'remove', queryKey: ['sessions'] },
]

export interface RoleCacheTarget {
  invalidateQueries(filters: { queryKey: readonly unknown[] }): unknown
  removeQueries(filters: { queryKey: readonly unknown[] }): unknown
}

// React Query matches query keys by prefix, so a scope like ['tasks'] clears lists, recent rows and task views.
export async function resetRoleCache(cache: RoleCacheTarget): Promise<void> {
  const jobs: Promise<unknown>[] = []
  for (const entry of roleCacheResetPlan) {
    if (entry.action === 'invalidate') {
      jobs.push(Promise.resolve(cache.invalidateQueries({ queryKey: entry.queryKey })))
    } else {
      jobs.push(Promise.resolve(cache.removeQueries({ queryKey: entry.queryKey })))
    }
  }
  await Promise.all(jobs)
}

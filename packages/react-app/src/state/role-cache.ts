// Role-switch cache policy: clear everything by default and retain only role-independent roots. A newly added query
// root is therefore purged automatically instead of surviving a role change because a whitelist forgot it.
// Workspace directory status queries use the `workspaces` root and are purged with the workspace cache.
export const retainedRoleCacheRoots = ['identity', 'platform'] as const

export function isRetainedRoleCacheKey(queryKey: readonly unknown[]): boolean {
  return (retainedRoleCacheRoots as readonly unknown[]).includes(queryKey[0])
}

export interface RoleCacheTarget {
  removeQueries(filters: { predicate: (query: { queryKey: readonly unknown[] }) => boolean }): unknown
  getMutationCache(): { clear(): void }
}

export async function resetRoleCache(cache: RoleCacheTarget): Promise<void> {
  cache.removeQueries({ predicate: query => !isRetainedRoleCacheKey(query.queryKey) })
  cache.getMutationCache().clear()
}

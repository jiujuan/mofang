// Identity query and role-switch command hook: reads identity.current, sends identity.switchRole with revision CAS
// and unique request/idempotency ids, then updates identity and resets role-scoped caches.
import { useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { IdentityCurrent, LocalRole } from '@mofang/contracts/public'
import { queryKeys } from '../../state/query-keys.js'
import { usePlatformClient } from '../../state/platform-context.js'
import { resetRoleCache } from '../../state/role-cache.js'
import { describeRoleSwitchFailure, type RoleSwitchFailure, type RoleSwitchOutcome } from './role-switch.js'

export const identityQueryKey = queryKeys.identity

export function useIdentity() {
  const client = usePlatformClient()
  const cache = useQueryClient()
  const query = useQuery({
    queryKey: identityQueryKey,
    queryFn: () => client.getIdentityCurrent(),
    retry: false,
  })
  const inFlight = useRef(false)
  const [switchingTo, setSwitchingTo] = useState<LocalRole>()
  const [failure, setFailure] = useState<RoleSwitchFailure>()

  async function switchRole(role: LocalRole): Promise<RoleSwitchOutcome> {
    if (inFlight.current) {
      return { ok: false, failure: { message: '角色切换正在进行中，请稍候。', refreshIdentity: false } }
    }
    const current = query.data
    if (!current) {
      return { ok: false, failure: { message: '当前身份尚未加载完成，无法切换角色。', refreshIdentity: false } }
    }
    inFlight.current = true
    setSwitchingTo(role)
    setFailure(undefined)
    try {
      // Each attempt carries fresh correlation keys; expected_revision makes a stale role decision fail closed.
      const next = await client.switchRole({
        role,
        expected_revision: current.revision,
      }, {
        request_id: crypto.randomUUID(),
        idempotency_key: crypto.randomUUID(),
      })
      cache.setQueryData<IdentityCurrent>(identityQueryKey, next)
      await resetRoleCache(cache)
      return { ok: true, identity: next }
    } catch (error) {
      const mapped = describeRoleSwitchFailure(error)
      if (mapped.refreshIdentity) {
        try {
          await cache.invalidateQueries({ queryKey: identityQueryKey })
        } catch {
          // Keep the previous identity cached; the error message still asks the operator to recheck the role.
        }
      }
      setFailure(mapped)
      return { ok: false, failure: mapped }
    } finally {
      inFlight.current = false
      setSwitchingTo(undefined)
    }
  }

  return {
    query,
    identity: query.data,
    switchingTo,
    failure,
    switchRole,
    clearFailure: () => setFailure(undefined),
  }
}

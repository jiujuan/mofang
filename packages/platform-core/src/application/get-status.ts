import type { PlatformStatus } from '@mofang/contracts/public'
import type { PlatformDependencies } from '../dependencies.js'

export function getStatus(deps: PlatformDependencies): PlatformStatus {
  const worker = deps.workerState()
  try {
    return { database: 'ready', worker, initialized: deps.isInitialized() }
  } catch {
    return { database: 'unavailable', worker, initialized: false }
  }
}

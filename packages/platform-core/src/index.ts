import { getStatus } from './application/get-status.js'
import type { PlatformDependencies } from './dependencies.js'

export function createPlatform(deps: PlatformDependencies) {
  return { getStatus: () => getStatus(deps) }
}

export type Platform = ReturnType<typeof createPlatform>

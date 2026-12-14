import { getStatus } from './application/get-status.js'
import type { PlatformDependencies } from './dependencies.js'
export { createLocalIdentity, type LocalProof, type LocalSession } from './identity/local-identity.js'

export function createPlatform(deps: PlatformDependencies) {
  return { getStatus: () => getStatus(deps) }
}

export type Platform = ReturnType<typeof createPlatform>

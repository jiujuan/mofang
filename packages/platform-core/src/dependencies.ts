import type { PlatformStatus } from '@mofang/contracts/public'

export interface PlatformDependencies {
  isInitialized(): boolean
  workerState(): PlatformStatus['worker']
}

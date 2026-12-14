import type { PlatformStatus } from '@mofang/contracts/public'

export interface PlatformClient {
  getStatus(): Promise<PlatformStatus>
}

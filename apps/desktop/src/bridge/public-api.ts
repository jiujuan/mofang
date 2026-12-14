import type { PlatformStatus } from '@mofang/contracts/public'

export const statusChannel = 'mofang:platform:status'
export interface DesktopBridge {
  getStatus(): Promise<PlatformStatus>
}

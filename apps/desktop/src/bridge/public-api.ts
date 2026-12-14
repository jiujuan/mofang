import type { PlatformClient } from '@mofang/client'

export const statusChannel = 'mofang:platform:status'
export type DesktopBridge = Pick<PlatformClient, 'getStatus'>

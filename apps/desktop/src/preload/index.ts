import { contextBridge, ipcRenderer } from 'electron'
import { platformStatusSchema } from '@mofang/contracts/public'
import { statusChannel, type DesktopBridge } from '../bridge/public-api.js'

const desktop: DesktopBridge = {
  async getStatus() {
    const result = platformStatusSchema.safeParse(await ipcRenderer.invoke(statusChannel))
    if (!result.success) throw new Error('Invalid platform status')
    return result.data
  },
}
contextBridge.exposeInMainWorld('desktop', desktop)

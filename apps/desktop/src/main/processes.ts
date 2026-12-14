import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { app, MessageChannelMain, utilityProcess } from 'electron'
import { attachPort, hostMessage, statusRequest } from '@mofang/contracts/internal'
import type { PlatformStatus } from '@mofang/contracts/public'

function entry(name: 'platform-host' | 'worker') {
  return app.isPackaged
    ? join(process.resourcesPath, name, 'embedded.js')
    : join(app.getAppPath(), '..', name, 'dist', 'embedded.js')
}

export function startServices() {
  const host = utilityProcess.fork(entry('platform-host'), [join(app.getPath('userData'), 'db')], {
    serviceName: 'Mofang Platform',
  })
  let worker: Electron.UtilityProcess | undefined
  let available = true
  const pending = new Map<string, (status?: PlatformStatus) => void>()
  host.on('message', (raw: unknown) => {
    const parsed = hostMessage.safeParse(raw)
    if (!parsed.success) {
      // An invalid envelope cannot be correlated safely. Do not forward the payload.
      for (const finish of pending.values()) finish()
      console.error('Invalid platform response')
      return
    }
    const message = parsed.data
    if (message.kind === 'platform.status') {
      pending.get(message.id)?.(message.status)
      return
    }
    if (worker) return
    worker = utilityProcess.fork(entry('worker'), [], { serviceName: 'Mofang Worker' })
    const { port1, port2 } = new MessageChannelMain()
    const init = attachPort.parse({ kind: 'attach', generation: randomUUID(), version: 1 })
    host.postMessage(init, [port1])
    worker.postMessage(init, [port2])
  })
  host.once('exit', () => {
    available = false
    for (const finish of pending.values()) finish()
    worker?.kill()
  })
  app.once('before-quit', () => {
    worker?.kill()
    host.kill()
  })
  return function getStatus() {
    return new Promise<PlatformStatus>((resolve, reject) => {
      if (!available) return reject(new Error('Platform unavailable'))
      const id = randomUUID()
      const timeout = setTimeout(() => {
        pending.delete(id)
        reject(new Error('Platform did not respond'))
      }, 5000)
      pending.set(id, status => {
        clearTimeout(timeout)
        pending.delete(id)
        if (status) resolve(status)
        else reject(new Error('Platform response unavailable'))
      })
      host.postMessage(statusRequest.parse({ kind: 'status.get', id }))
    })
  }
}

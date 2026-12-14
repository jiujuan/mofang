import type {} from 'electron'
import { join } from 'node:path'
import { mkdirSync } from 'node:fs'
import { createPlatform } from '@mofang/platform-core'
import { openStorage } from '@mofang/storage/sqlite'
import { attachPort, hostMessage, statusRequest, workerHello } from '@mofang/contracts/internal'
import type { PlatformStatus } from '@mofang/contracts/public'

const dataRoot = process.argv[2]
if (!dataRoot) throw new Error('Data directory missing')
mkdirSync(dataRoot, { recursive: true })
const storage = openStorage(join(dataRoot, 'mofang.sqlite'), join(__dirname, 'migrations'))
let worker: PlatformStatus['worker'] = 'starting'
const platform = createPlatform({ isInitialized: storage.isInitialized, workerState: () => worker })
process.on('exit', () => storage.close())
let attached = false
process.parentPort.on('message', ({ data, ports }) => {
  const request = statusRequest.safeParse(data)
  if (request.success && ports.length === 0) {
    const response = hostMessage.safeParse({
      kind: 'platform.status', id: request.data.id, status: platform.getStatus(),
    })
    if (response.success) process.parentPort.postMessage(response.data)
    else console.error('Invalid platform status response')
    return
  }

  const init = attachPort.safeParse(data)
  const port = ports[0]
  if (attached || !init.success || ports.length !== 1 || !port) {
    for (const handle of ports) handle.close()
    if (!attached && ports.length > 0) worker = 'offline'
    console.error('Invalid platform bootstrap message')
    return
  }
  attached = true
  port.once('message', event => {
    const hello = workerHello.safeParse(event.data)
    if (!hello.success || hello.data.generation !== init.data.generation) {
      worker = 'offline'
      port.close()
      return
    }
    worker = 'ready'
  })
  port.on('close', () => {
    attached = false
    worker = 'offline'
  })
  port.start()
})
process.parentPort.postMessage(hostMessage.parse({ kind: 'platform.ready' }))

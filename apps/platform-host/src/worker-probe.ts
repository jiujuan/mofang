import type {} from 'electron'
import { randomUUID } from 'node:crypto'
import { parseWorkerResponse, type PiCatalogProbe } from '@mofang/contracts/internal'
import { workerUnavailable } from '@mofang/platform-core'

export function probeWorker(port: Electron.MessagePortMain, generation: string): Promise<PiCatalogProbe> {
  const command = { version: 1, kind: 'worker.command', generation, command_id: randomUUID(), command: 'probe' } as const
  return new Promise(resolve => {
    const finish = (result = workerUnavailable) => {
      clearTimeout(timer)
      port.off('message', receive)
      port.off('close', closed)
      resolve(result)
    }
    const receive = ({ data }: Electron.MessageEvent) => {
      const reply = parseWorkerResponse(data, command)
      if (reply?.command !== 'probe') return
      finish(reply.ok && reply.gateway ? { runtime: reply.runtime, gateway: reply.gateway } : undefined)
    }
    const closed = () => finish()
    const timer = setTimeout(closed, 6500)
    port.on('message', receive)
    port.once('close', closed)
    try {
      port.postMessage(command)
    } catch {
      finish()
    }
  })
}

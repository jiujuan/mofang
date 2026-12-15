import type {} from 'electron'
import { randomUUID } from 'node:crypto'
import { parseWorkerResponse, type PiCatalogProbe, type WorkerCommand, type WorkerResponse } from '@mofang/contracts/internal'
import { workerUnavailable } from '@mofang/platform-core'

export async function probeWorker(port: Electron.MessagePortMain, generation: string): Promise<PiCatalogProbe> {
  const command = { version: 1, kind: 'worker.command', generation, command_id: randomUUID(), command: 'probe' } as const
  const reply = await requestWorker(port, command, 6500)
  return reply?.ok && reply.command === 'probe' && reply.gateway
    ? { runtime: reply.runtime, gateway: reply.gateway, ...(reply.engines ? { engines: reply.engines } : {}) }
    : workerUnavailable
}

export function requestWorker(port: Electron.MessagePortMain, command: WorkerCommand, timeoutMs: number): Promise<WorkerResponse | undefined> {
  return new Promise(resolve => {
    const finish = (result?: WorkerResponse) => {
      clearTimeout(timer)
      port.off('message', receive)
      port.off('close', closed)
      resolve(result)
    }
    const receive = ({ data }: Electron.MessageEvent) => {
      const reply = parseWorkerResponse(data, command)
      if (reply) finish(reply)
    }
    const closed = () => finish()
    const timer = setTimeout(closed, timeoutMs)
    port.on('message', receive)
    port.once('close', closed)
    try {
      port.postMessage(command)
    } catch {
      finish()
    }
  })
}

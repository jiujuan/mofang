// Port-agnostic worker transport: status, attach handshake, probe/request correlation and execution evidence.
import { randomUUID } from 'node:crypto'
import { parseWorkerResponse, workerHello, type PiCatalogProbe, type WorkerCommand, type WorkerResponse } from '@mofang/contracts/internal'
import type { PlatformStatus } from '@mofang/contracts/public'
import { workerUnavailable } from '@mofang/platform-core'

export interface WorkerPort {
  postMessage(message: unknown): void
  onMessage(listener: (data: unknown) => void): () => void
  onceClose(listener: () => void): void
  start(): void
  close(): void
}

export interface WorkerLinkHooks {
  onEvidence(data: unknown): void
  onDisconnect(): void
}

export interface WorkerLink {
  status(): PlatformStatus['worker']
  attached(): boolean
  attach(port: WorkerPort, generation: string): void
  probe(): Promise<PiCatalogProbe>
  connection(): WorkerConnection | undefined
  close(): void
}

interface WorkerConnection {
  generation: string
  isCurrent(): boolean
  send(command: WorkerCommand): void
  inspect(command: Extract<WorkerCommand, { command: 'inspect' }>): Promise<unknown>
}

export async function probeWorker(port: WorkerPort, generation: string): Promise<PiCatalogProbe> {
  const command = { version: 1, kind: 'worker.command', generation, command_id: randomUUID(), command: 'probe' } as const
  const reply = await requestWorker(port, command, 6500)
  return reply?.ok && reply.command === 'probe' && reply.gateway
    ? { runtime: reply.runtime, gateway: reply.gateway, ...(reply.engines ? { engines: reply.engines } : {}) }
    : workerUnavailable
}

export function requestWorker(port: WorkerPort, command: WorkerCommand, timeoutMs: number): Promise<WorkerResponse | undefined> {
  return new Promise(resolve => {
    let settled = false
    const finish = (result?: WorkerResponse) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      unsubscribe()
      resolve(result)
    }
    const unsubscribe = port.onMessage(data => {
      const reply = parseWorkerResponse(data, command)
      if (reply) finish(reply)
    })
    const timer = setTimeout(() => finish(), timeoutMs)
    port.onceClose(() => finish())
    try {
      port.postMessage(command)
    } catch {
      finish()
    }
  })
}

export function createWorkerLink(hooks: WorkerLinkHooks): WorkerLink {
  let status: PlatformStatus['worker'] = 'starting'
  let current: { port: WorkerPort; generation: string } | undefined

  function detach() {
    current = undefined
    status = 'offline'
    hooks.onDisconnect()
  }

  return {
    status: () => status,
    attached: () => current !== undefined,

    attach(port, generation) {
      if (current) return
      current = { port, generation }
      port.onceClose(() => {
        if (current?.port === port) detach()
      })
      const hello = { stop: () => {} }
      hello.stop = port.onMessage(data => {
        if (current?.port !== port) return
        hello.stop()
        const parsed = workerHello.safeParse(data)
        if (!parsed.success || parsed.data.generation !== generation) {
          status = 'offline'
          port.close()
          return
        }
        status = 'ready'
        port.onMessage(evidence => {
          if (current?.port !== port) return
          hooks.onEvidence(evidence)
        })
      })
      port.start()
    },

    probe() {
      if (!current || status !== 'ready') return Promise.resolve(workerUnavailable)
      return probeWorker(current.port, current.generation)
    },

    connection() {
      const active = current
      if (!active || status !== 'ready') return
      return {
        generation: active.generation,
        isCurrent: () => current?.port === active.port && status === 'ready',
        send: command => active.port.postMessage(command),
        inspect: command => requestWorker(active.port, command, 2000),
      }
    },

    close() {
      const active = current
      current = undefined
      status = 'offline'
      active?.port.close()
    },
  }
}

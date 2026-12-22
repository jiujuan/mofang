// Host lifecycle: local challenge/proof handshake, dispatch loop, background timer and graceful shutdown.
import { attachPort, localProofRequest, shutdownHost, type HostMessage } from '@mofang/contracts/internal'
import {
  initializeCodexPreset, initializePiPreset, initializeToolCatalog, type LocalSession,
} from '@mofang/platform-core'
import type { ComposedHost } from '../compose.js'
import type { WorkerPort } from '../transports/worker/index.js'

export interface HostLifecycleTransport {
  send(message: HostMessage): void
  reply(response: unknown): void
  exit(code: number): void
}

export function createHostLifecycle(host: ComposedHost, transport: HostLifecycleTransport) {
  const { services, identity, installation, worker, execution, dispatch, delivery, inputs, storage, dispatchEnabled, wakeup } = host
  const { clock } = services
  const generation = services.newId()
  let challengeId: string | undefined = generation
  let session: LocalSession | null = null
  let shutdownDeadline: number | undefined
  let nextInputCleanup = 0
  let closed = false
  let timer: ReturnType<typeof setInterval> | undefined

  function stopResources() {
    if (timer) clearInterval(timer)
    timer = undefined
    wakeup.dispose()
    worker.close()
    storage.close()
  }

  function finishShutdown() {
    if (closed) return
    closed = true
    stopResources()
    transport.exit(0)
  }

  timer = setInterval(() => {
    if (session) {
      try { delivery.finishPending() } catch { console.error('Platform could not commit the file delivery') }
      if (clock() >= nextInputCleanup) {
        nextInputCleanup = clock() + 60_000
        try { inputs.cleanupInputs() } catch { console.error('Platform could not purge expired inputs') }
      }
      // Fallback poll: wakes the coalescer for cooldown expiry and any missed notification.
      wakeup.wake()
    }
    if (shutdownDeadline !== undefined && (!execution.hasActiveRun || clock() >= shutdownDeadline)) finishShutdown()
  }, 250)

  wakeup.bind(() => {
    if (session && dispatchEnabled) return execution.tick(session)
  })

  function receive(data: unknown, ports: WorkerPort[]) {
    if (closed) {
      for (const port of ports) port.close()
      return
    }
    if (ports.length === 0 && shutdownHost.safeParse(data).success) {
      execution.beginShutdown()
      shutdownDeadline ??= clock() + 8500
      return
    }

    const proof = localProofRequest.safeParse(data)
    if (ports.length === 0 && proof.success) {
      const id = challengeId
      challengeId = undefined
      if (id && id === proof.data.id && installation) {
        try {
          const authenticated = identity.authenticate(id, proof.data.proof)
          if (authenticated) {
            // Built-in publications are provisioned for the local account that holds Admin; active role may be Member.
            const account = storage.identity.account()
            if (account?.roles.includes('Admin')) {
              initializePiPreset(services, authenticated)
              initializeCodexPreset(services, authenticated)
              initializeToolCatalog(services, authenticated)
            }
            session = authenticated
          }
        } catch {
          console.error('Local identity transaction failed')
        }
      }
      transport.send({ kind: 'local.verified', version: 1, id: proof.data.id, accepted: Boolean(id && session) })
      return
    }

    if (ports.length === 0) {
      const reply = dispatch(data, session, generation)
      if (reply) {
        void reply.then(response => transport.reply(response))
        return
      }
    }

    const init = attachPort.safeParse(data)
    if (!session || worker.attached() || !init.success || ports.length !== 1 || !ports[0]) {
      for (const port of ports) port.close()
      console.error('Invalid platform bootstrap message')
      return
    }
    worker.attach(ports[0], init.data.generation)
  }

  function start() {
    transport.send({ kind: 'local.challenge', version: 1, id: challengeId ?? generation, installation })
  }

  function dispose() {
    if (closed) return
    closed = true
    stopResources()
  }

  return { start, receive, dispose }
}

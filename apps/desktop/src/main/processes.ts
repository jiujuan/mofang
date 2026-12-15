import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { app, MessageChannelMain, safeStorage, utilityProcess } from 'electron'
import { attachPort, hostMessage, hostSessionEvent, shutdownHost } from '@mofang/contracts/internal'
import { commandMetadataSchema, operationFailure, type Operation } from '@mofang/contracts/public'
import { createHostRpc } from './host-rpc.js'
import { answerLocalChallenge, LocalCredentialError } from './local-credential.js'

function entry(name: 'platform-host' | 'worker') {
  return app.isPackaged
    ? join(process.resourcesPath, name, 'embedded.js')
    : join(app.getAppPath(), '..', name, 'dist', 'embedded.js')
}

// Electron 45 exposes the selected Linux keyring for its synchronous backend.
const credentialProtection = process.platform === 'linux' ? {
  available: async () => safeStorage.getSelectedStorageBackend() !== 'basic_text' && safeStorage.isEncryptionAvailable(),
  encrypt: async (plaintext: string) => safeStorage.encryptString(plaintext),
  decrypt: async (ciphertext: Buffer) => ({ result: safeStorage.decryptString(ciphertext), shouldReEncrypt: false }),
} : {
  available: () => safeStorage.isAsyncEncryptionAvailable(),
  encrypt: (plaintext: string) => safeStorage.encryptStringAsync(plaintext),
  decrypt: (ciphertext: Buffer) => safeStorage.decryptStringAsync(ciphertext),
}

function startConnection(profile: string, fixtureOrigin?: string, onSessionChanged?: (sessionId: string) => void) {
  const host = utilityProcess.fork(entry('platform-host'), [join(profile, 'db'),
    ...(process.argv.includes('--mofang-smoke') && !fixtureOrigin ? ['--smoke-no-dispatch'] : []),
  ], {
    serviceName: 'Mofang Platform',
  })
  let worker: Electron.UtilityProcess | undefined
  let workerExited: Promise<boolean> | undefined
  let running = true
  let rpc: ReturnType<typeof createHostRpc> | undefined
  let closing: Promise<void> | undefined
  const connection = new AbortController()
  const exited = new Promise<void>(resolve => host.once('exit', () => resolve()))
  // Host messages carry either RPC replies or content-free session change hints.
  host.on('message', raw => {
    rpc?.receive(raw)
    const event = hostSessionEvent.safeParse(raw)
    if (event.success) onSessionChanged?.(event.data.session_id)
  })

  function disconnect() {
    connection.abort()
    rpc?.disconnect()
  }
  host.once('error', disconnect)
  host.once('exit', () => {
    running = false
    disconnect()
  })

  async function authenticate() {
    const signal = AbortSignal.any([connection.signal, AbortSignal.timeout(15000)])
    const receive = async () => {
      const [raw] = await once(host, 'message', { signal })
      const parsed = hostMessage.safeParse(raw)
      if (!parsed.success) throw new Error('Invalid platform response')
      return parsed.data
    }
    const challenge = await receive()
    if (challenge.kind !== 'local.challenge') throw new Error('Invalid local challenge')
    const credential = await answerLocalChallenge(join(profile, 'local-credential.bin'), challenge, credentialProtection)
    signal.throwIfAborted()
    host.postMessage(credential.request)
    const result = await receive()
    if (result.kind !== 'local.verified' || result.id !== challenge.id || !result.accepted) {
      throw new LocalCredentialError('Local identity verification failed')
    }
    await credential.confirm()
    signal.throwIfAborted()
    rpc = createHostRpc(challenge.id, request => host.postMessage(request))
    const runtime = join(profile, 'runtime')
    mkdirSync(runtime, { recursive: true, mode: 0o700 })
    const workerEntry = fixtureOrigin ? join(app.getAppPath(), '..', 'worker', 'dist', 'smoke-worker.js') : entry('worker')
    worker = utilityProcess.fork(workerEntry, fixtureOrigin ? [runtime, fixtureOrigin] : [runtime], { serviceName: 'Mofang Worker' })
    workerExited = new Promise(resolve => worker?.once('exit', code => resolve(code === 0)))
    worker.on('error', () => console.error('Mofang Worker unavailable'))
    const { port1, port2 } = new MessageChannelMain()
    const init = attachPort.parse({ kind: 'attach', generation: randomUUID(), version: 1 })
    host.postMessage(init, [port1])
    worker.postMessage(init, [port2])
    return rpc
  }

  async function stopHost() {
    if (!running) return
    try {
      host.postMessage(shutdownHost.parse({ kind: 'platform.shutdown', version: 1 }))
      await Promise.race([exited, delay(10_000, undefined, { ref: false })])
    } catch {
      // Move to forced termination if the shutdown message cannot be delivered.
    }
    if (!running) return
    host.kill()
    await Promise.race([exited, delay(3000, undefined, { ref: false })])
    if (running) throw new Error('Platform did not shut down')
  }

  async function stopConnection() {
    disconnect()
    let workerStopped: boolean
    try {
      await stopHost()
    } finally {
      // Closing the Host port lets the Worker close Pi and remove its private directory.
      workerStopped = workerExited ? await Promise.race([workerExited, delay(6500, false, { ref: false })]) : true
      if (!workerStopped) worker?.kill()
    }
    if (!workerStopped) throw new Error('Worker did not confirm shutdown')
  }

  const ready = authenticate().catch((error: unknown) => {
    if (!connection.signal.aborted) {
      console.error(error instanceof LocalCredentialError ? error.message : 'Local authentication could not complete')
    }
    disconnect()
    throw error
  })
  return {
    ready, close: () => closing ??= stopConnection(), disconnected: () => connection.signal.aborted,
    terminate: () => {
      host.kill()
      return exited
    },
  }
}

export function startServices(profile: string, fixtureOrigin?: string) {
  const listeners = new Set<(sessionId: string) => void>()
  const notify = (sessionId: string) => {
    for (const listener of [...listeners]) {
      try {
        listener(sessionId)
      } catch {
        // One window listener must not block others or the Host message loop.
      }
    }
  }
  let current = startConnection(profile, fixtureOrigin, notify)
  let reconnecting: Promise<typeof current> | undefined
  let stopped = false
  return {
    ready: current.ready,
    terminateHostForSmoke: () => current.terminate(),
    subscribeSessionChanges(listener: (sessionId: string) => void) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    close() {
      stopped = true
      return current.close()
    },
    async invoke(operation: Operation, input: unknown, metadata: unknown, signal: AbortSignal) {
      try {
        if (!stopped && !signal.aborted) {
          let connection = current
          if (connection.disconnected()) {
            reconnecting ??= connection.close().then(() => {
              if (stopped) throw new Error('Platform stopped')
              current = startConnection(profile, fixtureOrigin, notify)
              return current
            }).finally(() => { reconnecting = undefined })
            connection = await reconnecting
          }
          return await (await connection.ready).invoke(operation, input, metadata, signal)
        }
      } catch {
        // A failed Host handshake is local to this attempt.
      }
      const trace = randomUUID()
      const command = commandMetadataSchema.safeParse(metadata)
      return operationFailure(command.success ? command.data.request_id : trace, trace, 'PLATFORM_UNAVAILABLE', 'transport')
    },
  }
}

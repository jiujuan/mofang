import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { app, MessageChannelMain, safeStorage, utilityProcess } from 'electron'
import { attachPort, hostMessage, shutdownHost, statusRequest } from '@mofang/contracts/internal'
import type { PlatformStatus } from '@mofang/contracts/public'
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

export function startServices(profile: string) {
  const host = utilityProcess.fork(entry('platform-host'), [join(profile, 'db')], {
    serviceName: 'Mofang Platform',
  })
  let worker: Electron.UtilityProcess | undefined
  let available = true
  const connection = new AbortController()
  const exited = new Promise<void>(resolve => host.once('exit', () => resolve()))
  host.once('error', () => connection.abort())
  const pending = new Map<string, (status?: PlatformStatus) => void>()
  host.once('exit', () => {
    available = false
    connection.abort()
    for (const finish of pending.values()) finish()
    worker?.kill()
  })
  host.on('message', (raw: unknown) => {
    const parsed = hostMessage.safeParse(raw)
    if (!parsed.success) {
      // An invalid envelope cannot be correlated safely. Do not forward the payload.
      for (const finish of pending.values()) finish()
      console.error('Invalid platform response')
      return
    }
    const message = parsed.data
    if (message.kind === 'platform.status') pending.get(message.id)?.(message.status)
    if (message.kind === 'platform.status.error') pending.get(message.id)?.()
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
    worker = utilityProcess.fork(entry('worker'), [], { serviceName: 'Mofang Worker' })
    worker.on('error', () => console.error('Mofang Worker unavailable'))
    const { port1, port2 } = new MessageChannelMain()
    const init = attachPort.parse({ kind: 'attach', generation: randomUUID(), version: 1 })
    host.postMessage(init, [port1])
    worker.postMessage(init, [port2])
  }

  async function close() {
    connection.abort()
    worker?.kill()
    if (!available) return
    host.postMessage(shutdownHost.parse({ kind: 'platform.shutdown', version: 1 }))
    await Promise.race([exited, delay(3000, undefined, { ref: false })]).catch(() => {})
    if (available) host.kill()
  }

  function getStatus() {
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

  const ready = authenticate().catch((error: unknown) => {
    if (!connection.signal.aborted) {
      console.error(error instanceof LocalCredentialError ? error.message : 'Local authentication could not complete')
    }
    throw error
  })
  return { ready, close, getStatus }
}

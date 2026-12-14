import type {} from 'electron'
import { createHash, createPublicKey, randomUUID, verify } from 'node:crypto'
import { join } from 'node:path'
import { mkdirSync } from 'node:fs'
import { createLocalIdentity, createPiCatalog, createPlatform, createTaskOperations, initializePiPreset, workerUnavailable,
  type LocalProof, type LocalSession } from '@mofang/platform-core'
import { openStorage } from '@mofang/storage/sqlite'
import { attachPort, hostMessage, localProofPayload, localProofRequest, shutdownHost, workerHello } from '@mofang/contracts/internal'
import type { HostMessage } from '@mofang/contracts/internal'
import type { PlatformStatus } from '@mofang/contracts/public'
import { createDesktopDispatch } from './desktop-dispatch.js'
import { probeWorker } from './worker-probe.js'

function verifyProof(challengeId: string, proof: LocalProof) {
  try {
    const key = createPublicKey({ key: Buffer.from(proof.publicKey, 'base64'), format: 'der', type: 'spki' })
    return key.asymmetricKeyType === 'ed25519' &&
      key.export({ format: 'der', type: 'spki' }).toString('base64') === proof.publicKey &&
      verify(null, Buffer.from(localProofPayload(challengeId, proof)), key, Buffer.from(proof.signature, 'base64'))
  } catch {
    return false
  }
}

function start() {
  const dataRoot = process.argv[2]
  if (!dataRoot) throw new Error('Data directory missing')
  mkdirSync(dataRoot, { recursive: true, mode: 0o700 })
  const storage = openStorage(join(dataRoot, 'mofang.sqlite'), join(__dirname, 'migrations'))
  process.once('exit', storage.close)
  const identity = createLocalIdentity({
    read: storage.identity, transaction: storage.transaction, clock: Date.now, newId: randomUUID, verify: verifyProof,
  })
  let worker: PlatformStatus['worker'] = 'starting'
  let workerPort: Electron.MessagePortMain | undefined
  let workerGeneration: string | undefined
  let session: LocalSession | null = null
  const services = {
    transaction: storage.transaction, clock: Date.now, newId: randomUUID,
    hash: (content: string) => createHash('sha256').update(content).digest('hex'),
  }
  const platform = createPlatform({ isInitialized: storage.isInitialized, workerState: () => worker }, services)
  const catalog = createPiCatalog({
    ...services, probe: () => workerPort && workerGeneration && worker === 'ready'
      ? probeWorker(workerPort, workerGeneration) : Promise.resolve(workerUnavailable),
  })
  const tasks = createTaskOperations({ ...services, catalog })
  const dispatch = createDesktopDispatch(platform, identity.authorize, randomUUID, catalog, tasks)
  const installation = identity.prepare()
  const generation = randomUUID()
  let challengeId: string | undefined = generation

  const send = (message: HostMessage) => process.parentPort.postMessage(hostMessage.parse(message))
  process.parentPort.on('message', ({ data, ports }) => {
    if (ports.length === 0 && shutdownHost.safeParse(data).success) {
      workerPort?.close()
      storage.close()
      process.exit(0)
    }

    const proof = localProofRequest.safeParse(data)
    if (ports.length === 0 && proof.success) {
      const id = challengeId
      challengeId = undefined
      if (id && id === proof.data.id && installation) {
        try {
          const authenticated = identity.authenticate(id, proof.data.proof)
          if (authenticated) {
            // The built-in publication is owned by the provisioned local administrator.
            if (identity.authorize(authenticated, 'Admin')) initializePiPreset(services, authenticated)
            session = authenticated
          }
        } catch {
          console.error('Local identity transaction failed')
        }
      }
      send({ kind: 'local.verified', version: 1, id: proof.data.id, accepted: Boolean(id && session) })
      return
    }

    if (ports.length === 0) {
      const reply = dispatch(data, session, generation)
      if (reply) {
        void reply.then(response => process.parentPort.postMessage(response))
        return
      }
    }

    const init = attachPort.safeParse(data)
    const port = ports[0]
    if (!session || workerPort || !init.success || ports.length !== 1 || !port) {
      for (const handle of ports) handle.close()
      console.error('Invalid platform bootstrap message')
      return
    }
    workerPort = port
    workerGeneration = init.data.generation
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
      workerPort = undefined
      workerGeneration = undefined
      worker = 'offline'
    })
    port.start()
  })
  send({ kind: 'local.challenge', version: 1, id: challengeId, installation })
}

try {
  start()
} catch {
  console.error('Platform storage startup failed')
  process.exit(1)
}

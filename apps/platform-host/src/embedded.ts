import type {} from 'electron'
import { createHash, createPublicKey, randomUUID, verify } from 'node:crypto'
import { join } from 'node:path'
import { mkdirSync } from 'node:fs'
import { createApprovalOperations, createExecutionControl, createInputOperations, createLocalIdentity,
  createPiCatalog, createPlatform, createResultDelivery, createTaskOperations, createTaskQueue,
  createToolCatalogOperations, initializeCodexPreset, initializePiPreset, initializeToolCatalog,
  workerUnavailable, type LocalProof, type LocalSession } from '@mofang/platform-core'
import { openStorage } from '@mofang/storage/sqlite'
import { attachPort, hostMessage, hostSessionEvent, localProofPayload, localProofRequest, shutdownHost, workerHello } from '@mofang/contracts/internal'
import type { HostMessage } from '@mofang/contracts/internal'
import type { PlatformStatus } from '@mofang/contracts/public'
import { createDesktopDispatch } from './desktop-dispatch.js'
import { probeWorker, requestWorker } from './worker-probe.js'
import { stageCandidate } from './stage-candidate.js'
import { createResultFiles } from './result-files.js'
import { createArtifactTickets } from './artifact-tickets.js'
import { createInputObjects } from './input-objects.js'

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
  const storage = openStorage(join(dataRoot, 'mofang.sqlite'), join(__dirname, 'migrations'), {
    onSessionChanged(sessionId) {
      try {
        process.parentPort.postMessage(hostSessionEvent.parse({ kind: 'host.session_changed', version: 1, session_id: sessionId }))
      } catch {
        // A closed or unavailable parent port only loses a push hint; clients fall back to polling.
      }
    },
  })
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
  // Injectable host option: callers can disable background dispatch (e.g. deterministic desktop smoke runs).
  const dispatchEnabled = process.env.MOFANG_PLATFORM_DISPATCH !== 'disabled'
  const execution = createExecutionControl({
    ...services, queue: createTaskQueue({ ...services, catalog }),
    connection() {
      const port = workerPort
      const generation = workerGeneration
      if (!port || !generation || worker !== 'ready') return
      return {
        generation, isCurrent: () => workerPort === port && worker === 'ready',
        send: command => port.postMessage(command), inspect: command => requestWorker(port, command, 2000),
      }
    },
    stage: (id, body, digest) => stageCandidate(dataRoot, id, body, digest),
  })
  const tasks = createTaskOperations({ ...services, catalog, execution })
  const delivery = createResultDelivery({ ...services, files: createResultFiles(dataRoot, join(dataRoot, '..', 'artifacts')) })
  const inputs = createInputOperations({
    ...services,
    objects: createInputObjects(join(dataRoot, 'inputs')),
    hashBytes: bytes => createHash('sha256').update(bytes).digest('hex'),
  })
  const tools = createToolCatalogOperations(services)
  const approvals = createApprovalOperations({
    ...services, resolveApproval: (approvalId, decision, reason) => execution.resolveApproval(approvalId, decision, reason),
  })
  const tickets = createArtifactTickets(delivery, Date.now, randomUUID)
  const dispatch = createDesktopDispatch(platform, identity.authorize, randomUUID, catalog, tasks, true,
    { delivery, tickets }, inputs, tools, approvals)
  const installation = identity.prepare()
  const generation = randomUUID()
  let challengeId: string | undefined = generation
  let shutdownDeadline: number | undefined
  let nextInputCleanup = 0
  const timer = setInterval(() => {
    if (session) {
      try { delivery.finishPending() } catch { console.error('Platform could not commit the file delivery') }
      if (Date.now() >= nextInputCleanup) {
        nextInputCleanup = Date.now() + 60_000
        try { inputs.cleanupInputs() } catch { console.error('Platform could not purge expired inputs') }
      }
      if (dispatchEnabled) void execution.tick(session).catch(() => console.error('Platform execution tick failed'))
    }
    if (shutdownDeadline !== undefined && (!execution.hasActiveRun || Date.now() >= shutdownDeadline)) {
      clearInterval(timer)
      workerPort?.close()
      storage.close()
      process.exit(0)
    }
  }, 250)

  const send = (message: HostMessage) => process.parentPort.postMessage(hostMessage.parse(message))
  process.parentPort.on('message', ({ data, ports }) => {
    if (ports.length === 0 && shutdownHost.safeParse(data).success) {
      execution.beginShutdown()
      shutdownDeadline ??= Date.now() + 8500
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
      port.on('message', ({ data }) => {
        try { execution.receive(data) } catch { console.error('Platform execution evidence could not be committed') }
      })
    })
    port.on('close', () => {
      workerPort = undefined
      workerGeneration = undefined
      worker = 'offline'
      execution.disconnect()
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

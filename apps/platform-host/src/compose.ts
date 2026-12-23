// Composition root for the platform host: wires storage, domain services, dispatch and the worker link.
// It reads no process globals (argv, env, parentPort); subprocess wiring lives in embedded.ts.
import { createHash, createPublicKey, randomUUID, verify } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import {
  createApprovalOperations, createArtifactTickets, createDirectoryGrants, createDirectorySelection, createExecutionControl, createInputOperations,
  createLocalIdentity, createPiCatalog, createPlatform, createResultDelivery, createRuntimeOverview, createTaskOperations, createTaskQueue,
  createToolCatalogOperations, createWorkbenchOverview, createWorkspaceBindingCheck, createWorkspaceChangeSealing,
  type ArtifactTicketEntry, type DirectoryHostPort, type ExecutionWorkspaceProvider, type GitWorkspaceHost,
  type LocalProof, type ResultFileStore, type SlotLimits, type WorkspaceChangeFiles, type WorkspaceLimits,
} from '@mofang/platform-core'
import { localProofPayload } from '@mofang/contracts/internal'
import {
  createArtifactTicketStore, createInputObjects, createNodeGitWorkspaceHost, createNodeWorkspaceChangeFiles,
  createNodeWorkspaceProvider, createResultFiles, stageCandidate,
} from '@mofang/storage/files'
import { openStorage } from '@mofang/storage/sqlite'
import { createDesktopDispatch } from './desktop-dispatch.js'
import { createDispatchWakeup } from './lifecycle/dispatch-wakeup.js'
import { createWorkerLink, type WorkerLink, type WorkerLinkHooks } from './transports/worker/index.js'

export interface HostComposeOptions {
  dataRoot: string
  migrationsDir: string
  dispatchEnabled: boolean
  clock?: () => number
  newId?: () => string
  hash?: (content: string) => string
  verifyProof?: (challengeId: string, proof: LocalProof) => boolean
  onSessionChanged?: (sessionId: string) => void
  /** Bound slot capacities for the execution scheduler. */
  limits?: SlotLimits
  /** Approval lifetime override; execution control falls back to the contract default. */
  approvalTtlMs?: number
  /** Replace the result file store (e.g. a fault-injecting test double). */
  files?: ResultFileStore
  /** Replace candidate staging so tests can simulate storage failures. */
  stage?: (id: string, body: string, digest: string) => void
  /** Override the worker link (e.g. deterministic tests); the override must consume the provided hooks. */
  worker?: (hooks: WorkerLinkHooks) => WorkerLink
  /** Host-side directory probe and default ensure; the desktop process installs the real implementation. */
  directoryHost?: DirectoryHostPort
  /** Short-lived opaque browser directory handle lifetime; defaults to five minutes. */
  directoryHandleTtlMs?: number
  /** Current device identity for per-device directory bindings; defaults to the local device id. */
  deviceId?: () => string
  /** Replace the task copy provider (e.g. a fault-injecting test double). */
  workspaceProvider?: ExecutionWorkspaceProvider
  /** Restricted Git host for worktree task copies; defaults to the Node adapter, disabled in tests by omission. */
  gitWorkspaceHost?: GitWorkspaceHost
  /** Enables controlled workspace writes only for verified engine/OS combinations; defaults to off. */
  workspaceWriteEnabled?: boolean
  /** Retention window for settled task copies and platform-owned runtime directories. */
  workspaceRetentionMs?: number
  /** Copy limits applied when seeding task copies and turn baselines. */
  workspaceLimits?: Partial<WorkspaceLimits>
  /** Replace sealed-change file I/O (e.g. fault injection in tests). */
  workspaceChangeFiles?: WorkspaceChangeFiles
}

function defaultVerifyProof(challengeId: string, proof: LocalProof) {
  try {
    const key = createPublicKey({ key: Buffer.from(proof.publicKey, 'base64'), format: 'der', type: 'spki' })
    return key.asymmetricKeyType === 'ed25519' &&
      key.export({ format: 'der', type: 'spki' }).toString('base64') === proof.publicKey &&
      verify(null, Buffer.from(localProofPayload(challengeId, proof)), key, Buffer.from(proof.signature, 'base64'))
  } catch {
    return false
  }
}

export interface ComposedHost {
  dataRoot: string
  dispatchEnabled: boolean
  storage: ReturnType<typeof openStorage>
  services: {
    transaction: ReturnType<typeof openStorage>['transaction']
    clock: () => number
    newId: () => string
    hash: (content: string) => string
  }
  identity: ReturnType<typeof createLocalIdentity>
  installation: ReturnType<ReturnType<typeof createLocalIdentity>['prepare']>
  worker: WorkerLink
  platform: ReturnType<typeof createPlatform>
  catalog: ReturnType<typeof createPiCatalog>
  runtime: ReturnType<typeof createRuntimeOverview>
  workbench: ReturnType<typeof createWorkbenchOverview>
  queue: ReturnType<typeof createTaskQueue>
  execution: ReturnType<typeof createExecutionControl>
  tasks: ReturnType<typeof createTaskOperations>
  delivery: ReturnType<typeof createResultDelivery>
  inputs: ReturnType<typeof createInputOperations>
  objects: ReturnType<typeof createInputObjects>
  grants: ReturnType<typeof createDirectoryGrants>
  directorySelection: ReturnType<typeof createDirectorySelection>
  tools: ReturnType<typeof createToolCatalogOperations>
  approvals: ReturnType<typeof createApprovalOperations>
  tickets: ReturnType<typeof createArtifactTickets>
  dispatch: ReturnType<typeof createDesktopDispatch>
  wakeup: ReturnType<typeof createDispatchWakeup>
  workspaceProvider: ExecutionWorkspaceProvider
  workspaceChangeFiles: WorkspaceChangeFiles
}

export function composeHost(options: HostComposeOptions): ComposedHost {
  const { dataRoot, migrationsDir } = options
  mkdirSync(dataRoot, { recursive: true, mode: 0o700 })
  const clock = options.clock ?? Date.now
  const newId = options.newId ?? randomUUID
  const hash = options.hash ?? ((content: string) => createHash('sha256').update(content).digest('hex'))
  const wakeup = createDispatchWakeup(() => console.error('Platform execution tick failed'))
  const storage = openStorage(join(dataRoot, 'mofang.sqlite'), migrationsDir, {
    ...(options.onSessionChanged ? { onSessionChanged: options.onSessionChanged } : {}),
    onDispatchWake: wakeup.wake,
  })
  const services = { transaction: storage.transaction, clock, newId, hash }
  const workspaceChangeFiles = options.workspaceChangeFiles ?? createNodeWorkspaceChangeFiles({
    root: join(dataRoot, 'workspaces'),
  })
  const writerId = newId()
  const workspaceServices = {
    ...services,
    workspaceChangeFiles,
    writerId: () => writerId,
    ...(options.directoryHost ? { directoryHost: options.directoryHost } : {}),
    ...(options.deviceId ? { deviceId: options.deviceId } : {}),
  }
  const identity = createLocalIdentity({
    ...services, read: storage.identity, verify: options.verifyProof ?? defaultVerifyProof,
  })
  const runtime: { execution?: ReturnType<typeof createExecutionControl> } = {}
  const worker = (options.worker ?? createWorkerLink)({
    onEvidence: data => {
      try {
        runtime.execution?.receive(data)
      } catch {
        console.error('Platform execution evidence could not be committed')
      }
    },
    onDisconnect: () => { runtime.execution?.disconnect() },
  })
  const platform = createPlatform({
    isInitialized: storage.isInitialized, workerState: () => worker.status(),
  }, workspaceServices)
  const catalog = createPiCatalog({ ...services, probe: () => worker.probe() })
  const runtimeOverview = createRuntimeOverview({ ...services, probe: () => worker.probe() })
  const workbenchOverview = createWorkbenchOverview({
    ...services, ...(options.deviceId ? { deviceId: options.deviceId } : {}),
    runtimeOverview: session => runtimeOverview.overview(session, {}),
  })
  const objects = createInputObjects(join(dataRoot, 'inputs'))
  const workspaceProvider = options.workspaceProvider ?? createNodeWorkspaceProvider({
    root: join(dataRoot, 'workspaces'),
    readInput: (objectRef, sha256, sizeBytes) => objects.read(objectRef, sha256, sizeBytes),
    git: options.gitWorkspaceHost ?? createNodeGitWorkspaceHost({
      hooksDir: join(dataRoot, 'git', 'empty-hooks'),
    }),
    ...(options.workspaceLimits ? { limits: options.workspaceLimits } : {}),
  })
  const workspaceBinding = createWorkspaceBindingCheck(workspaceServices)
  const queue = createTaskQueue({
    ...services, catalog,
    workspaceBinding, workspaceProvider,
    ...(options.deviceId ? { deviceId: options.deviceId } : {}),
    ...(options.limits ? { limits: options.limits } : {}),
    ...(options.workspaceWriteEnabled ? { workspaceWriteEnabled: true } : {}),
    ...(options.workspaceLimits ? { workspaceLimits: options.workspaceLimits } : {}),
  })
  const stage = options.stage ?? ((id: string, body: string, digest: string) => stageCandidate(dataRoot, id, body, digest))
  const workspaceChangeSealing = createWorkspaceChangeSealing(workspaceServices)
  const execution = createExecutionControl({
    ...services,
    queue,
    connection: () => worker.connection(),
    stage,
    workspaceProvider,
    workspaceChangeSealing,
    ...(options.approvalTtlMs === undefined ? {} : { approvalTtlMs: options.approvalTtlMs }),
    ...(options.workspaceRetentionMs === undefined ? {} : { workspaceRetentionMs: options.workspaceRetentionMs }),
  })
  runtime.execution = execution
  const tasks = createTaskOperations({ ...workspaceServices, catalog, execution })
  const delivery = createResultDelivery({
    ...services, files: options.files ?? createResultFiles(dataRoot, join(dataRoot, '..', 'artifacts')),
  })
  const grants = createDirectoryGrants(workspaceServices)
  const directorySelection = createDirectorySelection({
    ...workspaceServices,
    ...(options.directoryHandleTtlMs === undefined ? {} : { handleTtlMs: options.directoryHandleTtlMs }),
  })
  const inputs = createInputOperations({
    ...services,
    objects,
    hashBytes: bytes => createHash('sha256').update(bytes).digest('hex'),
  })
  const tools = createToolCatalogOperations(services)
  const approvals = createApprovalOperations({
    ...services,
    resolveApproval: (approvalId, decision, reason) => execution.resolveApproval(approvalId, decision, reason),
  })
  const tickets = createArtifactTickets(delivery, {
    clock, newId, store: createArtifactTicketStore<ArtifactTicketEntry>(),
  })
  const dispatch = createDesktopDispatch({
    platform, authorize: identity.authorize, newId,
    catalog, tasks, artifacts: { delivery, tickets }, inputs, grants, directories: directorySelection, tools, approvals,
    runtime: runtimeOverview,
    workbench: workbenchOverview,
  })
  const installation = identity.prepare()

  return {
    dataRoot,
    dispatchEnabled: options.dispatchEnabled,
    storage,
    services,
    identity,
    installation,
    worker,
    platform,
    catalog,
    runtime: runtimeOverview,
    workbench: workbenchOverview,
    queue,
    execution,
    tasks,
    delivery,
    inputs,
    objects,
    grants,
    directorySelection,
    tools,
    approvals,
    tickets,
    dispatch,
    wakeup,
    workspaceProvider,
    workspaceChangeFiles,
  }
}

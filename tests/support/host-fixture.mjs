// Shared host fixture for integration tests: reuses the production composition root.
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, URL } from 'node:url'
import { createDesktopDispatch } from '@mofang/platform-host/desktop-dispatch'
import { composeHost } from '@mofang/platform-host/compose'
import {
  initializeCodexPreset, initializePiPreset, initializeToolCatalog,
} from '@mofang/platform-core'

export const migrationsDir = fileURLToPath(new URL('../../packages/storage/src/sqlite/migrations/', import.meta.url))
const requireStorage = createRequire(new URL('../../packages/storage/package.json', import.meta.url))
const Database = requireStorage('better-sqlite3')

const defaultRoute = 'agnes-cn/agnes-2.5-flash'
const defaultProbe = {
  runtime: { status: 'ready', version: '1.10.0' },
  gateway: { status: 'ready', routes: [{ route: defaultRoute, routing: 'exact' }] },
}

function createMemoryWorker(state, hooks) {
  return {
    status: () => 'ready',
    attached: () => state.connected,
    attach() {},
    async probe() {
      state.probeCalls += 1
      const value = state.probe
      return typeof value === 'function' ? await value() : value
    },
    connection() {
      if (!state.connected) return undefined
      const generation = state.generation
      return {
        generation,
        isCurrent: () => state.connected && state.generation === generation,
        send(command) {
          state.outgoing.push(command)
          const handler = state.onCommand
          if (!handler) return
          void Promise.resolve(handler(command)).then(response => {
            if (response) hooks.onEvidence(response)
          }).catch(() => {})
        },
        async inspect(command) {
          if (state.recordInspect) state.outgoing.push(command)
          if (state.inspectState !== undefined) {
            return {
              kind: 'worker.response', version: 1, generation: command.generation,
              command_id: command.command_id, command: 'inspect', execution_id: command.execution_id,
              revision: command.revision, ok: true, run: state.inspectState,
            }
          }
          return state.inspect ? state.inspect(command) : undefined
        },
      }
    },
    close() {},
  }
}

export async function createHostFixture(t, options = {}) {
  const root = await mkdtemp(join(tmpdir(), options.prefix ?? 'mofang-host-'))
  const profile = join(root, 'profile')
  const dataRoot = join(profile, 'db')
  const objectRoot = join(profile, 'artifacts')
  const dbFile = join(dataRoot, 'mofang.sqlite')
  await mkdir(dataRoot, { recursive: true })

  let time = options.start ?? Date.UTC(2026, 11, 15)
  const clock = () => time
  const hash = content => createHash('sha256').update(content).digest('hex')
  const outgoing = []
  const hosts = []
  const handles = []
  const beforeCleanup = []
  const proof = {
    instanceId: '', credentialRef: randomUUID(), publicKey: 'P'.repeat(60), signature: '', pending: true,
  }
  const state = {
    connected: true,
    generation: randomUUID(),
    probe: options.probe ?? defaultProbe,
    probeCalls: 0,
    outgoing,
    onCommand: undefined,
    inspect: undefined,
    inspectState: undefined,
    recordInspect: options.recordInspect ?? false,
  }

  function sql(run) {
    const db = new Database(dbFile)
    db.pragma('foreign_keys = ON')
    try {
      return run(db)
    } finally {
      db.close()
    }
  }

  function open(openOptions = {}) {
    const workspaceProvider = openOptions.workspaceProvider ?? options.workspaceProvider
    const workspaceLimits = openOptions.workspaceLimits ?? options.workspaceLimits
    const workspaceRetentionMs = openOptions.workspaceRetentionMs ?? options.workspaceRetentionMs
    const workspaceWriteEnabled = openOptions.workspaceWriteEnabled ?? options.workspaceWriteEnabled
    const workspaceChangeFiles = openOptions.workspaceChangeFiles ?? options.workspaceChangeFiles
    const host = composeHost({
      dataRoot,
      migrationsDir,
      dispatchEnabled: true,
      clock,
      newId: randomUUID,
      hash,
      verifyProof: () => true,
      worker: openOptions.worker ?? (hooks => createMemoryWorker(state, hooks)),
      ...(openOptions.limits ? { limits: openOptions.limits } : {}),
      ...(openOptions.approvalTtlMs === undefined ? {} : { approvalTtlMs: openOptions.approvalTtlMs }),
      ...(openOptions.files ? { files: openOptions.files } : {}),
      ...(openOptions.stage ? { stage: openOptions.stage } : {}),
      ...(openOptions.onSessionChanged ? { onSessionChanged: openOptions.onSessionChanged } : {}),
      ...(openOptions.directoryHost ?? options.directoryHost
        ? { directoryHost: openOptions.directoryHost ?? options.directoryHost } : {}),
      deviceId: openOptions.deviceId ?? options.deviceId,
      ...(workspaceProvider ? { workspaceProvider } : {}),
      ...(workspaceLimits ? { workspaceLimits } : {}),
      ...(workspaceRetentionMs === undefined ? {} : { workspaceRetentionMs }),
      ...(workspaceWriteEnabled ? { workspaceWriteEnabled: true } : {}),
      ...(workspaceChangeFiles ? { workspaceChangeFiles } : {}),
    })
    hosts.push(host)
    let closed = false
    const close = () => {
      if (closed) return
      closed = true
      host.storage.close()
    }
    proof.instanceId = host.installation.instanceId
    const session = host.identity.authenticate(randomUUID(), proof)
    assert.ok(session)

    const role = openOptions.role ?? options.role
    if (role) {
      const account = host.storage.identity.account()
      if (account && account.activeRole !== role) {
        host.storage.transaction(tx => tx.identity.switchActiveRole({
          actorId: session.actorId, role, expectedRevision: account.revision,
        }))
      }
    }

    const presets = openOptions.presets ?? options.presets ?? ['pi']
    let piVersion
    let codexVersion
    let tools
    if (presets.includes('pi')) piVersion = initializePiPreset(host.services, session, openOptions.piPolicy)
    if (presets.includes('tools')) tools = initializeToolCatalog(host.services, session)
    if (presets.includes('codex')) codexVersion = initializeCodexPreset(host.services, session)

    state.onCommand = openOptions.onCommand
    state.inspect = openOptions.inspect
    state.recordInspect = openOptions.recordInspect ?? options.recordInspect ?? false

    const dispatch = openOptions.withTasks === false
      ? createDesktopDispatch({ platform: host.platform, authorize: host.identity.authorize, newId: randomUUID })
      : host.dispatch
    const generation = randomUUID()
    const call = async (operation, input, attempt = {}, actor = session) => (await dispatch({
      kind: 'desktop.request', version: 1, id: randomUUID(), generation,
      request_id: randomUUID(), operation, input, ...attempt,
    }, actor, generation)).response

    return {
      ...host,
      dispatch,
      session,
      workspace: host.storage.workspaces.findDefault(session.actorId).id,
      task: host.tasks,
      api: host.tasks,
      call,
      sql,
      hash,
      now: () => time,
      publish: policy => initializePiPreset(host.services, session, policy),
      authenticate: () => host.identity.authenticate(randomUUID(), proof),
      otherSession: () => host.identity.authenticate(randomUUID(), proof),
      advance: () => host.execution.tick(session),
      piVersion,
      codexVersion,
      toolCatalog: tools,
      close,
    }
  }

  const env = {
    root, profile, dir: dataRoot, dataRoot, dbRoot: dataRoot,     filename: dbFile, dbFile, objectRoot,
    migrations: migrationsDir, hash, outgoing, starts: outgoing, proof, sql, open,
    beforeCleanup,
    now: () => time,
    advance: ms => { time += ms },
    elapse: ms => { time += ms },
    probes: () => state.probeCalls,
    lookups: () => state.probeCalls,
    setProbe(value) { state.probe = value },
    useProbe(fn) { state.probe = fn },
    connect() {
      state.connected = true
      state.generation = randomUUID()
    },
    disconnect() { state.connected = false },
    inspection(value) { state.inspectState = value },
    inspect() {
      const db = new Database(dbFile)
      db.pragma('foreign_keys = ON')
      handles.push(db)
      return db
    },
  }

  t.after(async () => {
    for (const cleanup of beforeCleanup.reverse()) {
      try { await cleanup() } catch (error) { void error }
    }
    for (const db of handles) {
      try { db.close() } catch (error) { void error }
    }
    for (const host of hosts.reverse()) {
      try { host.storage.close() } catch (error) { void error }
    }
    await rm(root, { recursive: true, force: true })
  })

  if (options.prepare) await options.prepare(env)
  return env
}

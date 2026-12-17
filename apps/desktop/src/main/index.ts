// Desktop main process: window lifecycle, safe IPC forwarding and smoke verification.
import { app, BrowserWindow, clipboard, dialog, ipcMain } from 'electron'
import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { commandMetadataSchema, operationFailure } from '@mofang/contracts/public'
import { desktopFileOperations, desktopOperations, desktopUploadOperation, operationChannel, sessionChangedChannel } from '../bridge/public-api.js'
import { createArtifactAccess } from './artifact-access.js'
import { createInputUploadAccess } from './input-upload.js'
import { startServices } from './processes.js'
import { isTrustedFrame } from './trusted-frame.js'
import { checkWorkbench, checkWorkbenchRestart, workbenchSmokeFixture } from './workbench-smoke.js'
import { checkTaskWorkbench, checkTaskWorkbenchRestart, taskSmokeFixture } from './task-smoke.js'
import { startTaskSmokeGateway } from './task-smoke-gateway.js'

const smoke = process.argv.includes('--mofang-smoke')
const taskSmoke = smoke && !app.isPackaged && process.argv.includes('--mofang-smoke-tasks')
const taskSmokeRestart = smoke && !app.isPackaged && process.argv.includes('--mofang-smoke-tasks-reopen')
const development = !app.isPackaged && process.argv.includes('--mofang-dev')
// Windows groups taskbar buttons by AppUserModelID; keep the packaged exe icon and the window icon in sync.
app.setAppUserModelId('com.mofang.desktop')
const icon = app.isPackaged
  ? join(__dirname, '../renderer/mofang.ico')
  : join(__dirname, '../../src/renderer/public/mofang.ico')
const page = development
  ? 'http://127.0.0.1:5173/'
  : pathToFileURL(join(__dirname, '../renderer/index.html')).href

async function launch(profile: string) {
  mkdirSync(join(profile, 'artifacts'), { recursive: true, mode: 0o700 })
  const gateway = taskSmoke ? await startTaskSmokeGateway() : undefined
  const services = startServices(profile, gateway?.origin)
  const { ready, close } = services
  let stopping: Promise<void> | undefined
  let stopped = false
  const stop = () => stopping ??= close().finally(() => { gateway?.close(); stopped = true })
  app.on('before-quit', event => {
    if (stopped) return
    event.preventDefault()
    void stop().then(() => app.quit(), () => app.exit(1))
  })
  try {
    await ready
    if (!stopping) await openWindow(services, profile, gateway)
  } catch {
    await stop()
    throw new Error('Mofang desktop startup failed')
  }
}

async function openWindow({ invoke, terminateHostForSmoke, subscribeSessionChanges }: ReturnType<typeof startServices>, profile: string,
  gateway?: Awaited<ReturnType<typeof startTaskSmokeGateway>>,
) {
  const workbenchSmoke = smoke && process.argv.includes('--mofang-smoke-workbench')
  const workbenchRestart = smoke && process.argv.find(arg => arg.startsWith('--mofang-smoke-workbench-reopen='))?.split('=')[1]
  const fixture = workbenchSmoke ? workbenchSmokeFixture(invoke) : undefined
  const taskFixture = gateway ? taskSmokeFixture(invoke, profile) : undefined
  const window = new BrowserWindow({
    title: 'Mofang', icon, width: 1152, height: 760, minWidth: 760, minHeight: 540,
    show: !smoke, autoHideMenuBar: true, useContentSize: true,
    webPreferences: {
      preload: join(__dirname, '../preload/index.cjs'),
      sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true,
      backgroundThrottling: !workbenchSmoke && !taskSmoke,
    },
  })
  const contents = window.webContents
  const stopSessionHints = subscribeSessionChanges(sessionId => {
    if (!contents.isDestroyed()) contents.send(sessionChangedChannel, sessionId)
  })
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
  contents.on('will-navigate', (event, url) => {
    if (development && new URL(url).origin === new URL(page).origin) return
    event.preventDefault()
  })
  contents.session.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false))
  const windowLifetime = new AbortController()
  let documentId = randomUUID()
  contents.on('did-start-navigation', () => { documentId = randomUUID() })
  const channels = Object.values(desktopOperations).map(operation => {
    const channel = operationChannel(operation.name)
    ipcMain.handle(channel, (event, input: unknown, metadata: unknown) => {
      if (isTrustedFrame(event, contents, page)) return (fixture?.invoke ?? taskFixture?.invoke ?? invoke)(operation, input, metadata, windowLifetime.signal)
      const trace = randomUUID()
      const request = commandMetadataSchema.safeParse(metadata)
      return operationFailure(request.success ? request.data.request_id : trace, trace, 'ACCESS_DENIED', 'transport')
    })
    return channel
  })
  const artifactAccess = createArtifactAccess({
    invoke, profile, writeClipboard: taskFixture?.writeClipboard ?? (text => clipboard.writeText(text)), async chooseDestination() {
      if (taskFixture) return taskFixture.chooseDestination()
      const selection = await dialog.showSaveDialog(window, {
        defaultPath: 'result.md', filters: [{ name: 'Markdown', extensions: ['md'] }],
      })
      return selection.canceled ? undefined : selection.filePath
    },
  })
  const uploadAccess = createInputUploadAccess({
    invoke: fixture?.invoke ?? taskFixture?.invoke ?? invoke,
    async chooseFiles() {
      if (taskFixture) return taskFixture.chooseUploadFiles()
      const selection = await dialog.showOpenDialog(window, {
        title: '选择附件',
        properties: ['openFile', 'multiSelections', 'dontAddToRecent'],
        filters: [{ name: '受控资料', extensions: ['csv', 'tsv', 'txt', 'md', 'json', 'pdf'] }],
      })
      return selection.canceled ? [] : selection.filePaths
    },
  })
  const uploadChannel = operationChannel(desktopUploadOperation.name)
  channels.push(uploadChannel)
  ipcMain.handle(uploadChannel, (event, input: unknown) => {
    const windowId = documentId
    return uploadAccess(input, {
      signal: windowLifetime.signal,
      isCurrent: () => documentId === windowId && isTrustedFrame(event, contents, page),
    })
  })
  for (const key of Object.keys(desktopFileOperations) as Array<keyof typeof desktopFileOperations>) {
    const channel = operationChannel(desktopFileOperations[key].name)
    channels.push(channel)
    ipcMain.handle(channel, (event, input: unknown) => {
      const windowId = documentId
      return artifactAccess(key, input, {
        windowId, signal: windowLifetime.signal,
        isCurrent: () => documentId === windowId && isTrustedFrame(event, contents, page),
      })
    })
  }
  const focus = () => {
    if (window.isMinimized()) window.restore()
    window.focus()
  }
  app.on('second-instance', focus)
  contents.once('destroyed', () => {
    windowLifetime.abort()
    stopSessionHints()
    for (const channel of channels) ipcMain.removeHandler(channel)
    app.removeListener('second-instance', focus)
  })
  await window.loadURL(page)
  if (fixture || workbenchRestart || taskFixture || taskSmokeRestart) {
    try {
      if (fixture) {
        contents.debugger.attach()
        await checkWorkbench(window, fixture)
      } else if (workbenchRestart) await checkWorkbenchRestart(window, workbenchRestart)
      else if (taskFixture && gateway) {
        contents.debugger.attach()
        await checkTaskWorkbench(window, taskFixture, gateway)
      } else await checkTaskWorkbenchRestart(window)
    } catch (error) {
      console.error(error)
      throw error
    } finally {
      if (contents.debugger.isAttached()) contents.debugger.detach()
    }
    app.quit()
    return
  }
  if (smoke) {
    const artifactTask = process.argv.find(arg => arg.startsWith('--mofang-smoke-artifact='))?.split('=')[1]
    for (let attempt = 0; attempt < 100; attempt++) {
      if (await contents.executeJavaScript(`(async () => document.querySelector('[data-ready="true"]') !== null
        && (await window.desktop.getStatus()).data?.initialized === true)()`)) {
        if (artifactTask) {
          const ready = await contents.executeJavaScript(`(async () => {
            const listed = await window.desktop.listDeliveries({ task_id: ${JSON.stringify(artifactTask)} })
            const artifact = listed.data?.items[0]?.artifacts[0]
            if (!artifact) return false
            const preview = await window.desktop.previewArtifact({ artifact_id: artifact.artifact_id })
            const rejected = await window.desktop.previewArtifact({ artifact_id: artifact.artifact_id, path: 'forged' })
            return listed.data.task_result === 'delivered' && preview.ok && preview.data.name === 'result.md' &&
              preview.data.size_bytes === artifact.size_bytes && preview.data.text === '# Mofang 成果 🧪' &&
              preview.data.kind === 'markdown' && preview.data.limits.max_bytes === 262144 && preview.data.limits.max_lines === 2000 &&
              !rejected.ok && rejected.error.code === 'MALFORMED_REQUEST' &&
              !Object.hasOwn(preview.data, 'ticket') && !Object.hasOwn(preview.data, 'path')
          })()`)
          if (ready) {
            console.log('Mofang artifact provenance and preview IPC checked')
            app.quit()
            return
          }
          await delay(150)
          continue
        }
        await checkWorkspaceBridge(window)
        await checkCatalogBridge(window)
        const task = await checkTaskBridge(window, !process.argv.includes('--mofang-smoke-reopen'))
        await terminateHostForSmoke()
        await checkHostReconnect(window)
        if (await checkTaskBridge(window, false) !== task) throw new Error('Desktop task changed after Host reconnect')
        console.log(task ? 'Mofang task IPC accepted and cancelled' : 'Mofang task IPC checked without an available model')
        console.log('Mofang desktop ready')
        app.quit()
        return
      }
      await delay(150)
    }
    throw new Error('Desktop services were not ready within 15 seconds')
  }
}

async function checkCatalogBridge(window: BrowserWindow) {
  const evidence = await window.webContents.executeJavaScript(`(async () => {
    const api = window.desktop
    const listed = await api.listAgents({})
    const pi = listed.ok ? listed.data.items.find(item => item.agent_id === 'pi') : undefined
    const codex = listed.ok ? listed.data.items.find(item => item.agent_id === 'codex') : undefined
    if (!listed.ok || listed.data.items.length !== 2 || pi?.label !== 'Pi' || codex?.label !== 'Codex') return null
    const input = { agent_id: pi.agent_id, refresh: true }
    const [first, second, forged] = await Promise.all([
      api.getAgentRunSummary(input), api.getAgentRunSummary(input), api.getAgentRunSummary({ ...input, route: 'auto/flash' }),
    ])
    if (!first.ok || !second.ok || forged.ok || forged.error.code !== 'MALFORMED_REQUEST' ||
        JSON.stringify(first.data) !== JSON.stringify(second.data)) return null
    const summary = first.data
    if (summary.agent_version_id !== pi.agent_version_id || summary.runtime !== 'pi' ||
        summary.required_deliveries[0]?.name !== 'result.md' || summary.capabilities.allowed_tools.length !== 0 ||
        !summary.environment || !summary.providers) return null
    const allowed = ['deepseek/deepseek-flash', 'deepseek/deepseek-v4-flash', 'deepseek/deepseek-v4-pro',
      'deepseek/deepseek-v4-pro[1M]', 'agnes-cn/agnes-2.5-flash', 'agnes-cn/agnes-3.0-flash', 'agnes/agnes-3.0-flash']
    if (summary.model_candidates.some(entry => !allowed.includes(entry.selection.route))) return null
    return JSON.stringify({
      environment: summary.environment,
      models: summary.model_candidates.map(entry => ({ route: entry.selection.route, access: entry.access })),
    })
  })()`)
  if (typeof evidence !== 'string') throw new Error('Desktop Pi catalog IPC smoke failed')
  console.log('Mofang Pi catalog ' + evidence)
}

async function checkHostReconnect(window: BrowserWindow) {
  const restored = await window.webContents.executeJavaScript(`(async () => {
    const lookup = await window.desktop.lookupRequest({ operation: 'workspaces.create', idempotency_key: 'smoke-workspace' })
    const list = await window.desktop.listWorkspaces({})
    return lookup.ok && list.ok && list.data.items.length === 2 &&
      lookup.data.resource?.workspace_id === list.data.items[1].workspace_id && list.data.items[1].revision === 2
  })()`)
  if (!restored) throw new Error('Desktop smoke Host reconnect failed')
}

async function checkTaskBridge(window: BrowserWindow, acceptNew: boolean): Promise<string> {
  const result: unknown = await window.webContents.executeJavaScript(`(async () => {
    const api = window.desktop
    const spaces = await api.listWorkspaces({})
    const agents = await api.listAgents({})
    if (!spaces.ok || !agents.ok) return null
    const workspace = spaces.data.items[1]?.workspace_id
    const agent = agents.data.items.find(item => item.agent_id === 'pi') ?? agents.data.items[0]
    if (!workspace || !agent) return null
    const goal = '验证任务受理和排队取消'
    const lookup = () => api.lookupRequest({ operation: 'tasks.submit', idempotency_key: 'smoke-task' })
    const submit = (version, binding, attempt) => api.submitTask({ workspace_id: workspace, agent_id: agent.agent_id,
      expected_agent_version_id: version, model_binding_id: binding, goal, input_refs: [] },
    { request_id: attempt, idempotency_key: 'smoke-task' })
    const prior = await lookup()
    if (!prior.ok) return null

    let taskId = prior.data.resource?.task_id
    if (!taskId && ${acceptNew}) {
      const summary = await api.getAgentRunSummary({ agent_id: agent.agent_id })
      if (!summary.ok) return null
      const model = summary.data.model_candidates.find(model => model.access.state === 'available')
      if (model) {
        const accepted = await submit(summary.data.agent_version_id, model.model_binding_id, 'smoke-task-submit')
        if (accepted.ok) {
          const receipt = accepted.data
          taskId = receipt.task_id
          if (receipt.execution_state !== 'Queued' || receipt.event_cursor.sequence !== 1 || !receipt.diagnostic_id ||
              receipt.delivery_items[0]?.key !== 'result' || !receipt.delivery_items[0].required) return null
          const cancelled = await api.cancelTask({ task_id: taskId, execution_id: receipt.execution_id,
            expected_revision: receipt.revision },
            { request_id: 'smoke-task-cancel', idempotency_key: 'smoke-task-cancel' })
          if (!cancelled.ok || cancelled.data.execution_id !== receipt.execution_id || !cancelled.data.confirmed_stopped) return null
        } else if (accepted.error.code !== 'MODEL_ACCESS_RESTRICTED') return null
      }
    }

    const listed = await api.listTasks({ workspace_id: workspace })
    if (!listed.ok) return null
    if (!taskId) {
      const rejected = await submit(agent.agent_version_id, 'missing-binding', 'smoke-task-rejected')
      const missing = await api.getTask({ task_id: 'missing-task' })
      const cannotCancel = await api.cancelTask({ task_id: 'missing-task', execution_id: 'missing-execution',
        expected_revision: 1 },
        { request_id: 'smoke-task-missing', idempotency_key: 'smoke-task-missing' })
      const absent = await lookup()
      return !listed.data.items.length && !rejected.ok && rejected.error.code === 'INVALID_MODEL_BINDING' &&
        !missing.ok && missing.error.code === 'RESOURCE_NOT_FOUND' && !cannotCancel.ok &&
        cannotCancel.error.code === 'RESOURCE_NOT_FOUND' && absent.ok && absent.data.status === 'not_found' ? '' : null
    }

    const stored = await api.getTask({ task_id: taskId })
    if (!stored.ok || listed.data.items.length !== 1 || stored.data.task_id !== taskId ||
        stored.data.workspace_id !== workspace || stored.data.execution_state !== 'Cancelled' ||
        stored.data.revision !== 2 || stored.data.event_cursor.sequence !== 2 || stored.data.selected_model?.actual_route !== null) return null
    const receipt = await lookup()
    const cancelReceipt = await api.lookupRequest({ operation: 'tasks.cancel', idempotency_key: 'smoke-task-cancel' })
    const replay = await submit(stored.data.agent_version_id, stored.data.selected_model.model_binding_id, 'smoke-task-replay')
    const eventPage = await api.listSessionEvents({ session_id: stored.data.session_id })
    const missingCursor = await api.listSessionEvents({ session_id: stored.data.session_id, after_event_id: 'expired-cursor' })
    const inspected = await api.inspectTask({ task_id: taskId })
    const deliveries = await api.listDeliveries({ task_id: taskId })
    const unavailable = await api.previewArtifact({ artifact_id: 'missing-artifact' })
    const row = listed.data.items[0]
    return receipt.ok && receipt.data.resource?.task_id === taskId && cancelReceipt.ok &&
      cancelReceipt.data.resource?.task_id === taskId && replay.ok && replay.request_id === 'smoke-task-replay' &&
      replay.data.task_id === taskId && replay.data.session_id === stored.data.session_id &&
      replay.data.execution_id === stored.data.execution_id && replay.data.revision === row.revision &&
      eventPage.ok && eventPage.data.frames.length === 2 &&
      eventPage.data.high_watermark.event_id === stored.data.event_cursor.event_id &&
      missingCursor.ok && missingCursor.data.frames[0]?.kind === 'gap' &&
      inspected.ok && inspected.data.execution_state === 'Cancelled' &&
      deliveries.ok && deliveries.data.execution_id === stored.data.execution_id &&
      deliveries.data.items[0]?.artifacts.length === 0 && !unavailable.ok && unavailable.error.code === 'RESOURCE_NOT_FOUND' &&
      row.task_id === taskId && row.execution_state === 'Cancelled' ? taskId : null
  })()`)
  if (typeof result !== 'string') throw new Error('Desktop task IPC smoke failed')
  return result
}

async function checkWorkspaceBridge(window: BrowserWindow) {
  const ok = await window.webContents.executeJavaScript(`(async () => {
    const api = window.desktop
    const capabilities = await api.getCapabilities()
    if (!capabilities.ok || !capabilities.data.model_binding_selection || capabilities.data.event_versions[0] !== 1) return false
    const create = metadata => api.createWorkspace({ name: '  冒烟空间  ' }, metadata)
    const [created, replay] = await Promise.all([
      create({ request_id: 'smoke-create-1', idempotency_key: 'smoke-workspace' }),
      create({ request_id: 'smoke-create-2', idempotency_key: 'smoke-workspace' }),
    ])
    if (!created.ok || !replay.ok || created.request_id !== 'smoke-create-1' ||
        replay.request_id !== 'smoke-create-2' || created.data.workspace_id !== replay.data.workspace_id) return false
    const id = created.data.workspace_id
    const renamed = await api.renameWorkspace({ workspace_id: id, name: '重启核对', expected_revision: 1 },
      { request_id: 'smoke-rename', idempotency_key: 'smoke-rename' })
    if (!renamed.ok || renamed.data.workspace_id !== id || renamed.data.revision !== 2) return false
    const receipt = await api.lookupRequest({ operation: 'workspaces.create', idempotency_key: 'smoke-workspace' })
    const listed = await api.listWorkspaces({})
    const forged = await api.createWorkspace({ name: '越权空间', owner_id: 'other' },
      { request_id: 'smoke-forged', idempotency_key: 'smoke-forged' })
    return receipt.ok && receipt.data.resource?.workspace_id === id && listed.ok &&
      listed.data.items.length === 2 && listed.data.items[0].is_default &&
      listed.data.items[1].workspace_id === id && listed.data.items[1].name === '重启核对' &&
      listed.data.items[1].revision === 2 && !forged.ok && forged.error.code === 'MALFORMED_REQUEST'
  })()`)
  if (!ok) throw new Error('Desktop workspace IPC smoke failed')

  const otherWindow = new BrowserWindow({ show: false, webPreferences: {
    preload: join(__dirname, '../preload/index.cjs'), sandbox: true, contextIsolation: true,
  } })
  try {
    await otherWindow.loadURL(page)
    const denied = await otherWindow.webContents.executeJavaScript(`(async () => {
      const results = await Promise.all([window.desktop.listWorkspaces({}), window.desktop.listAgents({}),
        window.desktop.getAgentRunSummary({ agent_id: 'pi' }), window.desktop.listTasks({ workspace_id: 'space' }),
        window.desktop.listRecentTasks({}),
        window.desktop.inspectTask({ task_id: 'other' }), window.desktop.listSessionEvents({ session_id: 'other' }),
        window.desktop.previewArtifact({ artifact_id: 'other' }), window.desktop.saveArtifactAs({ artifact_id: 'other' })])
      return results.every(result => !result.ok && result.error.code === 'ACCESS_DENIED')
    })()`)
    if (!denied) throw new Error('Untrusted desktop window could access IPC')
  } finally {
    otherWindow.destroy()
  }
}

function configureProfile() {
  const smokePrefix = '--mofang-smoke-profile='
  const smokeProfile = process.argv.find(arg => arg.startsWith(smokePrefix))?.slice(smokePrefix.length)
  if (smoke && (!smokeProfile || !isAbsolute(smokeProfile))) throw new Error('Desktop smoke profile missing')
  const userData = app.commandLine.getSwitchValue('user-data-dir')
  if (userData && !isAbsolute(userData)) throw new Error('Desktop profile must be absolute')
  const profile = smoke && smokeProfile ? smokeProfile
    : userData || (development ? join(app.getPath('appData'), 'Mofang-dev') : app.getPath('userData'))
  mkdirSync(profile, { recursive: true, mode: 0o700 })
  app.setPath('userData', profile)
  return profile
}

function startupFailed() {
  console.error('Mofang desktop startup failed')
  if (!smoke) dialog.showErrorBox('Mofang 无法启动', '无法连接本机服务或验证本机身份。')
  app.exit(1)
}

try {
  const profile = configureProfile()
  if (!app.requestSingleInstanceLock()) {
    app.exit(1)
  } else {
    app.on('window-all-closed', () => app.quit())
    void app.whenReady().then(() => launch(profile)).catch(startupFailed)
  }
} catch {
  startupFailed()
}

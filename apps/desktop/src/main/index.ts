import { app, BrowserWindow, dialog, ipcMain } from 'electron'
import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { commandMetadataSchema, operationFailure } from '@mofang/contracts/public'
import { desktopOperations, operationChannel } from '../bridge/public-api.js'
import { startServices } from './processes.js'
import { isTrustedFrame } from './trusted-frame.js'

const smoke = process.argv.includes('--mofang-smoke')
const development = !app.isPackaged && process.argv.includes('--mofang-dev')
const page = development
  ? 'http://127.0.0.1:5173/'
  : pathToFileURL(join(__dirname, '../renderer/index.html')).href

async function launch(profile: string) {
  mkdirSync(join(profile, 'artifacts'), { recursive: true, mode: 0o700 })
  const services = startServices(profile)
  const { ready, close } = services
  let stopping: Promise<void> | undefined
  let stopped = false
  const stop = () => stopping ??= close().finally(() => { stopped = true })
  app.on('before-quit', event => {
    if (stopped) return
    event.preventDefault()
    void stop().then(() => app.quit(), () => app.exit(1))
  })
  try {
    await ready
    if (!stopping) await openWindow(services)
  } catch {
    await stop()
    throw new Error('Mofang desktop startup failed')
  }
}

async function openWindow({ invoke, terminateHostForSmoke }: ReturnType<typeof startServices>) {
  const window = new BrowserWindow({
    title: 'Mofang', width: 1152, height: 760, minWidth: 760, minHeight: 540,
    show: !smoke, autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, '../preload/index.cjs'),
      sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true,
    },
  })
  const contents = window.webContents
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
  contents.on('will-navigate', event => event.preventDefault())
  contents.session.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false))
  const windowLifetime = new AbortController()
  const channels = Object.values(desktopOperations).map(operation => {
    const channel = operationChannel(operation.name)
    ipcMain.handle(channel, (event, input: unknown, metadata: unknown) => {
      if (isTrustedFrame(event, contents, page)) return invoke(operation, input, metadata, windowLifetime.signal)
      const trace = randomUUID()
      const request = commandMetadataSchema.safeParse(metadata)
      return operationFailure(request.success ? request.data.request_id : trace, trace, 'ACCESS_DENIED', 'transport')
    })
    return channel
  })
  const focus = () => {
    if (window.isMinimized()) window.restore()
    window.focus()
  }
  app.on('second-instance', focus)
  contents.once('destroyed', () => {
    windowLifetime.abort()
    for (const channel of channels) ipcMain.removeHandler(channel)
    app.removeListener('second-instance', focus)
  })
  await window.loadURL(page)
  if (smoke) {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (await contents.executeJavaScript(`(async () => document.querySelector('[data-ready="true"]') !== null
        && (await window.desktop.getStatus()).data?.initialized === true)()`)) {
        await checkWorkspaceBridge(window)
        await checkCatalogBridge(window)
        await terminateHostForSmoke()
        await checkHostReconnect(window)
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
    if (!listed.ok || listed.data.items.length !== 1 || listed.data.items[0].label !== 'Pi') return null
    const input = { agent_id: listed.data.items[0].agent_id, refresh: true }
    const [first, second, forged] = await Promise.all([
      api.getAgentRunSummary(input), api.getAgentRunSummary(input), api.getAgentRunSummary({ ...input, route: 'auto/flash' }),
    ])
    if (!first.ok || !second.ok || forged.ok || forged.error.code !== 'MALFORMED_REQUEST' ||
        JSON.stringify(first.data) !== JSON.stringify(second.data)) return null
    const summary = first.data
    if (summary.agent_version_id !== listed.data.items[0].agent_version_id || summary.runtime !== 'pi' ||
        summary.required_deliveries[0]?.name !== 'result.md' || summary.capabilities.allowed_tools.length !== 0 ||
        !summary.environment || !summary.providers) return null
    const allowed = ['agnes-cn/agnes-2.5-flash', 'agnes-cn/agnes-3.0-flash', 'agnes/agnes-3.0-flash']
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

async function checkWorkspaceBridge(window: BrowserWindow) {
  const ok = await window.webContents.executeJavaScript(`(async () => {
    const api = window.desktop
    const capabilities = await api.getCapabilities()
    if (!capabilities.ok || capabilities.data.model_binding_selection || capabilities.data.event_versions.length) return false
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
        window.desktop.getAgentRunSummary({ agent_id: 'pi' })])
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
  const profile = smoke && smokeProfile ? smokeProfile
    : development ? join(app.getPath('appData'), 'Mofang-dev') : app.getPath('userData')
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

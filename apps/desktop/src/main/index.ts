import { app, BrowserWindow, dialog, ipcMain } from 'electron'
import { mkdirSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { statusChannel } from '../bridge/public-api.js'
import { startServices } from './processes.js'

const smoke = process.argv.includes('--mofang-smoke')
const development = !app.isPackaged && process.argv.includes('--mofang-dev')
const page = development
  ? 'http://127.0.0.1:5173/'
  : pathToFileURL(join(__dirname, '../renderer/index.html')).href

async function launch(profile: string) {
  mkdirSync(join(profile, 'artifacts'), { recursive: true, mode: 0o700 })
  const { ready, close, getStatus } = startServices(profile)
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
    if (!stopping) await openWindow(getStatus)
  } catch {
    await stop()
    throw new Error('Mofang desktop startup failed')
  }
}

async function openWindow(getStatus: ReturnType<typeof startServices>['getStatus']) {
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
  ipcMain.handle(statusChannel, event => {
    if (event.sender !== contents || event.senderFrame !== contents.mainFrame || event.senderFrame.url !== page) {
      throw new Error('Untrusted frame')
    }
    return getStatus()
  })
  app.on('second-instance', () => {
    if (window.isMinimized()) window.restore()
    window.focus()
  })
  await window.loadURL(page)
  if (smoke) {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (await contents.executeJavaScript(`(async () => document.querySelector('[data-ready="true"]') !== null
        && (await window.desktop.getStatus()).initialized === true)()`)) {
        console.log('Mofang desktop ready')
        app.quit()
        return
      }
      await delay(150)
    }
    throw new Error('Desktop services were not ready within 15 seconds')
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

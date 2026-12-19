// Desktop main process: local profile setup, service lifecycle, window launch and fatal startup handling.
import { app, dialog } from 'electron'
import { mkdirSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { startServices } from './processes.js'
import { createDesktopWindow } from './window.js'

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
    if (!stopping) {
      await createDesktopWindow({
        page, development, icon, profile,
        invoke: services.invoke, subscribeSessionChanges: services.subscribeSessionChanges,
      })
    }
  } catch {
    await stop()
    throw new Error('Mofang desktop startup failed')
  }
}

function configureProfile() {
  const userData = app.commandLine.getSwitchValue('user-data-dir')
  if (userData && !isAbsolute(userData)) throw new Error('Desktop profile must be absolute')
  const profile = userData || (development ? join(app.getPath('appData'), 'Mofang-dev') : app.getPath('userData'))
  mkdirSync(profile, { recursive: true, mode: 0o700 })
  app.setPath('userData', profile)
  return profile
}

function startupFailed() {
  console.error('Mofang desktop startup failed')
  dialog.showErrorBox('Mofang 无法启动', '无法连接本机服务或验证本机身份。')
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

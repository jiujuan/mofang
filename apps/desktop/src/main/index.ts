import { app, BrowserWindow, ipcMain } from 'electron'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { statusChannel } from '../bridge/public-api.js'
import { startServices } from './processes.js'

const smoke = process.argv.includes('--mofang-smoke')
const development = !app.isPackaged && process.argv.includes('--mofang-dev')
const page = development
  ? 'http://127.0.0.1:5173/'
  : pathToFileURL(join(__dirname, '../renderer/index.html')).href

async function launch() {
  const getStatus = startServices()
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
      if (await contents.executeJavaScript(`document.querySelector('[data-ready="true"]') !== null`)) {
        console.log('Mofang desktop ready')
        app.quit()
        return
      }
      await delay(150)
    }
    throw new Error('Desktop services were not ready within 15 seconds')
  }
}

if (!app.requestSingleInstanceLock()) {
  app.exit(1)
} else {
  app.on('window-all-closed', () => app.quit())
  app.whenReady().then(launch).catch(error => {
    console.error(error)
    app.exit(1)
  })
}

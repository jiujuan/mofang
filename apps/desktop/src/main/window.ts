// Desktop window creation and restricted IPC wiring shared by the production entry and the smoke entry.
import { app, BrowserWindow, clipboard, dialog, ipcMain } from 'electron'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { commandMetadataSchema, operationFailure } from '@mofang/contracts/public'
import {
  desktopClipboardOperation, desktopDirectoryOperation, desktopFileOperations, desktopOperations, desktopUploadOperation,
  operationChannel, sessionChangedChannel,
} from '../bridge/public-api.js'
import { createArtifactAccess } from './artifact-access.js'
import { createDirectoryHostAccess } from './directory-host.js'
import { createInputUploadAccess } from './input-upload.js'
import type { startServices } from './processes.js'
import { isTrustedFrame } from './trusted-frame.js'

export interface DesktopWindowOptions {
  page: string
  development: boolean
  icon: string
  profile: string
  invoke: ReturnType<typeof startServices>['invoke']
  /** Raw Host invoke for artifact tickets; defaults to `invoke` unless a fixture wrapper overrides it. */
  artifactInvoke?: ReturnType<typeof startServices>['invoke']
  subscribeSessionChanges: ReturnType<typeof startServices>['subscribeSessionChanges']
  show?: boolean
  backgroundThrottling?: boolean
  writeClipboard?(text: string): void
  chooseDestination?(): Promise<string | undefined>
  chooseFiles?(): Promise<string[]>
  chooseDirectory?(): Promise<string | undefined>
}

export async function createDesktopWindow(options: DesktopWindowOptions) {
  const { page, development, icon, profile, invoke, subscribeSessionChanges } = options
  const artifactInvoke = options.artifactInvoke ?? invoke
  const window = new BrowserWindow({
    title: 'Mofang', icon, width: 1152, height: 760, minWidth: 760, minHeight: 540,
    show: options.show ?? true, autoHideMenuBar: true, useContentSize: true,
    webPreferences: {
      preload: join(__dirname, '../preload/index.cjs'),
      sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true,
      backgroundThrottling: options.backgroundThrottling ?? true,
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
      if (isTrustedFrame(event, contents, page)) return invoke(operation, input, metadata, windowLifetime.signal)
      const trace = randomUUID()
      const request = commandMetadataSchema.safeParse(metadata)
      return operationFailure(request.success ? request.data.request_id : trace, trace, 'ACCESS_DENIED', 'transport')
    })
    return channel
  })
  const writeClipboard = options.writeClipboard ?? (text => clipboard.writeText(text))
  const artifactAccess = createArtifactAccess({
    invoke: artifactInvoke, profile,
    writeClipboard,
    async chooseDestination() {
      if (options.chooseDestination) return options.chooseDestination()
      const selection = await dialog.showSaveDialog(window, {
        defaultPath: 'result.md', filters: [{ name: 'Markdown', extensions: ['md'] }],
      })
      return selection.canceled ? undefined : selection.filePath
    },
  })
  const uploadAccess = createInputUploadAccess({
    invoke,
    async chooseFiles() {
      if (options.chooseFiles) return options.chooseFiles()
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
  const directoryAccess = createDirectoryHostAccess({
    invoke,
    async chooseDirectory() {
      if (options.chooseDirectory) return options.chooseDirectory()
      const selection = await dialog.showOpenDialog(window, {
        title: '选择工作空间目录',
        properties: ['openDirectory', 'dontAddToRecent'],
      })
      return selection.canceled ? undefined : selection.filePaths[0]
    },
  })
  const directoryChannel = operationChannel(desktopDirectoryOperation.name)
  channels.push(directoryChannel)
  ipcMain.handle(directoryChannel, (event, input: unknown) => {
    const windowId = documentId
    return directoryAccess(input, {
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
  const clipboardChannel = operationChannel(desktopClipboardOperation.name)
  channels.push(clipboardChannel)
  ipcMain.handle(clipboardChannel, (event, input: unknown) => {
    const trace = randomUUID()
    if (!isTrustedFrame(event, contents, page)) return operationFailure(trace, trace, 'ACCESS_DENIED', 'transport')
    const parsed = desktopClipboardOperation.input.safeParse(input)
    if (!parsed.success) return operationFailure(trace, trace, 'MALFORMED_REQUEST', 'transport')
    try {
      writeClipboard(parsed.data.text)
      return { request_id: trace, trace_id: trace, ok: true as const, data: {} }
    } catch {
      return operationFailure(trace, trace, 'ARTIFACT_COPY_FAILED', 'transport')
    }
  })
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
  return window
}

// Smoke entry: Electron main process that builds fixtures, drives desktop smoke checks and quits.
import { app } from 'electron'
import { mkdirSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { startServices, type HostControl } from '../src/main/processes.js'
import { createDesktopWindow } from '../src/main/window.js'
import { checkCatalogBridge, checkHostReconnect, checkTaskBridge, checkWorkerReconnect, checkWorkspaceBridge } from './checks.js'
import { checkTaskWorkbench, checkTaskWorkbenchRestart, taskSmokeFixture } from './task-smoke.js'
import { startTaskSmokeGateway } from './task-smoke-gateway.js'
import { checkWorkbench, checkWorkbenchRestart, workbenchSmokeFixture } from './workbench-smoke.js'

const unpackaged = !app.isPackaged
const smoke = unpackaged && process.argv.includes('--mofang-smoke')
const taskSmoke = smoke && process.argv.includes('--mofang-smoke-tasks')
const taskSmokeRestart = smoke && process.argv.includes('--mofang-smoke-tasks-reopen')
const workbenchSmoke = smoke && process.argv.includes('--mofang-smoke-workbench')
const workbenchRestart = smoke
  ? process.argv.find(arg => arg.startsWith('--mofang-smoke-workbench-reopen='))?.split('=')[1] : undefined
const reopen = smoke && process.argv.includes('--mofang-smoke-reopen')
const artifactTask = smoke ? process.argv.find(arg => arg.startsWith('--mofang-smoke-artifact='))?.split('=')[1] : undefined

app.setAppUserModelId('com.mofang.desktop')
const icon = join(__dirname, '../../src/renderer/public/mofang.ico')
const page = pathToFileURL(join(__dirname, '../renderer/index.html')).href

async function launch(profile: string) {
  mkdirSync(join(profile, 'artifacts'), { recursive: true, mode: 0o700 })
  const gateway = taskSmoke ? await startTaskSmokeGateway() : undefined
  let control: HostControl | undefined
  const services = startServices(profile, {
    ...(gateway ? { worker: { entry: join(__dirname, 'smoke-worker.cjs'), args: [gateway.origin] } } : {}),
    ...(gateway ? {} : { hostEnv: { MOFANG_PLATFORM_DISPATCH: 'disabled' } }),
    onHostControl(next) { control = next },
  })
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
    if (!stopping) await openWindow(services, profile, gateway, control)
  } catch (error) {
    console.error(error)
    await stop()
    throw new Error('Mofang desktop startup failed', { cause: error })
  }
}

async function openWindow(
  services: ReturnType<typeof startServices>,
  profile: string,
  gateway: Awaited<ReturnType<typeof startTaskSmokeGateway>> | undefined,
  control: HostControl | undefined,
) {
  const fixture = workbenchSmoke ? workbenchSmokeFixture(services.invoke, profile) : undefined
  const taskFixture = gateway ? taskSmokeFixture(services.invoke, profile) : undefined
  const window = await createDesktopWindow({
    page, development: false, icon, profile,
    show: false,
    backgroundThrottling: !(workbenchSmoke || taskSmoke),
    invoke: fixture?.invoke ?? taskFixture?.invoke ?? services.invoke,
    artifactInvoke: services.invoke,
    subscribeSessionChanges: services.subscribeSessionChanges,
    ...(fixture ? { chooseDirectory: () => fixture.chooseDirectory() } : {}),
    ...(taskFixture ? {
      writeClipboard: taskFixture.writeClipboard,
      chooseDestination: () => taskFixture.chooseDestination(),
      chooseFiles: async () => taskFixture.chooseUploadFiles(),
    } : {}),
  })
  const contents = window.webContents
  if (fixture || workbenchRestart || taskFixture || taskSmokeRestart) {
    try {
      if (fixture) {
        contents.debugger.attach()
        await checkWorkbench(window, fixture)
      } else if (workbenchRestart) {
        contents.debugger.attach()
        await checkWorkbenchRestart(window, workbenchRestart)
      } else if (taskFixture && gateway) {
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
  if (artifactTask) {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (await contents.executeJavaScript(`(async () => document.querySelector('[data-ready="true"]') !== null
        && (await window.desktop.getStatus()).data?.initialized === true)()`)) {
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
      await delay(150)
    }
    throw new Error('Desktop services were not ready within 15 seconds')
  }
  for (let attempt = 0; attempt < 100; attempt++) {
    if (await contents.executeJavaScript(`(async () => document.querySelector('[data-ready="true"]') !== null
      && (await window.desktop.getStatus()).data?.initialized === true)()`)) {
      await checkWorkspaceBridge(window, page)
      await checkCatalogBridge(window)
      const task = await checkTaskBridge(window, !reopen)
      if (!control) throw new Error('Desktop smoke Host control missing')
      await control.terminateHost()
      await checkHostReconnect(window)
      if (await checkTaskBridge(window, false) !== task) throw new Error('Desktop task changed after Host reconnect')
      // Let the replacement Worker finish attaching before terminating it; an early kill can miss its exit event.
      const workerReady = await contents.executeJavaScript(`(async () => {
        const deadline = Date.now() + 10000
        while (Date.now() < deadline) {
          const status = await window.desktop.getStatus()
          if (status.ok && status.data.worker === 'ready') return true
          await new Promise(resolve => setTimeout(resolve, 100))
        }
        return false
      })()`)
      if (!workerReady) throw new Error('Desktop Worker did not become ready before reconnect check')
      await control.terminateWorker()
      await checkWorkerReconnect(window)
      if (await checkTaskBridge(window, false) !== task) throw new Error('Desktop task changed after Worker reconnect')
      console.log(task ? 'Mofang task IPC accepted and cancelled' : 'Mofang task IPC checked without an available model')
      console.log('Mofang desktop ready')
      app.quit()
      return
    }
    await delay(150)
  }
  throw new Error('Desktop services were not ready within 15 seconds')
}

function configureProfile() {
  const smokePrefix = '--mofang-smoke-profile='
  const smokeProfile = smoke ? process.argv.find(arg => arg.startsWith(smokePrefix))?.slice(smokePrefix.length) : undefined
  if (!smoke || !smokeProfile || !isAbsolute(smokeProfile)) throw new Error('Desktop smoke profile missing')
  mkdirSync(smokeProfile, { recursive: true, mode: 0o700 })
  app.setPath('userData', smokeProfile)
  return smokeProfile
}

function startupFailed() {
  console.error('Mofang desktop startup failed')
  app.exit(1)
}

if (!smoke) {
  console.error('Smoke entry requires --mofang-smoke in an unpackaged build')
  app.exit(1)
} else {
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
}

// Host subprocess entry: reads argv/parentPort and wires the composed host to the Electron parent.
import type {} from 'electron'
import { join } from 'node:path'
import { hostMessage, hostSessionEvent, type HostMessage } from '@mofang/contracts/internal'
import { createNodeDirectoryHost } from '@mofang/storage/files'
import { composeHost } from './compose.js'
import { createHostLifecycle } from './lifecycle/index.js'
import type { WorkerPort } from './transports/worker/index.js'

function adaptPort(port: Electron.MessagePortMain): WorkerPort {
  return {
    postMessage: message => port.postMessage(message),
    onMessage(listener) {
      const receive = (event: Electron.MessageEvent) => listener(event.data)
      port.on('message', receive)
      return () => port.off('message', receive)
    },
    onceClose(listener) { port.once('close', listener) },
    start: () => port.start(),
    close: () => port.close(),
  }
}

function start() {
  const dataRoot = process.argv[2]
  if (!dataRoot) throw new Error('Data directory missing')
  const parent = process.parentPort
  const directoryRoot = process.env.MOFANG_DIRECTORY_ROOT
  const host = composeHost({
    dataRoot,
    migrationsDir: join(__dirname, 'migrations'),
    dispatchEnabled: process.env.MOFANG_PLATFORM_DISPATCH !== 'disabled',
    // Pi staged copies support controlled writes; set MOFANG_WORKSPACE_WRITE=disabled to turn them off.
    workspaceWriteEnabled: process.env.MOFANG_WORKSPACE_WRITE !== 'disabled',
    directoryHost: createNodeDirectoryHost(directoryRoot ? { root: directoryRoot } : {}),
    onSessionChanged(sessionId) {
      try {
        parent.postMessage(hostSessionEvent.parse({ kind: 'host.session_changed', version: 1, session_id: sessionId }))
      } catch {
        // A closed or unavailable parent port only loses a push hint; clients fall back to polling.
      }
    },
  })
  process.once('exit', () => host.storage.close())
  const lifecycle = createHostLifecycle(host, {
    send(message: HostMessage) { parent.postMessage(hostMessage.parse(message)) },
    reply(response) { parent.postMessage(response) },
    exit: code => process.exit(code),
  })
  parent.on('message', ({ data, ports }) => {
    lifecycle.receive(data, ports.map(adaptPort))
  })
  lifecycle.start()
}

try {
  start()
} catch {
  console.error('Platform storage startup failed')
  process.exit(1)
}

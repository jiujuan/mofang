// Worker subprocess entry: owns the Electron parent port and hands explicit options to the composition root.
import type {} from 'electron'
import { isAbsolute } from 'node:path'
import { attachPort } from '@mofang/contracts/internal'
import { createRuntimeWorker, createWorkerHello, type RuntimeWorkerOptions } from '@mofang/runtime/runner'
import { composeWorker, type WorkerComposeOptions } from './compose.js'

export interface StartWorkerOptions extends WorkerComposeOptions {
  clock?: RuntimeWorkerOptions['clock']
  toolDecisionTimeoutMs?: RuntimeWorkerOptions['toolDecisionTimeoutMs']
  retention?: RuntimeWorkerOptions['retention']
}

export function startWorker(options: StartWorkerOptions = {}) {
  process.parentPort.once('message', ({ data, ports }) => {
    const init = attachPort.safeParse(data)
    const port = ports[0]
    const parent = process.argv[2]
    if (!init.success || ports.length !== 1 || !port || !parent || !isAbsolute(parent)) {
      for (const handle of ports) handle.close()
      console.error('Worker bootstrap rejected')
      process.exit(1)
    }
    const { generation } = init.data
    const { clock, toolDecisionTimeoutMs, retention, ...composeOptions } = options
    const composed = composeWorker({ ...composeOptions, parent })
    let connected = true
    const worker = createRuntimeWorker(generation, message => { if (connected) port.postMessage(message) }, {
      probe: composed.probe,
      adapters: composed.adapters,
      ...(clock !== undefined ? { clock } : {}),
      ...(toolDecisionTimeoutMs !== undefined ? { toolDecisionTimeoutMs } : {}),
      ...(retention !== undefined ? { retention } : {}),
      onProgress: progress => { if (connected) port.postMessage(progress) },
    })
    port.on('message', ({ data }: Electron.MessageEvent) => {
      void worker.handle(data).then(response => {
        if (response && connected) port.postMessage(response)
      }).catch(() => console.error('Mofang Worker command failed'))
    })
    port.on('close', () => {
      connected = false
      void worker.close().then(exited => process.exit(exited ? 0 : 1), () => process.exit(1))
    })
    port.start()
    port.postMessage(createWorkerHello(generation))
  })
}

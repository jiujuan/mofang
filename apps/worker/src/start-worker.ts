import type {} from 'electron'
import { isAbsolute } from 'node:path'
import { attachPort } from '@mofang/contracts/internal'
import { createRuntimeWorker, createWorkerHello } from '@mofang/runtime/runner'

type WorkerOptions = NonNullable<Parameters<typeof createRuntimeWorker>[2]>

export function startWorker(options: WorkerOptions = {}) {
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
    let connected = true
    const worker = createRuntimeWorker(generation, message => { if (connected) port.postMessage(message) }, {
      ...options,
      execution: {
        ...options.execution, parent,
        ...(options.execution?.codex ? { codex: { ...options.execution.codex, parent } } : {}),
      },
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

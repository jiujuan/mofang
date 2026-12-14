import type {} from 'electron'
import { attachPort, parseWorkerCommand, workerResponseSchema } from '@mofang/contracts/internal'
import { createWorkerHello, probePiCatalog } from '@mofang/runtime/runner'

process.parentPort.once('message', ({ data, ports }) => {
  const init = attachPort.safeParse(data)
  const port = ports[0]
  if (!init.success || ports.length !== 1 || !port) {
    for (const handle of ports) handle.close()
    console.error('Worker bootstrap rejected')
    process.exit(1)
  }
  const { generation } = init.data
  port.on('message', ({ data }: Electron.MessageEvent) => {
    const command = parseWorkerCommand(data, generation)
    if (command?.command !== 'probe') return
    void probePiCatalog().then(probe => port.postMessage(workerResponseSchema.parse({
      ...command, kind: 'worker.response', ok: true, ...probe,
    })))
  })
  port.on('close', () => process.exit(0))
  port.start()
  port.postMessage(createWorkerHello(generation))
})

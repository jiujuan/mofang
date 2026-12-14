import type {} from 'electron'
import { attachPort } from '@mofang/contracts/internal'
import { createWorkerHello } from '@mofang/runtime/runner'

process.parentPort.once('message', ({ data, ports }) => {
  const init = attachPort.safeParse(data)
  const port = ports[0]
  if (!init.success || ports.length !== 1 || !port) {
    for (const handle of ports) handle.close()
    console.error('Worker bootstrap rejected')
    process.exit(1)
  }
  const { generation } = init.data
  port.on('close', () => process.exit(0))
  port.start()
  port.postMessage(createWorkerHello(generation))
})

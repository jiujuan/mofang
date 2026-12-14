import { workerHello } from '@mofang/contracts/internal'
export { probePiCatalog } from '../adapters/pi-rpc/magpie-probe.js'
export { createPiWorker } from './pi-worker.js'

export function createWorkerHello(generation: string) {
  return workerHello.parse({ kind: 'worker.hello', version: 1, generation })
}

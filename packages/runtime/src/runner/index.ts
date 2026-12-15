import { workerHello } from '@mofang/contracts/internal'
export { probePiCatalog } from '../adapters/pi-rpc/magpie-probe.js'
export { createPiWorker, createRuntimeWorker, type WorkerExecutionOptions } from './runtime-worker.js'
export { createPiAdapter } from '../adapters/pi-rpc/pi-execution.js'
export { createCodexAdapter, createCodexExecution } from '../adapters/codex/codex-execution.js'
export type { RuntimeAdapter, RuntimeExecution } from '../adapters/adapter.js'

export function createWorkerHello(generation: string) {
  return workerHello.parse({ kind: 'worker.hello', version: 1, generation })
}

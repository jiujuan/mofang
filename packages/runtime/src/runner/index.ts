import { workerHello } from '@mofang/contracts/internal'

export function createWorkerHello(generation: string) {
  return workerHello.parse({ kind: 'worker.hello', version: 1, generation })
}

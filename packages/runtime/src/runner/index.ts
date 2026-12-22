import { workerHello } from '@mofang/contracts/internal'
export { probePiCatalog } from '../adapters/pi-rpc/magpie-probe.js'
export {
  createPiWorker, createRuntimeWorker, type RuntimeWorkerOptions, type RuntimeWorkerRetention,
} from './runtime-worker.js'
export { createPiAdapter, type PiExecutionDependencies } from '../adapters/pi-rpc/pi-execution.js'
export {
  createCodexAdapter, createCodexExecution, type CodexExecutionDependencies,
} from '../adapters/codex/codex-execution.js'
export type { RuntimeAdapter, RuntimeExecution } from '../adapters/adapter.js'
export {
  checkWorkspacePlan, workspaceWriteSupported, type WorkspaceCheck, type WorkspaceFailure, type WorkspacePlan,
} from '../workspace/staging.js'
export { checkWorktreePlan } from '../workspace/git-worktree.js'

export function createWorkerHello(generation: string) {
  return workerHello.parse({ kind: 'worker.hello', version: 1, generation })
}

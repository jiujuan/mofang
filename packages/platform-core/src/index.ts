import { getStatus } from './application/get-status.js'
import { createWorkspaceOperations, type WorkspaceDependencies } from './application/workspaces.js'
import type { PlatformDependencies } from './dependencies.js'
export { createLocalIdentity, type LocalProof, type LocalSession } from './identity/local-identity.js'
export { PlatformError } from './application/platform-error.js'
export { initializePiPreset } from './agents/pi-preset.js'
export { createPiCatalog, ModelAccessError, workerUnavailable, type PiCatalog, type ResolvedPiBinding } from './application/pi-catalog.js'
export type { ModelFailureEvidence } from './catalog/model-access.js'
export { createTaskOperations, type TaskOperations } from './application/submit-task.js'
export { createTaskQueue } from './execution/task-queue.js'
export { createExecutionControl } from './execution/execution-control.js'
export { createResultDelivery, ResultFileError, type ResultDelivery } from './delivery/result-delivery.js'
export type { ResultSource, RegisteredResult } from './delivery/deliveries-repo.js'

export interface Platform {
  getStatus(): ReturnType<typeof getStatus>
}

export type WorkspacePlatform = Platform & ReturnType<typeof createWorkspaceOperations>

export function createPlatform(deps: PlatformDependencies, workspaceDeps: WorkspaceDependencies): WorkspacePlatform
export function createPlatform(deps: PlatformDependencies): Platform
export function createPlatform(deps: PlatformDependencies, workspaceDeps?: WorkspaceDependencies) {
  return { getStatus: () => getStatus(deps), ...workspaceDeps && createWorkspaceOperations(workspaceDeps) }
}

// Application adapter for the scheduler's pre-dispatch directory binding recheck. It keeps the
// host directory probe in the application layer while the execution domain consumes a plain port.
import type { LocalTransaction } from '../dependencies.js'
import type { WorkspaceBindingCheck } from '../execution/workspace-provider.js'
import { PlatformError } from '../kernel/errors.js'
import { createDirectoryBindings, type DirectoryBindingDeps } from './directory-binding.js'

export function createWorkspaceBindingCheck(deps: DirectoryBindingDeps): WorkspaceBindingCheck {
  const bindings = createDirectoryBindings(deps)
  return (tx: LocalTransaction, input) => {
    const pinned = tx.taskWorkspaces.find(input.taskId)
    if (!pinned) throw new PlatformError('WORKSPACE_PROVISION_FAILED')
    bindings.requirePinnedTaskBinding(tx, input.ownerId, input.taskId, input.workspaceId, input.now)
    const pointer = tx.directories.findPointer(input.ownerId, input.workspaceId, bindings.currentDevice())
    const version = pointer ? tx.directories.findVersion(input.ownerId, pointer.currentDirectoryVersionId) : undefined
    if (!version || version.id !== pinned.directoryVersionId) throw new PlatformError('DIRECTORY_UNAVAILABLE')
    return { sourcePath: version.canonicalPath }
  }
}

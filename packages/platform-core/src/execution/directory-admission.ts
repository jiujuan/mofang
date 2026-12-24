// Directory execution admission rules shared by the scheduler and task views: resolves the physical
// directory scope a task belongs to and decides whether its policy allows admission right now.
import type { DirectoryRepo } from '../workspaces/directory-repo.js'
import type { TaskWorkspaceRepo } from '../workspaces/task-workspace-repo.js'
import type { LeasesRepo } from './lease-repo.js'
import { directoryScopeId, directorySlotBusy } from './lease.js'

export interface DirectoryAdmission {
  scopeId: string
  exclusive: boolean
}

// Uses the task's frozen directory version when one exists so rebinding cannot move an active
// admission to another directory; the current pointer supplies the live isolation policy.
export function taskDirectoryAdmission(
  tx: { directories: DirectoryRepo; taskWorkspaces: TaskWorkspaceRepo },
  task: { id: string; ownerId: string; workspaceId: string },
  deviceId: string,
): DirectoryAdmission | undefined {
  const pointer = tx.directories.findPointer(task.ownerId, task.workspaceId, deviceId)
  if (!pointer) return undefined
  const pinned = tx.taskWorkspaces.find(task.id)
  const version = tx.directories.findVersion(task.ownerId, pinned?.directoryVersionId ?? pointer.currentDirectoryVersionId)
  if (!version) return undefined
  return {
    scopeId: directoryScopeId(version.deviceId, version.directoryIdentity),
    exclusive: pointer.isolationPolicy === 'serial',
  }
}

export function directoryAdmissionBlocked(tx: { leases: LeasesRepo }, admission: DirectoryAdmission): boolean {
  return directorySlotBusy(tx.leases.directorySlots(admission.scopeId), admission.exclusive)
}

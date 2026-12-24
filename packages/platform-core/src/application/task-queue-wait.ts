// Cross-domain queue wait projection combining task cooldown snapshots and execution directory admission.
import type { QueueWait } from '@mofang/contracts/public'
import { directoryAdmissionBlocked, taskDirectoryAdmission } from '../execution/directory-admission.js'
import type { LeasesRepo } from '../execution/lease-repo.js'
import type { TaskRecord } from '../tasks/task-repo.js'
import { activeQueueWait } from '../tasks/task-view.js'
import type { DirectoryRepo } from '../workspaces/directory-repo.js'
import type { TaskWorkspaceRepo } from '../workspaces/task-workspace-repo.js'

type QueueWaitTx = {
  directories: DirectoryRepo
  taskWorkspaces: TaskWorkspaceRepo
  leases: LeasesRepo
}

export function taskQueueWait(
  tx: QueueWaitTx, row: TaskRecord, now: number, deviceId: string,
): QueueWait | undefined {
  const cooldown = activeQueueWait(row, now)
  if (cooldown) return cooldown
  if (row.execution.state !== 'Queued') return undefined
  const admission = taskDirectoryAdmission(tx, row.task, deviceId)
  if (!admission || !directoryAdmissionBlocked(tx, admission)) return undefined
  return { reason: 'directory_busy', scope: 'directory' }
}

// Task workspace repository port: the immutable directory binding frozen for each accepted task.
export interface TaskWorkspaceRecord {
  taskId: string
  directoryVersionId: string
  trustRevision: number
  mode: 'worktree' | 'staging' | null
  workRoot: string | null
  baseRef: string | null
  status: 'pending' | 'provisioning' | 'ready' | 'failed' | 'cleaned'
  errorCode: string | null
  createdAt: number
  updatedAt: number
  cleanedAt: number | null
}

export interface TaskWorkspaceRepo {
  find(taskId: string): TaskWorkspaceRecord | undefined
  add(record: TaskWorkspaceRecord): void
  update(taskId: string, patch: Partial<Omit<TaskWorkspaceRecord, 'taskId' | 'createdAt'>>): TaskWorkspaceRecord | undefined
  list(): TaskWorkspaceRecord[]
}

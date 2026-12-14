export interface DefaultWorkspace {
  id: string
  ownerId: string
  name: string
  createdAt: number
}

export interface WorkspaceRecord extends DefaultWorkspace {
  isDefault: boolean
  revision: number
  updatedAt: number
}

export interface WorkspaceCounts {
  taskCount: number
  deliveredCount: number
}

export interface WorkspacesRepo {
  findDefault(ownerId: string): DefaultWorkspace | undefined
  addDefault(workspace: DefaultWorkspace): void
  findOwned(ownerId: string, id: string): WorkspaceRecord | undefined
  listOwned(ownerId: string, after: WorkspaceRecord | undefined, limit: number): (WorkspaceRecord & WorkspaceCounts)[]
  add(workspace: DefaultWorkspace): WorkspaceRecord
  rename(ownerId: string, id: string, expectedRevision: number, name: string, now: number): WorkspaceRecord | undefined
}

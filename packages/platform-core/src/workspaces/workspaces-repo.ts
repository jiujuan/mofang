export interface DefaultWorkspace {
  id: string
  ownerId: string
  name: string
  createdAt: number
}

export interface WorkspacesRepo {
  findDefault(ownerId: string): DefaultWorkspace | undefined
  addDefault(workspace: DefaultWorkspace): void
}

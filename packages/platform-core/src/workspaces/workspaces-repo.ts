// Workspace repository port: logical workspaces and input references only.
// Directory bindings, task workspaces and changesets each live in their own table repository.
export const LOCAL_DEVICE_ID = 'local'

export interface DefaultWorkspace {
  id: string
  ownerId: string
  name: string
  createdAt: number
}

export interface WorkspaceRecord extends DefaultWorkspace {
  isDefault: boolean
  archivedAt: number | null
  revision: number
  updatedAt: number
}

export interface WorkspaceCounts {
  taskCount: number
  deliveredCount: number
}

export interface InputRefRecord {
  id: string
  workspaceId: string
  ownerId: string
  version: number
  name: string
  objectRef: string
  mediaType: string
  sizeBytes: number
  sha256: string
  createdAt: number
  expiresAt: number
  purgedAt: number | null
}

export interface WorkspacesRepo {
  findDefault(ownerId: string): DefaultWorkspace | undefined
  addDefault(workspace: DefaultWorkspace): void
  findOwned(ownerId: string, id: string): WorkspaceRecord | undefined
  listOwned(ownerId: string, after: WorkspaceRecord | undefined, limit: number): (WorkspaceRecord & WorkspaceCounts)[]
  add(workspace: DefaultWorkspace): WorkspaceRecord
  rename(ownerId: string, id: string, expectedRevision: number, name: string, now: number): WorkspaceRecord | undefined
  archive(ownerId: string, id: string, expectedRevision: number, now: number): WorkspaceRecord | undefined
  restore(ownerId: string, id: string, expectedRevision: number, now: number): WorkspaceRecord | undefined
  findInputRef(id: string): InputRefRecord | undefined
  insertInputRef(record: InputRefRecord): void
  listActiveInputRefs(ownerId: string, workspaceId: string, now: number): { id: string; name: string }[]
  listExpiredUnreferencedInputs(now: number, limit: number): InputRefRecord[]
  markInputPurged(id: string, now: number): void
}

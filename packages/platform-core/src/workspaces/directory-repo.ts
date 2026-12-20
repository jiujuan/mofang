// Directory repository port: versioned bindings, current pointer, authorization state and one-time grants.
export type DirectoryKind = 'default' | 'selected'
export type DirectoryTrustState = 'untrusted' | 'trusted' | 'revoked'
export type DirectoryAvailability = 'available' | 'missing' | 'unavailable'
export type IsolationPolicy = 'parallel' | 'serial'
export type ResolvedMode = 'worktree' | 'staging'
export type DirectoryGrantPurpose = 'create' | 'bind'

export interface WorkspaceDirectoryVersionRecord {
  id: string
  workspaceId: string
  ownerId: string
  deviceId: string
  kind: DirectoryKind
  canonicalPath: string
  displayName: string
  directoryIdentity: string
  createdAt: number
}

export interface WorkspaceDirectoryPointerRecord {
  workspaceId: string
  ownerId: string
  deviceId: string
  currentDirectoryVersionId: string
  isolationPolicy: IsolationPolicy
  revision: number
  createdAt: number
  updatedAt: number
}

export interface DirectoryAuthorizationRecord {
  directoryVersionId: string
  trustState: DirectoryTrustState
  trustRevision: number
  availability: DirectoryAvailability
  updatedAt: number
}

export interface DirectoryGrantRecord {
  tokenHash: string
  ownerId: string
  deviceId: string
  sessionRef: string
  purpose: DirectoryGrantPurpose
  targetWorkspaceId: string | null
  canonicalPath: string
  directoryIdentity: string
  displayName: string
  expiresAt: number
  consumedAt: number | null
  createdAt: number
}

export interface DirectoryPointerPatch {
  currentDirectoryVersionId?: string
  isolationPolicy?: IsolationPolicy
  updatedAt: number
}

export interface DirectoryAuthorizationPatch {
  trustState?: DirectoryTrustState
  availability?: DirectoryAvailability
  trustRevision?: number
  updatedAt: number
}

export interface DirectoryBindingRecord {
  pointer: WorkspaceDirectoryPointerRecord
  version: WorkspaceDirectoryVersionRecord
  authorization: DirectoryAuthorizationRecord
}

export interface DirectoryRepo {
  findPointer(ownerId: string, workspaceId: string, deviceId: string): WorkspaceDirectoryPointerRecord | undefined
  findPointerByWorkspace(ownerId: string, workspaceId: string): WorkspaceDirectoryPointerRecord[]
  listPointersByDevice(deviceId: string): WorkspaceDirectoryPointerRecord[]
  addPointer(record: WorkspaceDirectoryPointerRecord): WorkspaceDirectoryPointerRecord
  updatePointer(ownerId: string, workspaceId: string, deviceId: string, expectedRevision: number,
    patch: DirectoryPointerPatch): WorkspaceDirectoryPointerRecord | undefined
  findVersion(ownerId: string, versionId: string): WorkspaceDirectoryVersionRecord | undefined
  addVersion(record: WorkspaceDirectoryVersionRecord): WorkspaceDirectoryVersionRecord
  findAuthorization(versionId: string): DirectoryAuthorizationRecord | undefined
  addAuthorization(record: DirectoryAuthorizationRecord): DirectoryAuthorizationRecord
  updateAuthorization(versionId: string, expectedTrustRevision: number,
    patch: DirectoryAuthorizationPatch): DirectoryAuthorizationRecord | undefined
  findGrant(tokenHash: string): DirectoryGrantRecord | undefined
  addGrant(record: DirectoryGrantRecord): void
  consumeGrant(tokenHash: string, now: number): boolean
}

// Host port for directory inspection and platform-managed default directory initialization.
// OS file-system calls stay in the host adapter; domain modules only consume the reported identity.
import type { DirectoryIdentity } from './directory.js'

export type DirectoryInspection =
  | { status: 'available'; identity: DirectoryIdentity }
  | { status: 'missing' }
  | { status: 'unavailable' }

export interface DirectoryHostPort {
  // Inspect an already normalized host path and report its current physical identity.
  inspect(canonicalPath: string): DirectoryInspection
  // Idempotently prepare the platform-managed default directory for a workspace and return its identity.
  // Existing directories without the platform ownership marker cannot be verified and report unavailable.
  ensureDefault(workspaceId: string, ownerId: string, displayName: string): DirectoryInspection
  // Optional local-web browsing capability. Implementations enforce approved roots and safe child entries.
  roots?(): readonly DirectoryIdentity[]
  listDirectories?(canonicalPath: string): readonly DirectoryIdentity[]
  parentDirectory?(canonicalPath: string, rootCanonicalPath: string): DirectoryIdentity | undefined
  contains?(rootCanonicalPath: string, canonicalPath: string): boolean
}

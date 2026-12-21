// Pure directory binding rules: physical identity, trust projection, policy resolution and root containment.
import type {
  DirectoryAvailability, DirectoryTrustState, IsolationPolicy, ResolvedMode,
} from './directory-repo.js'

export interface DirectoryIdentity {
  canonicalPath: string
  displayName: string
  volumeId: string
  objectId: string
}

// A stable fingerprint detects a different directory object appearing at the same path.
export function directoryIdentityFingerprint(volumeId: string, objectId: string): string {
  return `v1:${volumeId}:${objectId}`
}

export function sameDirectoryIdentity(expected: string, volumeId: string, objectId: string): boolean {
  return directoryIdentityFingerprint(volumeId, objectId) === expected
}

// Public views only expose the four contract trust states; availability is tracked separately.
export type PublicDirectoryTrust = 'trusted' | 'untrusted' | 'missing' | 'unavailable'

export function publicDirectoryTrust(
  authorization: Pick<{ trustState: DirectoryTrustState; availability: DirectoryAvailability }, 'trustState' | 'availability'>,
): PublicDirectoryTrust {
  if (authorization.availability === 'missing') return 'missing'
  if (authorization.availability === 'unavailable') return 'unavailable'
  return authorization.trustState === 'trusted' ? 'trusted' : 'untrusted'
}

// The declared view resolves to staging as the guaranteed baseline; Git worktree copies are
// selected per task at provision time (T06) and recorded in task_workspaces.mode.
export function resolveWorkspaceMode(_policy: IsolationPolicy): ResolvedMode {
  return 'staging'
}

function isWindowsPath(path: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(path) || path.startsWith('\\\\')
}

function pathParts(path: string, fold: boolean): string[] {
  let normalized = path.replace(/\\/g, '/')
  while (normalized.length > 1 && normalized.endsWith('/')) normalized = normalized.slice(0, -1)
  return normalized.split('/').filter(segment => segment.length > 0)
    .map(segment => fold ? segment.toLowerCase() : segment)
}

// Rejects different binding roots that contain one another; equal paths remain allowed for multi-space occupancy.
export function nestedBindingRoots(left: string, right: string): boolean {
  const leftFold = isWindowsPath(left)
  const rightFold = isWindowsPath(right)
  if (leftFold !== rightFold) return false
  const leftParts = pathParts(left, leftFold)
  const rightParts = pathParts(right, rightFold)
  const shared = Math.min(leftParts.length, rightParts.length)
  for (let index = 0; index < shared; index += 1) {
    if (leftParts[index] !== rightParts[index]) return false
  }
  return leftParts.length !== rightParts.length
}

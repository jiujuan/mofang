// Shared workspace plan validation primitives: trusted path checks, canonical directories and
// the write-capability gate. Both the staging and Git worktree validators consume these.
import { lstat, realpath } from 'node:fs/promises'
import { isAbsolute, relative, sep } from 'node:path'
import type { RuntimeKind } from '@mofang/contracts/internal'

export const maxPathLength = 4096

// Controlled workspace writes are verified only for Pi on a staging task copy: Pi's native tools
// stay behind the injected guard and Host policy, while worktree copies and other engines remain
// read-only until their write paths are verified.
export function workspaceWriteSupported(runtime: RuntimeKind, mode: 'staging' | 'worktree'): boolean {
  return runtime === 'pi' && mode === 'staging'
}

export function isUnder(parent: string, candidate: string) {
  const rel = relative(parent, candidate)
  return rel === '' || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep))
}

export function validPath(path: unknown): path is string {
  return typeof path === 'string' && path.length > 0 && path.length <= maxPathLength &&
    !path.includes('\0') && isAbsolute(path)
}

export async function canonicalDirectory(path: string): Promise<string | undefined> {
  try {
    const info = await lstat(path)
    if (!info.isDirectory() || info.isSymbolicLink()) return undefined
    const resolved = await realpath(path)
    const canonical = await lstat(resolved)
    return canonical.isDirectory() ? resolved : undefined
  } catch {
    return undefined
  }
}

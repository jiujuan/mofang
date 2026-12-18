// Execution-root path facts sent with tool requests; the Host re-validates them before deciding.
import { lstatSync } from 'node:fs'
import { join } from 'node:path'

/**
 * Returns relative prefixes of symlinks encountered while walking a workspace-relative path
 * under the execution root. Absolute paths, host paths and traversal never reach the filesystem.
 */
export function symlinkPrefixes(root: string | undefined, path: unknown): string[] {
  if (!root || typeof path !== 'string' || path.length === 0 || path.length > 4096) return []
  if (path.includes('\\') || path.startsWith('/') || /^[A-Za-z]:/.test(path)) return []
  const segments = path.split('/').filter(segment => segment.length > 0 && segment !== '.')
  if (segments.length === 0 || segments.includes('..')) return []
  const prefixes: string[] = []
  let current = root
  for (let index = 0; index < segments.length; index += 1) {
    current = join(current, segments[index]!)
    try {
      if (lstatSync(current).isSymbolicLink()) prefixes.push(segments.slice(0, index + 1).join('/'))
    } catch {
      break
    }
  }
  return prefixes
}

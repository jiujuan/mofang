// Node host adapter for directory inspection and platform-managed default directories.
// File-system identity and permission calls stay in the host process; platform-core only sees reported identities.
import { execFileSync } from 'node:child_process'
import {
  chmodSync, lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { basename, isAbsolute, join, relative, sep } from 'node:path'

const markerFileName = '.mofang-workspace.json'
const markerVersion = 1
const maxPathLength = 4096

export interface NodeDirectoryIdentity {
  canonicalPath: string
  displayName: string
  volumeId: string
  objectId: string
}

export type NodeDirectoryInspection =
  | { status: 'available'; identity: NodeDirectoryIdentity }
  | { status: 'missing' }
  | { status: 'unavailable' }

export interface NodeDirectoryHostOptions {
  /** Overrides the platform-managed root; defaults to ~/.mofang-ai/workspaces. */
  root?: string
}

function unavailable(): NodeDirectoryInspection {
  return { status: 'unavailable' }
}

function isSafeSegment(value: string) {
  return value.length > 0 && value.length <= 128 && value !== '.' && value !== '..' &&
    !/[\\/:*?"<>|]/.test(value) && !/\p{Cc}/u.test(value)
}

function isUnder(directory: string, root: string) {
  const offset = relative(root, directory)
  return offset === '' || (!isAbsolute(offset) && offset !== '..' && !offset.startsWith('..' + sep))
}

function samePath(left: string, right: string) {
  return process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right
}

function systemTool(name: string) {
  const systemRoot = process.env.SystemRoot ?? process.env.windir ?? 'C:\\Windows'
  return join(systemRoot, 'System32', name)
}

let cachedSid: string | undefined

function currentUserSid(): string {
  if (cachedSid) return cachedSid
  const output = execFileSync(systemTool('whoami.exe'), ['/user', '/fo', 'csv', '/nh'], {
    encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'],
  })
  const sid = /S-1-[0-9-]+/.exec(output)?.[0]
  if (!sid) throw new Error('Current user SID unavailable')
  cachedSid = sid
  return sid
}

function applyWindowsAcl(path: string, directory: boolean) {
  const sid = currentUserSid()
  const flags = directory ? '(OI)(CI)F' : 'F'
  execFileSync(systemTool('icacls.exe'), [
    path, '/inheritance:r', '/grant:r',
    `*${sid}:${flags}`, `*S-1-5-18:${flags}`, `*S-1-5-32-544:${flags}`, '/Q',
  ], { windowsHide: true, stdio: 'ignore' })
}

function restrictPermissions(root: string, target: string, marker: string) {
  try {
    if (process.platform === 'win32') {
      applyWindowsAcl(root, true)
      applyWindowsAcl(target, true)
      applyWindowsAcl(marker, false)
    } else {
      chmodSync(root, 0o700)
      chmodSync(target, 0o700)
      chmodSync(marker, 0o600)
    }
    return true
  } catch {
    return false
  }
}

function markerMatches(marker: string, workspaceId: string, ownerId: string) {
  try {
    const info = lstatSync(marker)
    if (!info.isFile() || info.isSymbolicLink()) return false
    const parsed: unknown = JSON.parse(readFileSync(marker, 'utf8'))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false
    const record = parsed as Record<string, unknown>
    return record.version === markerVersion && record.workspace_id === workspaceId && record.owner_id === ownerId
  } catch {
    return false
  }
}

export function createNodeDirectoryHost(options: NodeDirectoryHostOptions = {}) {
  const root = options.root ?? join(homedir(), '.mofang-ai', 'workspaces')

  function inspect(path: string): NodeDirectoryInspection {
    if (typeof path !== 'string' || path.length === 0 || path.length > maxPathLength || !isAbsolute(path)) {
      return unavailable()
    }
    let canonicalPath: string
    try {
      canonicalPath = realpathSync.native(path)
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === 'ENOENT' ? { status: 'missing' } : unavailable()
    }
    try {
      const info = statSync(canonicalPath, { bigint: true })
      // Directory identity must reliably detect same-path replacement; reject file systems without inode numbers.
      if (!info.isDirectory() || info.ino === 0n) return unavailable()
      return {
        status: 'available',
        identity: {
          canonicalPath,
          displayName: basename(canonicalPath) || canonicalPath,
          volumeId: info.dev.toString(),
          objectId: info.ino.toString(),
        },
      }
    } catch {
      return unavailable()
    }
  }

  function ensureDefault(workspaceId: string, ownerId: string, displayName: string): NodeDirectoryInspection {
    if (!isSafeSegment(workspaceId) || typeof ownerId !== 'string' || ownerId.length === 0 ||
        ownerId.length > 512 || !isAbsolute(root)) {
      return unavailable()
    }
    try {
      let rootReal: string
      try {
        const info = lstatSync(root)
        if (!info.isDirectory() || info.isSymbolicLink()) return unavailable()
        rootReal = realpathSync.native(root)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return unavailable()
        mkdirSync(root, { recursive: true, mode: 0o700 })
        rootReal = realpathSync.native(root)
      }
      const target = join(rootReal, workspaceId)
      const marker = join(target, markerFileName)
      let targetExists = true
      try {
        const info = lstatSync(target)
        if (!info.isDirectory() || info.isSymbolicLink()) return unavailable()
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return unavailable()
        targetExists = false
      }
      if (!targetExists) {
        mkdirSync(target, { mode: 0o700 })
        try {
          writeFileSync(marker, JSON.stringify({ version: markerVersion, workspace_id: workspaceId, owner_id: ownerId }), {
            encoding: 'utf8', mode: 0o600, flag: 'wx',
          })
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
            rmSync(target, { recursive: true, force: true })
            return unavailable()
          }
        }
        if (!restrictPermissions(rootReal, target, marker)) {
          rmSync(target, { recursive: true, force: true })
          return unavailable()
        }
      } else if (!markerMatches(marker, workspaceId, ownerId)) {
        // Never adopt a pre-existing directory without the platform ownership marker.
        return unavailable()
      }
      const real = realpathSync.native(target)
      if (!isUnder(real, rootReal) || !samePath(real, target)) return unavailable()
      const inspection = inspect(real)
      if (inspection.status !== 'available') return inspection
      const name = typeof displayName === 'string' && displayName.trim().length > 0
        ? displayName.trim() : inspection.identity.displayName
      return { status: 'available', identity: { ...inspection.identity, displayName: name } }
    } catch {
      return unavailable()
    }
  }

  return { inspect, ensureDefault }
}

// Shared task-copy layout helpers for the Node workspace providers: safe path segments, private
// directory/file primitives, workspace markers and per-turn root preparation. Git and copy I/O
// stay in the concrete providers; this module only holds the layout rules both modes share.
import { createHash, randomUUID } from 'node:crypto'
import { chmodSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, sep } from 'node:path'
import type {
  WorkspaceFailureCode, WorkspaceInputFile, WorkspaceLimits, WorkspaceMode,
} from '@mofang/platform-core/dependencies'

export const defaultLimits: WorkspaceLimits = { maxFiles: 10_000, maxBytes: 512 * 1024 * 1024 }
export const maxDepth = 64
export const safeSegment = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/
export const reservedName = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i

// Host-side marker for a task copy. Worktree copies add the fixed commit and the repository root
// needed for later worktree removal and reference cleanup.
export interface WorkspaceMarker {
  version: number
  taskId: string
  directoryVersionId: string
  mode: WorkspaceMode
  commit?: string
  repositoryRoot?: string
}

const commitShaPattern = /^[0-9a-f]{40}$/

export function failure(code: WorkspaceFailureCode): never {
  throw Object.assign(new Error(code), { code })
}

export function checkSegment(value: string, label: string) {
  if (typeof value !== 'string' || !safeSegment.test(value) || value === '.' || value === '..' || reservedName.test(value)) {
    failure('WORKSPACE_PROVISION_FAILED')
  }
  if (label.length === 0) failure('WORKSPACE_PROVISION_FAILED')
}

export function assertSafeRelative(relPath: string) {
  if (!relPath || relPath.includes('\0') || relPath.includes('/') || relPath.includes('\\') ||
      relPath === '.' || relPath === '..') {
    failure('WORKSPACE_PATH_REJECTED')
  }
}

export function isUnder(root: string, candidate: string) {
  const offset = relative(root, candidate)
  return offset === '' || (!isAbsolute(offset) && offset !== '..' && !offset.startsWith('..' + sep))
}

export function assertDirectory(path: string) {
  try {
    const info = lstatSync(path)
    if (!info.isDirectory() || info.isSymbolicLink()) failure('WORKSPACE_PROVISION_FAILED')
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && (error as { code?: unknown }).code === 'WORKSPACE_PROVISION_FAILED') {
      throw error
    }
    failure('WORKSPACE_PROVISION_FAILED')
  }
}

export function sha256(data: Uint8Array | string) {
  return createHash('sha256').update(data).digest('hex')
}

export function ensurePrivateDir(path: string) {
  mkdirSync(path, { recursive: true, mode: 0o700 })
  try { chmodSync(path, 0o700) } catch { /* Windows ACLs are applied by the host directory adapter. */ }
}

export function writePrivateFile(destination: string, body: Uint8Array | string) {
  const temporary = join(dirname(destination), randomUUID() + '.partial')
  try {
    writeFileSync(temporary, body, { mode: 0o600, flag: 'wx' })
    renameSync(temporary, destination)
  } catch {
    try { rmSync(temporary, { force: true }) } catch { /* Ignore cleanup failure. */ }
    throw new Error('workspace_write_failed')
  }
}

export function readWorkspaceMarker(taskDir: string): WorkspaceMarker | undefined {
  try {
    const markerPath = join(taskDir, '.copy.json')
    const info = lstatSync(markerPath)
    if (!info.isFile() || info.isSymbolicLink()) return undefined
    const parsed: unknown = JSON.parse(readFileSync(markerPath, 'utf8'))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined
    const record = parsed as Record<string, unknown>
    if (record.version !== 1 || typeof record.taskId !== 'string' ||
        typeof record.directoryVersionId !== 'string') return undefined
    if (record.mode !== 'staging' && record.mode !== 'worktree') return undefined
    const marker: WorkspaceMarker = {
      version: 1, taskId: record.taskId, directoryVersionId: record.directoryVersionId, mode: record.mode,
    }
    if (typeof record.commit === 'string' && commitShaPattern.test(record.commit)) marker.commit = record.commit
    if (typeof record.repositoryRoot === 'string' && record.repositoryRoot.length > 0) {
      marker.repositoryRoot = record.repositoryRoot
    }
    if (marker.mode === 'worktree' && !marker.commit) return undefined
    return marker
  } catch {
    return undefined
  }
}

export function writeWorkspaceMarker(taskDir: string, marker: WorkspaceMarker) {
  writePrivateFile(join(taskDir, '.copy.json'), JSON.stringify(marker))
}

export function removeTreeQuietly(path: string) {
  try {
    if (lstatSync(path, { throwIfNoEntry: false })) rmSync(path, { recursive: true, force: true })
  } catch {
    // Best effort; a later sweep or cleanup retries.
  }
}

// Creates the per-turn roots shared by both copy modes: isolated execution environment, read-only
// inputs and the candidate output area for the current turn.
export function ensureTurnRoots(turnsRoot: string, executionId: string): {
  turnDir: string
  executionRoot: string
  inputsRoot: string
  outputRoot: string
} {
  checkSegment(executionId, 'executionId')
  ensurePrivateDir(turnsRoot)
  const turnDir = join(turnsRoot, executionId)
  removeTreeQuietly(turnDir)
  const executionRoot = join(turnDir, 'execution')
  const inputsRoot = join(turnDir, 'inputs')
  const outputRoot = join(turnDir, 'output')
  for (const directory of [executionRoot, inputsRoot, outputRoot]) ensurePrivateDir(directory)
  for (const name of ['home', 'temp', 'config']) ensurePrivateDir(join(executionRoot, name))
  return { turnDir, executionRoot, inputsRoot, outputRoot }
}

// Writes verified input objects read-only into the turn inputs root, deduplicating colliding names.
export function materializeTurnInputs(
  inputsRoot: string,
  inputs: readonly WorkspaceInputFile[],
  readInput: (objectRef: string, sha256: string, sizeBytes: number) => Uint8Array,
) {
  const usedNames = new Set<string>()
  for (const [index, file] of inputs.entries()) {
    let name = file.name
    try {
      assertSafeRelative(name)
      if (reservedName.test(name)) failure('WORKSPACE_PATH_REJECTED')
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error && (error as { code?: unknown }).code === 'WORKSPACE_PATH_REJECTED') {
        throw error
      }
      failure('WORKSPACE_PATH_REJECTED')
    }
    if (usedNames.has(name.toLowerCase())) name = index + '-' + name
    usedNames.add(name.toLowerCase())
    let bytes: Uint8Array
    try {
      bytes = readInput(file.objectRef, file.sha256, file.sizeBytes)
    } catch {
      failure('WORKSPACE_PROVISION_FAILED')
    }
    if (bytes.length !== file.sizeBytes || sha256(bytes) !== file.sha256) failure('WORKSPACE_PROVISION_FAILED')
    const destination = join(inputsRoot, name)
    writeFileSync(destination, bytes, { mode: 0o400, flag: 'wx' })
    // Read-only inputs stay immutable for the executing process.
    try { chmodSync(destination, 0o400) } catch { /* Windows read-only bit may be unavailable on some volumes. */ }
  }
}

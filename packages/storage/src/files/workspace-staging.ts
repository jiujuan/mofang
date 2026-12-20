// Node host adapter for the ExecutionWorkspaceProvider port: private task copies, per-turn roots,
// pre-turn baselines, sealed change manifests and retention cleanup. All file I/O stays in this
// storage adapter; platform-core only sees the port and sanitized failure codes.
import { createHash, randomUUID } from 'node:crypto'
import {
  chmodSync, constants, copyFileSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync,
  rmSync, statSync, writeFileSync,
} from 'node:fs'
import { dirname, isAbsolute, join, relative, sep } from 'node:path'
import type {
  CleanupWorkspaceInput, ExecutionWorkspaceProvider, PrepareTurnWorkspaceInput, ProvisionWorkspaceInput,
  PruneWorkspacesInput, RestoreTurnWorkspaceInput, SealedChangeManifest, SealTurnWorkspaceInput,
  TaskWorkspaceLocation, TurnWorkspacePreparation, WorkspaceChangeSummary, WorkspaceFailureCode, WorkspaceLimits,
  WorkspacePlan,
} from '@mofang/platform-core/dependencies'

const defaultLimits: WorkspaceLimits = { maxFiles: 10_000, maxBytes: 512 * 1024 * 1024 }
const maxDepth = 64
const safeSegment = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/
const reservedName = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i
const ignoredNames = new Set([
  '.git', 'node_modules', '.mofang', '.cache', '.turbo', '.next', '.venv', 'venv', '__pycache__',
  '.pytest_cache', 'coverage',
])
const credentialNames = new Set(['.npmrc', '.netrc', 'id_rsa', 'id_ed25519', 'credentials.json'])
const ignoreFileName = '.mofangignore'

export interface NodeWorkspaceStagingOptions {
  /** Platform-managed private root; task copies and turn directories stay beneath it. */
  root: string
  /** Reads a verified input object (objectRef, sha256, sizeBytes) from the immutable input store. */
  readInput: (objectRef: string, sha256: string, sizeBytes: number) => Uint8Array
  limits?: Partial<WorkspaceLimits>
}

interface CopyBudget {
  files: number
  bytes: number
  limits: WorkspaceLimits
}

interface IgnoreRule {
  regex: RegExp
  directoryOnly: boolean
  anchored: boolean
}

function failure(code: WorkspaceFailureCode): never {
  throw Object.assign(new Error(code), { code })
}

function checkSegment(value: string, label: string) {
  if (typeof value !== 'string' || !safeSegment.test(value) || value === '.' || value === '..' || reservedName.test(value)) {
    failure('WORKSPACE_PROVISION_FAILED')
  }
  if (label.length === 0) failure('WORKSPACE_PROVISION_FAILED')
}

function assertSafeRelative(relPath: string) {
  if (!relPath || relPath.includes('\0') || relPath.includes('/') || relPath.includes('\\') ||
      relPath === '.' || relPath === '..') {
    failure('WORKSPACE_PATH_REJECTED')
  }
}

function isUnder(root: string, candidate: string) {
  const offset = relative(root, candidate)
  return offset === '' || (!isAbsolute(offset) && offset !== '..' && !offset.startsWith('..' + sep))
}

function assertDirectory(path: string) {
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

function sha256(data: Uint8Array | string) {
  return createHash('sha256').update(data).digest('hex')
}

function globToRegex(pattern: string) {
  let result = ''
  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern.charAt(index)
    if (char === '*') {
      if (pattern[index + 1] === '*') {
        result += '.*'
        index += 1
      } else {
        result += '[^/]*'
      }
    } else if (char === '?') {
      result += '[^/]'
    } else if ('\\^$+.()|{}[]'.includes(char)) {
      result += '\\' + char
    } else {
      result += char
    }
  }
  return result
}

function parseIgnoreRules(sourceRoot: string): IgnoreRule[] {
  let text: string
  try {
    const info = lstatSync(join(sourceRoot, ignoreFileName))
    if (!info.isFile() || info.isSymbolicLink()) return []
    text = readFileSync(join(sourceRoot, ignoreFileName), 'utf8')
  } catch {
    return []
  }
  const rules: IgnoreRule[] = []
  for (const raw of text.split(/\r?\n/)) {
    let line = raw.trim()
    if (!line || line.startsWith('#')) continue
    let negated = false
    if (line.startsWith('!')) {
      negated = true
      line = line.slice(1).trim()
    }
    if (!line || negated) continue
    const directoryOnly = line.endsWith('/')
    if (directoryOnly) line = line.slice(0, -1)
    const anchored = line.startsWith('/') || line.includes('/')
    if (line.startsWith('/')) line = line.slice(1)
    if (!line) continue
    const regex = new RegExp(anchored ? '^' + globToRegex(line) + '$' : '(?:^|/)' + globToRegex(line) + '$')
    rules.push({ regex, directoryOnly, anchored })
  }
  return rules
}

function ignoredByRules(relPath: string, isDirectory: boolean, rules: readonly IgnoreRule[]) {
  for (const rule of rules) {
    if (rule.directoryOnly && !isDirectory) continue
    if (rule.regex.test(relPath)) return true
  }
  return false
}

function defaultIgnored(name: string, isDirectory: boolean) {
  if (ignoredNames.has(name) && isDirectory) return true
  if (name === ignoreFileName || name === '.mofang-workspace.json') return true
  if (credentialNames.has(name)) return true
  if (name === '.env' || name.startsWith('.env.')) return true
  if (name.endsWith('.pem') || name.endsWith('.key')) return true
  return false
}

function ensurePrivateDir(path: string) {
  mkdirSync(path, { recursive: true, mode: 0o700 })
  try { chmodSync(path, 0o700) } catch { /* Windows ACLs are applied by the host directory adapter. */ }
}

// Copies only approved regular files and directories. Links, junctions and special entries are rejected,
// shared hard links are excluded, ignored names and .mofangignore patterns are skipped, and the file and
// byte budgets are enforced before any destination file is created.
function copyTreeSafe(sourceRoot: string, destinationRoot: string, limits: WorkspaceLimits, ignoreRules: readonly IgnoreRule[] | null) {
  const budget: CopyBudget = { files: 0, bytes: 0, limits }
  ensurePrivateDir(destinationRoot)
  const visit = (sourceDir: string, destinationDir: string, relativeDir: string, depth: number) => {
    if (depth > maxDepth) failure('WORKSPACE_PATH_REJECTED')
    let entries
    try {
      entries = readdirSync(sourceDir, { withFileTypes: true })
    } catch {
      failure('WORKSPACE_PROVISION_FAILED')
    }
    for (const entry of entries) {
      const name = entry.name
      if (name.includes('\0') || reservedName.test(name)) failure('WORKSPACE_PATH_REJECTED')
      const sourcePath = join(sourceDir, name)
      const relativePath = relativeDir ? relativeDir + '/' + name : name
      let info
      try {
        info = lstatSync(sourcePath)
      } catch {
        failure('WORKSPACE_PROVISION_FAILED')
      }
      if (info.isSymbolicLink()) failure('WORKSPACE_PATH_REJECTED')
      const isDirectory = info.isDirectory()
      const isFile = info.isFile()
      if (!isDirectory && !isFile) failure('WORKSPACE_PATH_REJECTED')
      if (defaultIgnored(name, isDirectory)) continue
      if (ignoreRules && ignoredByRules(relativePath, isDirectory, ignoreRules)) continue
      const destinationPath = join(destinationDir, name)
      if (isDirectory) {
        ensurePrivateDir(destinationPath)
        visit(sourcePath, destinationPath, relativePath, depth + 1)
        continue
      }
      // Shared hard links are excluded rather than copied with shared write semantics.
      if (info.nlink > 1) continue
      budget.files += 1
      budget.bytes += info.size
      if (budget.files > budget.limits.maxFiles || budget.bytes > budget.limits.maxBytes) {
        failure('WORKSPACE_LIMIT_EXCEEDED')
      }
      try {
        // COPYFILE_FICLONE falls back to a plain copy on platforms without reflink support.
        copyFileSync(sourcePath, destinationPath, constants.COPYFILE_FICLONE)
      } catch {
        try {
          copyFileSync(sourcePath, destinationPath, constants.COPYFILE_EXCL)
        } catch {
          failure('WORKSPACE_PROVISION_FAILED')
        }
      }
      try { chmodSync(destinationPath, (statSync(sourcePath).mode & 0o777) | 0o600) } catch { /* Best effort. */ }
    }
  }
  visit(sourceRoot, destinationRoot, '', 0)
}

function walkFiles(root: string): Map<string, { sha256: string; size: number }> {
  const files = new Map<string, { sha256: string; size: number }>()
  const visit = (directory: string, relativeDir: string, depth: number) => {
    if (depth > maxDepth) failure('WORKSPACE_PATH_REJECTED')
    let entries
    try {
      entries = readdirSync(directory, { withFileTypes: true })
    } catch {
      failure('WORKSPACE_PROVISION_FAILED')
    }
    for (const entry of entries) {
      const sourcePath = join(directory, entry.name)
      const relativePath = relativeDir ? relativeDir + '/' + entry.name : entry.name
      let info
      try {
        info = lstatSync(sourcePath)
      } catch {
        failure('WORKSPACE_PROVISION_FAILED')
      }
      if (info.isSymbolicLink()) failure('WORKSPACE_PATH_REJECTED')
      if (info.isDirectory()) {
        visit(sourcePath, relativePath, depth + 1)
      } else if (info.isFile()) {
        if (info.size > defaultLimits.maxBytes) failure('WORKSPACE_LIMIT_EXCEEDED')
        const body = readFileSync(sourcePath)
        files.set(relativePath, { sha256: sha256(body), size: body.length })
      } else {
        failure('WORKSPACE_PATH_REJECTED')
      }
    }
  }
  visit(root, '', 0)
  return files
}

function readMarker(taskDir: string): { version: number; taskId: string; directoryVersionId: string; mode: string } | undefined {
  try {
    const markerPath = join(taskDir, '.copy.json')
    const info = lstatSync(markerPath)
    if (!info.isFile() || info.isSymbolicLink()) return undefined
    const parsed: unknown = JSON.parse(readFileSync(markerPath, 'utf8'))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined
    const record = parsed as Record<string, unknown>
    if (record.version !== 1 || typeof record.taskId !== 'string' ||
        typeof record.directoryVersionId !== 'string' || record.mode !== 'staging') return undefined
    return record as { version: number; taskId: string; directoryVersionId: string; mode: string }
  } catch {
    return undefined
  }
}

function writePrivateFile(destination: string, body: Uint8Array | string) {
  const temporary = join(dirname(destination), randomUUID() + '.partial')
  try {
    writeFileSync(temporary, body, { mode: 0o600, flag: 'wx' })
    renameSync(temporary, destination)
  } catch {
    try { rmSync(temporary, { force: true }) } catch { /* Ignore cleanup failure. */ }
    throw new Error('workspace_write_failed')
  }
}

export function createNodeWorkspaceStagingProvider(options: NodeWorkspaceStagingOptions): ExecutionWorkspaceProvider {
  if (typeof options.root !== 'string' || !isAbsolute(options.root)) failure('WORKSPACE_PROVISION_FAILED')
  const limits: WorkspaceLimits = {
    maxFiles: options.limits?.maxFiles ?? defaultLimits.maxFiles,
    maxBytes: options.limits?.maxBytes ?? defaultLimits.maxBytes,
  }

  function rootReal() {
    ensurePrivateDir(options.root)
    return realpathSync.native(options.root)
  }

  function taskPaths(taskId: string) {
    checkSegment(taskId, 'taskId')
    const root = rootReal()
    const taskDir = join(root, 'tasks', taskId)
    return {
      root, taskDir, copy: join(taskDir, 'copy'), baselines: join(taskDir, 'baselines'),
      turns: join(taskDir, 'turns'), sealed: join(taskDir, 'sealed'),
    }
  }

  function assertCopyReady(paths: ReturnType<typeof taskPaths>, taskId: string) {
    assertDirectory(paths.taskDir)
    assertDirectory(paths.copy)
    const marker = readMarker(paths.taskDir)
    if (!marker || marker.taskId !== taskId) failure('WORKSPACE_PROVISION_FAILED')
    return marker
  }

  async function provision(input: ProvisionWorkspaceInput): Promise<TaskWorkspaceLocation> {
    checkSegment(input.taskId, 'taskId')
    if (typeof input.directoryVersionId !== 'string' || !input.directoryVersionId.trim()) {
      failure('WORKSPACE_PROVISION_FAILED')
    }
    if (typeof input.sourcePath !== 'string' || !isAbsolute(input.sourcePath)) failure('WORKSPACE_PROVISION_FAILED')
    let source: string
    try {
      source = realpathSync.native(input.sourcePath)
      const info = lstatSync(source)
      if (!info.isDirectory() || info.isSymbolicLink()) failure('WORKSPACE_PROVISION_FAILED')
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error && (error as { code?: unknown }).code === 'WORKSPACE_PROVISION_FAILED') {
        throw error
      }
      failure('WORKSPACE_PROVISION_FAILED')
    }
    const paths = taskPaths(input.taskId)
    const marker = readMarker(paths.taskDir)
    if (marker && marker.taskId === input.taskId && marker.directoryVersionId === input.directoryVersionId) {
      try {
        assertDirectory(paths.copy)
        return { taskId: input.taskId, mode: 'staging', workRoot: paths.copy }
      } catch {
        // Incomplete or corrupted copy: rebuild from the bound directory below.
      }
    }
    if (lstatSync(paths.taskDir, { throwIfNoEntry: false })) rmSync(paths.taskDir, { recursive: true, force: true })
    ensurePrivateDir(paths.taskDir)
    const ignoreRules = parseIgnoreRules(source)
    const temporary = join(paths.taskDir, 'copy.tmp-' + randomUUID())
    try {
      copyTreeSafe(source, temporary, limits, ignoreRules)
      renameSync(temporary, paths.copy)
      writePrivateFile(join(paths.taskDir, '.copy.json'), JSON.stringify({
        version: 1, taskId: input.taskId, directoryVersionId: input.directoryVersionId, mode: 'staging',
      }))
    } catch (error) {
      try { rmSync(temporary, { recursive: true, force: true }) } catch { /* Best effort. */ }
      throw error
    }
    return { taskId: input.taskId, mode: 'staging', workRoot: paths.copy }
  }

  async function rebuild(input: ProvisionWorkspaceInput): Promise<TaskWorkspaceLocation> {
    checkSegment(input.taskId, 'taskId')
    const root = rootReal()
    const taskDir = join(root, 'tasks', input.taskId)
    if (lstatSync(taskDir, { throwIfNoEntry: false })) rmSync(taskDir, { recursive: true, force: true })
    return provision(input)
  }

  async function prepareTurn(input: PrepareTurnWorkspaceInput): Promise<TurnWorkspacePreparation> {
    checkSegment(input.taskId, 'taskId')
    checkSegment(input.executionId, 'executionId')
    checkSegment(input.turnId, 'turnId')
    if (input.accessMode !== 'read_only' && input.accessMode !== 'workspace_write') {
      failure('WORKSPACE_EDIT_UNSUPPORTED')
    }
    const paths = taskPaths(input.taskId)
    assertCopyReady(paths, input.taskId)
    const effectiveLimits: WorkspaceLimits = {
      maxFiles: input.limits?.maxFiles ?? limits.maxFiles,
      maxBytes: input.limits?.maxBytes ?? limits.maxBytes,
    }
    const baselineRef = 'bl-' + input.executionId
    ensurePrivateDir(paths.baselines)
    const baselinePath = join(paths.baselines, baselineRef)
    if (lstatSync(baselinePath, { throwIfNoEntry: false })) rmSync(baselinePath, { recursive: true, force: true })
    const baselineTemp = join(paths.baselines, baselineRef + '.tmp-' + randomUUID())
    try {
      copyTreeSafe(paths.copy, baselineTemp, effectiveLimits, null)
      renameSync(baselineTemp, baselinePath)
    } catch (error) {
      try { rmSync(baselineTemp, { recursive: true, force: true }) } catch { /* Best effort. */ }
      throw error
    }

    ensurePrivateDir(paths.turns)
    const turnDir = join(paths.turns, input.executionId)
    if (lstatSync(turnDir, { throwIfNoEntry: false })) rmSync(turnDir, { recursive: true, force: true })
    const executionRoot = join(turnDir, 'execution')
    const inputsRoot = join(turnDir, 'inputs')
    const outputRoot = join(turnDir, 'output')
    for (const directory of [executionRoot, inputsRoot, outputRoot]) ensurePrivateDir(directory)
    for (const name of ['home', 'temp', 'config']) ensurePrivateDir(join(executionRoot, name))

    const usedNames = new Set<string>()
    for (const [index, file] of input.inputs.entries()) {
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
        bytes = options.readInput(file.objectRef, file.sha256, file.sizeBytes)
      } catch {
        failure('WORKSPACE_PROVISION_FAILED')
      }
      if (bytes.length !== file.sizeBytes || sha256(bytes) !== file.sha256) failure('WORKSPACE_PROVISION_FAILED')
      const destination = join(inputsRoot, name)
      writeFileSync(destination, bytes, { mode: 0o400, flag: 'wx' })
      // Read-only inputs stay immutable for the executing process.
      try { chmodSync(destination, 0o400) } catch { /* Windows read-only bit may be unavailable on some volumes. */ }
    }

    const plan: WorkspacePlan = {
      mode: 'staging', work_root: paths.copy, execution_root: executionRoot,
      inputs_root: inputsRoot, output_root: outputRoot, access_mode: input.accessMode,
    }
    return { baselineRef, plan }
  }

  async function sealTurn(input: SealTurnWorkspaceInput): Promise<SealedChangeManifest> {
    checkSegment(input.taskId, 'taskId')
    checkSegment(input.executionId, 'executionId')
    checkSegment(input.baselineRef, 'baselineRef')
    const paths = taskPaths(input.taskId)
    assertCopyReady(paths, input.taskId)
    const baselinePath = join(paths.baselines, input.baselineRef)
    assertDirectory(baselinePath)
    const sealedDir = join(paths.sealed, input.executionId)
    const manifestPath = join(sealedDir, 'manifest.json')
    if (lstatSync(manifestPath, { throwIfNoEntry: false })) {
      // Sealed manifests are immutable; repeated seal calls return the recorded manifest.
      try {
        const info = lstatSync(manifestPath)
        if (!info.isFile() || info.isSymbolicLink()) failure('WORKSPACE_PROVISION_FAILED')
        const body = readFileSync(manifestPath, 'utf8')
        const parsed = JSON.parse(body) as { baseline_ref?: unknown; summary?: WorkspaceChangeSummary }
        if (parsed.baseline_ref !== input.baselineRef || !parsed.summary) failure('WORKSPACE_PROVISION_FAILED')
        return {
          manifestRef: relative(paths.root, manifestPath).split(sep).join('/'),
          manifestDigest: sha256(body), summary: parsed.summary,
        }
      } catch (error) {
        if (error && typeof error === 'object' && 'code' in error && (error as { code?: unknown }).code === 'WORKSPACE_PROVISION_FAILED') {
          throw error
        }
        failure('WORKSPACE_PROVISION_FAILED')
      }
    }
    const baselineFiles = walkFiles(baselinePath)
    const currentFiles = walkFiles(paths.copy)
    const items: {
      path: string
      operation: 'added' | 'modified' | 'deleted'
      type: 'file'
      sha256?: string
      size_bytes?: number
      baseline_sha256?: string
    }[] = []
    const summary: WorkspaceChangeSummary = { added: 0, modified: 0, deleted: 0, total: 0 }
    const blobRoot = join(sealedDir, 'blobs')
    const storeBlob = (hash: string, sourcePath: string) => {
      ensurePrivateDir(blobRoot)
      const destination = join(blobRoot, hash)
      if (lstatSync(destination, { throwIfNoEntry: false })) return
      try {
        writePrivateFile(destination, readFileSync(sourcePath))
      } catch {
        failure('WORKSPACE_PROVISION_FAILED')
      }
    }
    const allPaths = [...new Set([...baselineFiles.keys(), ...currentFiles.keys()])].sort()
    for (const relPath of allPaths) {
      const before = baselineFiles.get(relPath)
      const after = currentFiles.get(relPath)
      if (!before && after) {
        items.push({ path: relPath, operation: 'added', type: 'file', sha256: after.sha256, size_bytes: after.size })
        storeBlob(after.sha256, join(paths.copy, relPath))
        summary.added += 1
      } else if (before && !after) {
        items.push({ path: relPath, operation: 'deleted', type: 'file', baseline_sha256: before.sha256 })
        summary.deleted += 1
      } else if (before && after && before.sha256 !== after.sha256) {
        items.push({
          path: relPath, operation: 'modified', type: 'file', sha256: after.sha256,
          size_bytes: after.size, baseline_sha256: before.sha256,
        })
        storeBlob(after.sha256, join(paths.copy, relPath))
        summary.modified += 1
      }
    }
    summary.total = summary.added + summary.modified + summary.deleted
    const manifest = JSON.stringify({
      schema_version: 1, task_id: input.taskId, execution_id: input.executionId,
      baseline_ref: input.baselineRef, items, summary,
    })
    ensurePrivateDir(sealedDir)
    try {
      writePrivateFile(manifestPath, manifest)
    } catch {
      failure('WORKSPACE_PROVISION_FAILED')
    }
    return {
      manifestRef: relative(paths.root, manifestPath).split(sep).join('/'),
      manifestDigest: sha256(manifest), summary,
    }
  }

  async function restoreTurn(input: RestoreTurnWorkspaceInput): Promise<void> {
    checkSegment(input.taskId, 'taskId')
    checkSegment(input.executionId, 'executionId')
    checkSegment(input.baselineRef, 'baselineRef')
    const paths = taskPaths(input.taskId)
    assertDirectory(paths.taskDir)
    const baselinePath = join(paths.baselines, input.baselineRef)
    assertDirectory(baselinePath)
    const temporary = join(paths.taskDir, 'copy.restore-' + randomUUID())
    try {
      copyTreeSafe(baselinePath, temporary, limits, null)
      if (lstatSync(paths.copy, { throwIfNoEntry: false })) rmSync(paths.copy, { recursive: true, force: true })
      renameSync(temporary, paths.copy)
    } catch (error) {
      try { rmSync(temporary, { recursive: true, force: true }) } catch { /* Best effort. */ }
      if (error && typeof error === 'object' && 'code' in error) throw error
      failure('WORKSPACE_PROVISION_FAILED')
    }
  }

  async function cleanup(input: CleanupWorkspaceInput): Promise<void> {
    checkSegment(input.taskId, 'taskId')
    const root = rootReal()
    const taskDir = join(root, 'tasks', input.taskId)
    if (!isUnder(root, taskDir)) failure('WORKSPACE_PATH_REJECTED')
    if (!lstatSync(taskDir, { throwIfNoEntry: false })) return
    try {
      rmSync(taskDir, { recursive: true, force: true })
    } catch {
      failure('WORKSPACE_PROVISION_FAILED')
    }
  }

  async function pruneOrphans(input: PruneWorkspacesInput): Promise<void> {
    const root = rootReal()
    const tasksDir = join(root, 'tasks')
    if (!lstatSync(tasksDir, { throwIfNoEntry: false })) return
    const active = new Set(input.activeTaskIds)
    let entries
    try {
      entries = readdirSync(tasksDir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || active.has(entry.name)) continue
      const target = join(tasksDir, entry.name)
      try {
        const info = lstatSync(target)
        if (!info.isDirectory() || info.isSymbolicLink() || info.mtimeMs > input.before) continue
        rmSync(target, { recursive: true, force: true })
      } catch {
        // Orphan pruning is best effort; the next sweep retries.
      }
    }
  }

  return { provision, rebuild, prepareTurn, sealTurn, restoreTurn, cleanup, pruneOrphans }
}

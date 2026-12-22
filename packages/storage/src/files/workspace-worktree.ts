// Node host adapter routing task copies between staging and Git worktree modes. Eligible bound
// directories (clean Git repository root, constrained filters) receive a detached worktree with
// per-turn reference sealing; everything else falls back to the staging provider, and sealed
// manifests stay in the shared layout consumed by the T05 write-back flow.
import { chmodSync, lstatSync, readFileSync, readdirSync, realpathSync, rmSync } from 'node:fs'
import { isAbsolute, join, relative, sep } from 'node:path'
import type {
  CleanupWorkspaceInput, ExecutionWorkspaceProvider, GitWorkspaceHost, PrepareTurnWorkspaceInput,
  ProvisionWorkspaceInput, PruneWorkspacesInput, RestoreTurnWorkspaceInput, SealedChangeManifest,
  SealTurnWorkspaceInput, TaskWorkspaceLocation, TurnWorkspacePreparation, WorkspaceChangeSummary,
  WorkspacePlan,
} from '@mofang/platform-core/dependencies'
import {
  assertDirectory, checkSegment, ensurePrivateDir, ensureTurnRoots, failure, isUnder, materializeTurnInputs,
  readWorkspaceMarker, removeTreeQuietly, sha256, writePrivateFile, writeWorkspaceMarker,
  type WorkspaceMarker,
} from './workspace-layout.js'
import { createNodeWorkspaceStagingProvider, type NodeWorkspaceStagingOptions } from './workspace-staging.js'

const commitShaPattern = /^[0-9a-f]{40}$/
const turnSidecarName = '.turn.json'

export interface NodeWorkspaceProviderOptions extends NodeWorkspaceStagingOptions {
  /** Restricted Git host; when absent every task copy uses staging. */
  git?: GitWorkspaceHost
}

interface TurnSidecar {
  version: number
  turnNo: number
  baselineRef: string
}

function isCommitSha(value: unknown): value is string {
  return typeof value === 'string' && commitShaPattern.test(value)
}

function assertGitWorktree(worktreePath: string) {
  try {
    const info = lstatSync(join(worktreePath, '.git'))
    if (!info.isFile() || info.isSymbolicLink()) failure('WORKSPACE_PROVISION_FAILED')
    assertDirectory(worktreePath)
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && String((error as { code?: unknown }).code).startsWith('WORKSPACE_')) {
      throw error
    }
    failure('WORKSPACE_PROVISION_FAILED')
  }
}

function readManifestBody(manifestPath: string): string {
  const info = lstatSync(manifestPath)
  if (!info.isFile() || info.isSymbolicLink()) failure('WORKSPACE_PROVISION_FAILED')
  try {
    return readFileSync(manifestPath, 'utf8')
  } catch {
    failure('WORKSPACE_PROVISION_FAILED')
  }
}

// The sidecar records the turn number and baseline commit so sealing can name the turn reference
// without extending the provider port.
function readSidecar(taskDir: string, executionId: string): TurnSidecar {
  try {
    const sidecarPath = join(taskDir, 'turns', executionId, turnSidecarName)
    const info = lstatSync(sidecarPath)
    if (!info.isFile() || info.isSymbolicLink()) failure('WORKSPACE_PROVISION_FAILED')
    const parsed: unknown = JSON.parse(readFileSync(sidecarPath, 'utf8'))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) failure('WORKSPACE_PROVISION_FAILED')
    const record = parsed as Record<string, unknown>
    if (record.version !== 1 || !Number.isInteger(record.turn_no) || (record.turn_no as number) <= 0 ||
        typeof record.baseline_ref !== 'string' || !commitShaPattern.test(record.baseline_ref)) {
      failure('WORKSPACE_PROVISION_FAILED')
    }
    return { version: 1, turnNo: record.turn_no as number, baselineRef: record.baseline_ref }
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && String((error as { code?: unknown }).code).startsWith('WORKSPACE_')) {
      throw error
    }
    failure('WORKSPACE_PROVISION_FAILED')
  }
}

export function createNodeWorkspaceProvider(options: NodeWorkspaceProviderOptions): ExecutionWorkspaceProvider {
  if (typeof options.root !== 'string' || !isAbsolute(options.root)) failure('WORKSPACE_PROVISION_FAILED')
  const staging = createNodeWorkspaceStagingProvider(options)
  const git = options.git

  function rootReal() {
    ensurePrivateDir(options.root)
    return realpathSync.native(options.root)
  }

  function taskPaths(taskId: string) {
    checkSegment(taskId, 'taskId')
    const root = rootReal()
    const taskDir = join(root, 'tasks', taskId)
    return { root, taskDir, worktree: join(taskDir, 'worktree') }
  }

  function markerOf(taskId: string): WorkspaceMarker | undefined {
    return readWorkspaceMarker(taskPaths(taskId).taskDir)
  }

  function worktreeIntact(worktreePath: string): boolean {
    try {
      assertGitWorktree(worktreePath)
      return true
    } catch {
      return false
    }
  }

  function discardWorktreeCopy(taskId: string, marker: WorkspaceMarker | undefined) {
    // Removing a worktree copy also removes repository-side references and administrative data;
    // when the original directory is no longer accessible the Git residue stays for a later,
    // separately authorized cleanup.
    const paths = taskPaths(taskId)
    if (marker?.repositoryRoot && git) {
      try {
        git.removeWorktree({ repositoryRoot: marker.repositoryRoot, worktreePath: paths.worktree })
        git.deleteTaskRefs({ repositoryRoot: marker.repositoryRoot, taskId })
      } catch {
        // Best effort: the platform side is removed regardless.
      }
    }
    removeTreeQuietly(paths.taskDir)
  }

  async function provision(input: ProvisionWorkspaceInput): Promise<TaskWorkspaceLocation> {
    checkSegment(input.taskId, 'taskId')
    if (typeof input.directoryVersionId !== 'string' || !input.directoryVersionId.trim()) {
      failure('WORKSPACE_PROVISION_FAILED')
    }
    if (typeof input.sourcePath !== 'string' || !isAbsolute(input.sourcePath)) failure('WORKSPACE_PROVISION_FAILED')
    const paths = taskPaths(input.taskId)
    let marker = markerOf(input.taskId)
    // Git worktree copies stay read-only in this release; write-capable tasks use a staging copy
    // so their turn changes can be sealed into a manifest like any other staged task.
    if (input.accessMode === 'workspace_write') {
      if (marker?.mode === 'worktree') discardWorktreeCopy(input.taskId, marker)
      return staging.provision(input)
    }
    if (marker?.mode === 'staging') {
      // Staging copies manage their own reuse and rebuild semantics.
      return staging.provision(input)
    }
    if (marker?.mode === 'worktree' &&
        (marker.directoryVersionId !== input.directoryVersionId || !worktreeIntact(paths.worktree))) {
      discardWorktreeCopy(input.taskId, marker)
      marker = undefined
    }
    if (marker?.mode === 'worktree') {
      return { taskId: input.taskId, mode: 'worktree', workRoot: paths.worktree }
    }
    if (!git) return staging.provision(input)
    let source: string
    try {
      source = realpathSync.native(input.sourcePath)
      const info = lstatSync(source)
      if (!info.isDirectory() || info.isSymbolicLink()) return staging.provision(input)
    } catch {
      return staging.provision(input)
    }
    const probe = git.probeRepository(source)
    if (probe.status !== 'eligible' || !probe.headCommit) {
      return staging.provision(input)
    }
    removeTreeQuietly(paths.taskDir)
    ensurePrivateDir(paths.taskDir)
    try {
      const created = git.createDetachedWorktree({ repositoryRoot: source, worktreePath: paths.worktree })
      // The worktree directory is created by Git without private permissions; tighten best effort.
      try { chmodSync(paths.worktree, 0o700) } catch { /* Windows ACLs come from the platform root. */ }
      writeWorkspaceMarker(paths.taskDir, {
        version: 1, taskId: input.taskId, directoryVersionId: input.directoryVersionId,
        mode: 'worktree', commit: created.commit, repositoryRoot: source,
      })
      return { taskId: input.taskId, mode: 'worktree', workRoot: paths.worktree }
    } catch {
      // Worktree creation failed after an eligible probe: fall back to a staging copy instead of
      // failing the turn, keeping the provisioning path resilient.
      removeTreeQuietly(paths.taskDir)
      return staging.provision(input)
    }
  }

  async function rebuild(input: ProvisionWorkspaceInput): Promise<TaskWorkspaceLocation> {
    checkSegment(input.taskId, 'taskId')
    const marker = markerOf(input.taskId)
    if (marker?.mode === 'worktree') discardWorktreeCopy(input.taskId, marker)
    else removeTreeQuietly(taskPaths(input.taskId).taskDir)
    return provision(input)
  }

  async function prepareTurn(input: PrepareTurnWorkspaceInput): Promise<TurnWorkspacePreparation> {
    checkSegment(input.taskId, 'taskId')
    checkSegment(input.executionId, 'executionId')
    checkSegment(input.turnId, 'turnId')
    const marker = markerOf(input.taskId)
    if (!marker || marker.taskId !== input.taskId) failure('WORKSPACE_PROVISION_FAILED')
    if (marker.mode === 'staging') return staging.prepareTurn(input)
    if (input.accessMode !== 'read_only') failure('WORKSPACE_EDIT_UNSUPPORTED')
    const paths = taskPaths(input.taskId)
    assertGitWorktree(paths.worktree)
    const turnNo = input.turnNo ?? 1
    const baseline = git!.snapshotWorkingTree({
      worktreePath: paths.worktree,
      message: `mofang: baseline turn ${turnNo} (${input.executionId})`,
    })
    const { executionRoot, inputsRoot, outputRoot, turnDir } = ensureTurnRoots(join(paths.taskDir, 'turns'), input.executionId)
    materializeTurnInputs(inputsRoot, input.inputs, options.readInput)
    writePrivateFile(join(turnDir, turnSidecarName), JSON.stringify({
      version: 1, turn_no: turnNo, baseline_ref: baseline.commit,
    }))
    const plan: WorkspacePlan = {
      mode: 'worktree', work_root: paths.worktree, execution_root: executionRoot,
      inputs_root: inputsRoot, output_root: outputRoot, access_mode: input.accessMode,
    }
    return { baselineRef: baseline.commit, plan }
  }

  async function sealTurn(input: SealTurnWorkspaceInput): Promise<SealedChangeManifest> {
    checkSegment(input.taskId, 'taskId')
    checkSegment(input.executionId, 'executionId')
    checkSegment(input.baselineRef, 'baselineRef')
    const marker = markerOf(input.taskId)
    if (!marker || marker.taskId !== input.taskId) failure('WORKSPACE_PROVISION_FAILED')
    if (marker.mode === 'staging') return staging.sealTurn(input)
    const paths = taskPaths(input.taskId)
    assertGitWorktree(paths.worktree)
    const sealedDir = join(paths.taskDir, 'sealed', input.executionId)
    const manifestPath = join(sealedDir, 'manifest.json')
    if (lstatSync(manifestPath, { throwIfNoEntry: false })) {
      // Sealed manifests are immutable; repeated seal calls return the recorded manifest.
      const body = readManifestBody(manifestPath)
      const parsed = JSON.parse(body) as { baseline_ref?: unknown; summary?: WorkspaceChangeSummary }
      if (parsed.baseline_ref !== input.baselineRef || !parsed.summary) failure('WORKSPACE_PROVISION_FAILED')
      return {
        manifestRef: relative(paths.root, manifestPath).split(sep).join('/'),
        manifestDigest: sha256(body), summary: parsed.summary,
      }
    }
    if (!isCommitSha(input.baselineRef)) failure('WORKSPACE_PROVISION_FAILED')
    const sidecar = readSidecar(paths.taskDir, input.executionId)
    if (sidecar.baselineRef !== input.baselineRef) failure('WORKSPACE_PROVISION_FAILED')
    const seal = git!.snapshotWorkingTree({
      worktreePath: paths.worktree,
      message: `mofang: seal turn ${sidecar.turnNo} (${input.executionId})`,
    })
    const diff = git!.diffCommits({ worktreePath: paths.worktree, baselineCommit: input.baselineRef, sealCommit: seal.commit })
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
    const storeBlob = (content: Uint8Array) => {
      ensurePrivateDir(blobRoot)
      const digest = sha256(content)
      const destination = join(blobRoot, digest)
      if (lstatSync(destination, { throwIfNoEntry: false })) return
      writePrivateFile(destination, content)
    }
    for (const entry of diff) {
      if (entry.operation === 'deleted') {
        const baselineBlob = git!.readBlob({ worktreePath: paths.worktree, commit: input.baselineRef, path: entry.path })
        if (!baselineBlob) failure('WORKSPACE_PROVISION_FAILED')
        items.push({ path: entry.path, operation: 'deleted', type: 'file', baseline_sha256: sha256(baselineBlob) })
        summary.deleted += 1
        continue
      }
      const content = git!.readBlob({ worktreePath: paths.worktree, commit: seal.commit, path: entry.path })
      if (!content) failure('WORKSPACE_PROVISION_FAILED')
      storeBlob(content)
      if (entry.operation === 'added') {
        items.push({ path: entry.path, operation: 'added', type: 'file', sha256: sha256(content), size_bytes: content.length })
        summary.added += 1
      } else {
        const baselineBlob = git!.readBlob({ worktreePath: paths.worktree, commit: input.baselineRef, path: entry.path })
        if (!baselineBlob) failure('WORKSPACE_PROVISION_FAILED')
        items.push({
          path: entry.path, operation: 'modified', type: 'file',
          sha256: sha256(content), size_bytes: content.length, baseline_sha256: sha256(baselineBlob),
        })
        summary.modified += 1
      }
    }
    summary.total = summary.added + summary.modified + summary.deleted
    const manifest = JSON.stringify({
      schema_version: 1, task_id: input.taskId, execution_id: input.executionId,
      baseline_ref: input.baselineRef, items, summary,
    })
    ensurePrivateDir(sealedDir)
    writePrivateFile(manifestPath, manifest)
    git!.recordTurnRefs({
      worktreePath: paths.worktree, taskId: input.taskId, turnNo: sidecar.turnNo,
      executionId: input.executionId, commit: seal.commit,
    })
    return {
      manifestRef: relative(paths.root, manifestPath).split(sep).join('/'),
      manifestDigest: sha256(manifest), summary,
    }
  }

  async function restoreTurn(input: RestoreTurnWorkspaceInput): Promise<void> {
    checkSegment(input.taskId, 'taskId')
    checkSegment(input.executionId, 'executionId')
    checkSegment(input.baselineRef, 'baselineRef')
    const marker = markerOf(input.taskId)
    if (!marker || marker.taskId !== input.taskId) failure('WORKSPACE_PROVISION_FAILED')
    if (marker.mode === 'staging') return staging.restoreTurn(input)
    if (!isCommitSha(input.baselineRef)) failure('WORKSPACE_PROVISION_FAILED')
    const paths = taskPaths(input.taskId)
    assertGitWorktree(paths.worktree)
    git!.resetWorktree({ worktreePath: paths.worktree, commit: input.baselineRef })
  }

  async function cleanup(input: CleanupWorkspaceInput): Promise<void> {
    checkSegment(input.taskId, 'taskId')
    const paths = taskPaths(input.taskId)
    if (!isUnder(paths.root, paths.taskDir)) failure('WORKSPACE_PATH_REJECTED')
    const marker = markerOf(input.taskId)
    if (marker?.mode === 'worktree') discardWorktreeCopy(input.taskId, marker)
    if (!lstatSync(paths.taskDir, { throwIfNoEntry: false })) return
    try {
      rmSync(paths.taskDir, { recursive: true, force: true })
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
        const marker = readWorkspaceMarker(target)
        if (marker?.mode === 'worktree') discardWorktreeCopy(entry.name, marker)
        else rmSync(target, { recursive: true, force: true })
      } catch {
        // Orphan pruning is best effort; the next sweep retries.
      }
    }
  }

  return { provision, rebuild, prepareTurn, sealTurn, restoreTurn, cleanup, pruneOrphans }
}

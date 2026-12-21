// Node host adapter for the GitWorkspaceHost port: restricted Git invocations for worktree task
// copies. Every call runs with system/global config disabled, prompts off and hooks pointed at an
// empty platform-managed directory; repositories with external filter drivers are reported as
// unconstrained so the provider can fall back to staging.
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { lstatSync, mkdirSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import type {
  CreateWorktreeInput, DeleteTaskRefsInput, GitWorktreeProbe, GitWorkspaceHost, ReadWorktreeBlobInput,
  RecordTurnRefsInput, RemoveWorktreeInput, ResetWorktreeInput, SnapshotWorktreeInput, WorktreeDiffEntry,
  WorktreeDiffInput,
} from '@mofang/platform-core/dependencies'

export interface NodeGitWorkspaceHostOptions {
  /** Directory advertised as core.hooksPath so project hooks never run; created empty on demand. */
  hooksDir?: string
  /** Name recorded as the committer of worktree snapshot commits. */
  committerName?: string
  committerEmail?: string
}

const maxBufferBytes = 512 * 1024 * 1024
const probeCommitPattern = /^[0-9a-f]{40}$/
const refSegmentPattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/

// Task reference naming mirrors the pure rules declared in platform-core (execution/git-worktree).
// The adapter re-states them because storage only imports platform-core types.
const worktreeRefNamespace = 'refs/mofang/tasks'

function assertRefSegment(value: string, label: string) {
  if (!refSegmentPattern.test(value)) gitError('WORKSPACE_PROVISION_FAILED:' + label)
}

function taskRefNamespaceOf(taskId: string): string {
  assertRefSegment(taskId, 'taskId')
  return `${worktreeRefNamespace}/${taskId}`
}

function worktreeCurrentRefOf(taskId: string): string {
  return `${taskRefNamespaceOf(taskId)}/current`
}

function worktreeTurnRefOf(taskId: string, turnNo: number, executionId: string): string {
  assertRefSegment(executionId, 'executionId')
  if (!Number.isInteger(turnNo) || turnNo <= 0) gitError('WORKSPACE_PROVISION_FAILED:turnNo')
  return `${taskRefNamespaceOf(taskId)}/turn-${turnNo}-${executionId}`
}

function isCommitSha(value: unknown): value is string {
  return typeof value === 'string' && probeCommitPattern.test(value)
}

function gitError(code: string): never {
  throw Object.assign(new Error(code), { code })
}

function samePath(left: string, right: string) {
  return process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right
}

export function createNodeGitWorkspaceHost(options: NodeGitWorkspaceHostOptions = {}): GitWorkspaceHost {
  const committerName = options.committerName ?? 'Mofang Workspace'
  const committerEmail = options.committerEmail ?? 'mofang@localhost'
  let hooksDir = options.hooksDir
  let hooksDirVerified = false

  // Project hooks must never run during host-controlled Git operations; an empty hooks directory
  // overrides every hook including those registered in repository-local configuration.
  function ensureHooksDir(): string {
    if (hooksDir && hooksDirVerified) return hooksDir
    if (!hooksDir) {
      hooksDir = join(realpathSync.native(process.env.TEMP ?? process.env.TMP ?? '.'), 'mofang-git-hooks-' + randomUUID())
    }
    mkdirSync(hooksDir, { recursive: true, mode: 0o700 })
    hooksDirVerified = true
    return hooksDir
  }

  // Restricted invocation: platform config wins over repository and user configuration, so hooks
  // are disabled and prompts/signing cannot interfere with automated workspace operations.
  function git(cwd: string, args: readonly string[]): Buffer {
    return execFileSync('git', [
      '-c', 'core.hooksPath=' + ensureHooksDir(),
      '-c', 'user.name=' + committerName,
      '-c', 'user.email=' + committerEmail,
      '--no-optional-locks',
      ...args,
    ], {
      cwd,
      env: {
        ...process.env,
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
        GIT_TERMINAL_PROMPT: '0',
        GIT_ATTR_NOSYSTEM: '1',
        LC_ALL: 'C',
      },
      windowsHide: true,
      maxBuffer: maxBufferBytes,
    })
  }

  function tryGit(cwd: string, args: readonly string[]): Buffer | null {
    try {
      return git(cwd, args)
    } catch {
      return null
    }
  }

  // External clean/smudge filters and diff drivers execute repository-controlled commands during
  // checkout, add and diff; without a reliable way to constrain them the repository is ineligible.
  function filtersUnconstrained(root: string): boolean {
    const config = tryGit(root, ['config', '--get-regexp', String.raw`^(filter\..*\.command|diff\..*\.(command|textconv))$`])
    if (config && config.length > 0) return true
    for (const attributesPath of [join(root, '.gitattributes'), join(root, '.git', 'info', 'attributes')]) {
      let content: string
      try {
        const info = lstatSync(attributesPath)
        if (!info.isFile() || info.isSymbolicLink()) continue
        content = readFileSync(attributesPath, 'utf8')
      } catch {
        continue
      }
      if (/(^|\s)filter=/.test(content) || /(^|\s)diff=/.test(content)) return true
    }
    return false
  }

  function headCommit(root: string): string | null {
    const sha = tryGit(root, ['rev-parse', 'HEAD'])
    const value = sha?.toString('utf8').trim() ?? ''
    return probeCommitPattern.test(value) ? value : null
  }

  function assertCommit(value: string, label: string) {
    if (!isCommitSha(value)) gitError('WORKSPACE_PROVISION_FAILED:' + label)
  }

  function assertWorktree(worktreePath: string) {
    try {
      const info = lstatSync(join(worktreePath, '.git'))
      if (!info.isFile() || info.isSymbolicLink()) gitError('WORKSPACE_PROVISION_FAILED')
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error && String((error as { code?: unknown }).code).startsWith('WORKSPACE_')) {
        throw error
      }
      gitError('WORKSPACE_PROVISION_FAILED')
    }
  }

  return {
    probeRepository(root: string): GitWorktreeProbe {
      if (tryGit(root, ['--version']) === null) {
        return { status: 'ineligible', headCommit: null, reason: 'git_unavailable' }
      }
      const toplevel = tryGit(root, ['rev-parse', '--show-toplevel'])
      if (!toplevel) return { status: 'ineligible', headCommit: null, reason: 'not_repository_root' }
      try {
        if (!samePath(realpathSync.native(root), realpathSync.native(toplevel.toString('utf8').trim()))) {
          return { status: 'ineligible', headCommit: null, reason: 'not_repository_root' }
        }
      } catch {
        return { status: 'ineligible', headCommit: null, reason: 'not_repository_root' }
      }
      const commit = headCommit(root)
      if (!commit) return { status: 'ineligible', headCommit: null, reason: 'no_commits' }
      const status = tryGit(root, ['status', '--porcelain'])
      if (status === null) return { status: 'ineligible', headCommit: commit, reason: 'not_repository_root' }
      if (status.length > 0) return { status: 'ineligible', headCommit: commit, reason: 'repository_dirty' }
      if (filtersUnconstrained(root)) {
        return { status: 'ineligible', headCommit: commit, reason: 'filters_unconstrained' }
      }
      return { status: 'eligible', headCommit: commit, reason: null }
    },

    createDetachedWorktree(input: CreateWorktreeInput) {
      const commit = headCommit(input.repositoryRoot)
      if (!commit) gitError('WORKSPACE_PROVISION_FAILED')
      try {
        git(input.repositoryRoot, ['worktree', 'add', '--detach', input.worktreePath, commit])
      } catch (error) {
        try { rmSync(input.worktreePath, { recursive: true, force: true }) } catch { /* Best effort. */ }
        if (error && typeof error === 'object' && 'code' in error && String((error as { code?: unknown }).code).startsWith('WORKSPACE_')) {
          throw error
        }
        gitError('WORKSPACE_PROVISION_FAILED')
      }
      return { commit }
    },

    snapshotWorkingTree(input: SnapshotWorktreeInput) {
      assertWorktree(input.worktreePath)
      const status = tryGit(input.worktreePath, ['status', '--porcelain'])
      if (status === null) gitError('WORKSPACE_PROVISION_FAILED')
      if (status.length > 0) {
        if (tryGit(input.worktreePath, ['add', '-A']) === null) gitError('WORKSPACE_PROVISION_FAILED')
        if (tryGit(input.worktreePath, ['commit', '-m', input.message, '--allow-empty']) === null) {
          gitError('WORKSPACE_PROVISION_FAILED')
        }
      }
      const commit = headCommit(input.worktreePath)
      if (!commit) gitError('WORKSPACE_PROVISION_FAILED')
      return { commit }
    },

    diffCommits(input: WorktreeDiffInput): WorktreeDiffEntry[] {
      assertWorktree(input.worktreePath)
      assertCommit(input.baselineCommit, 'baselineCommit')
      assertCommit(input.sealCommit, 'sealCommit')
      if (input.baselineCommit === input.sealCommit) return []
      const output = tryGit(input.worktreePath, ['diff', '--name-status', '-z', '--no-renames', input.baselineCommit, input.sealCommit])
      if (output === null) gitError('WORKSPACE_PROVISION_FAILED')
      const entries: WorktreeDiffEntry[] = []
      // NUL-delimited output: <status>NUL<path>NUL[orig path]NUL; --no-renames keeps it two-field.
      const fields = output.toString('utf8').split('\0')
      for (let index = 0; index + 1 < fields.length; index += 2) {
        const status = fields[index]!
        const path = fields[index + 1]!
        if (!path) continue
        if (status === 'A') entries.push({ path, operation: 'added' })
        else if (status === 'M') entries.push({ path, operation: 'modified' })
        else if (status === 'D') entries.push({ path, operation: 'deleted' })
        else gitError('WORKSPACE_PROVISION_FAILED')
      }
      return entries
    },

    readBlob(input: ReadWorktreeBlobInput): Uint8Array | null {
      assertWorktree(input.worktreePath)
      assertCommit(input.commit, 'commit')
      const blob = tryGit(input.worktreePath, ['cat-file', 'blob', `${input.commit}:${input.path}`])
      return blob
    },

    recordTurnRefs(input: RecordTurnRefsInput) {
      assertWorktree(input.worktreePath)
      assertCommit(input.commit, 'commit')
      if (tryGit(input.worktreePath, ['update-ref', worktreeCurrentRefOf(input.taskId), input.commit]) === null ||
          tryGit(input.worktreePath, ['update-ref', worktreeTurnRefOf(input.taskId, input.turnNo, input.executionId), input.commit]) === null) {
        gitError('WORKSPACE_PROVISION_FAILED')
      }
    },

    resetWorktree(input: ResetWorktreeInput) {
      assertWorktree(input.worktreePath)
      assertCommit(input.commit, 'commit')
      if (tryGit(input.worktreePath, ['reset', '--hard', input.commit]) === null ||
          tryGit(input.worktreePath, ['clean', '-fd']) === null) {
        gitError('WORKSPACE_PROVISION_FAILED')
      }
    },

    removeWorktree(input: RemoveWorktreeInput) {
      if (input.repositoryRoot) {
        tryGit(input.repositoryRoot, ['worktree', 'remove', '--force', input.worktreePath])
        tryGit(input.repositoryRoot, ['worktree', 'prune'])
      }
      rmSync(input.worktreePath, { recursive: true, force: true })
    },

    deleteTaskRefs(input: DeleteTaskRefsInput) {
      if (!input.repositoryRoot) return
      const namespace = taskRefNamespaceOf(input.taskId) + '/'
      const refs = tryGit(input.repositoryRoot, ['for-each-ref', '--format=%(refname)', namespace])
      if (!refs) return
      for (const ref of refs.toString('utf8').split('\n')) {
        const name = ref.trim()
        if (name.startsWith(namespace)) tryGit(input.repositoryRoot, ['update-ref', '-d', name])
      }
    },
  }
}

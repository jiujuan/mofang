// Git worktree workspace plan validation for the Worker: verifies the trusted roots, the linked
// worktree metadata layout and metadata isolation before an engine starts. The Worker never runs
// Git itself; it only checks that the host-issued plan keeps repository management data outside
// every engine-accessible root.
import { lstat, readFile, realpath } from 'node:fs/promises'
import { isAbsolute, resolve } from 'node:path'
import type { RuntimeKind } from '@mofang/contracts/internal'
import { canonicalDirectory, isUnder, validPath, workspaceWriteSupported } from './shared.js'
import type { WorkspaceCheck, WorkspacePlan } from './staging.js'

// Parses `gitdir: <path>` from a linked worktree's .git file. Relative targets resolve against
// the worktree root, matching how Git resolves them.
async function linkedGitdir(workRoot: string): Promise<string | undefined> {
  let info
  try {
    info = await lstat(resolve(workRoot, '.git'))
  } catch {
    return undefined
  }
  if (!info.isFile() || info.isSymbolicLink()) return undefined
  let content: string
  try {
    content = await readFile(resolve(workRoot, '.git'), 'utf8')
  } catch {
    return undefined
  }
  const match = /^gitdir:\s*(.+)\s*$/.exec(content)
  if (!match) return undefined
  const target = match[1]!.trim()
  if (!target || target.includes('\0')) return undefined
  const resolved = isAbsolute(target) ? target : resolve(workRoot, target)
  try {
    const gitdir = await realpath(resolved)
    const canonical = await lstat(gitdir)
    // The administrative directory of a linked worktree is a real directory managed by the host.
    return canonical.isDirectory() && !canonical.isSymbolicLink() ? gitdir : undefined
  } catch {
    return undefined
  }
}

export async function checkWorktreePlan(
  runtime: RuntimeKind, workspace: WorkspacePlan,
): Promise<WorkspaceCheck> {
  if (workspace.mode !== 'worktree') return { ok: false, code: 'workspace_path_rejected' }
  if (workspace.access_mode === 'workspace_write' && !workspaceWriteSupported(runtime, 'worktree')) {
    return { ok: false, code: 'workspace_edit_unsupported' }
  }
  if (workspace.access_mode !== 'read_only' && workspace.access_mode !== 'workspace_write') {
    return { ok: false, code: 'workspace_edit_unsupported' }
  }
  const raw = [workspace.work_root, workspace.execution_root, workspace.inputs_root, workspace.output_root]
  if (!raw.every(validPath)) return { ok: false, code: 'workspace_path_rejected' }
  const resolved: string[] = []
  for (const path of raw) {
    const canonical = await canonicalDirectory(path)
    if (!canonical) return { ok: false, code: 'workspace_path_rejected' }
    resolved.push(canonical)
  }
  const [workRoot, executionRoot, inputsRoot, outputRoot] = resolved
  if (!workRoot || !executionRoot || !inputsRoot || !outputRoot) {
    return { ok: false, code: 'workspace_path_rejected' }
  }
  // Every root must be distinct and disjoint, as in staging.
  for (let left = 0; left < resolved.length; left += 1) {
    const first = resolved[left]!
    for (let right = left + 1; right < resolved.length; right += 1) {
      const second = resolved[right]!
      if (isUnder(first, second) || isUnder(second, first)) {
        return { ok: false, code: 'workspace_path_rejected' }
      }
    }
  }
  // Repository management data (the gitdir behind the linked worktree) must exist and stay
  // outside every engine-accessible root, in both directions.
  const gitdir = await linkedGitdir(workRoot)
  if (!gitdir) return { ok: false, code: 'workspace_path_rejected' }
  for (const root of resolved) {
    if (isUnder(root, gitdir) || isUnder(gitdir, root)) {
      return { ok: false, code: 'workspace_path_rejected' }
    }
  }
  return {
    ok: true,
    plan: {
      mode: 'worktree',
      work_root: workRoot,
      execution_root: executionRoot,
      inputs_root: inputsRoot,
      output_root: outputRoot,
      access_mode: workspace.access_mode,
    },
  }
}

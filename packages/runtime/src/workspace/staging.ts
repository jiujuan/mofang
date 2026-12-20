// Worker-side workspace plan validation: verifies the trusted roots, containment and access mode
// before an engine starts. The Worker never creates task copies; it only consumes the host plan.
import { lstat, realpath } from 'node:fs/promises'
import { isAbsolute, relative, sep } from 'node:path'
import type { RuntimeKind, WorkerCommand } from '@mofang/contracts/internal'

export type WorkspacePlan = NonNullable<Extract<WorkerCommand, { command: 'start' }>['plan']['workspace']>
export type WorkspaceFailure = 'workspace_path_rejected' | 'workspace_edit_unsupported'
export type WorkspaceCheck =
  | { ok: true; plan: WorkspacePlan }
  | { ok: false; code: WorkspaceFailure }

const maxPathLength = 4096

// Controlled workspace writes stay disabled until an engine/OS combination is verified with real
// engines; read-only plans remain available for both adapters.
export function workspaceWriteSupported(_runtime: RuntimeKind): boolean {
  return false
}

function isUnder(parent: string, candidate: string) {
  const rel = relative(parent, candidate)
  return rel === '' || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep))
}

function validPath(path: unknown): path is string {
  return typeof path === 'string' && path.length > 0 && path.length <= maxPathLength &&
    !path.includes('\0') && isAbsolute(path)
}

async function canonicalDirectory(path: string): Promise<string | undefined> {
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

export async function checkWorkspacePlan(
  runtime: RuntimeKind, workspace: WorkspacePlan,
): Promise<WorkspaceCheck> {
  if (workspace.mode !== 'staging') return { ok: false, code: 'workspace_path_rejected' }
  const raw = [workspace.work_root, workspace.execution_root, workspace.inputs_root, workspace.output_root]
  if (!raw.every(validPath)) return { ok: false, code: 'workspace_path_rejected' }
  if (workspace.access_mode === 'workspace_write' && !workspaceWriteSupported(runtime)) {
    return { ok: false, code: 'workspace_edit_unsupported' }
  }
  if (workspace.access_mode !== 'read_only' && workspace.access_mode !== 'workspace_write') {
    return { ok: false, code: 'workspace_edit_unsupported' }
  }
  const resolved: string[] = []
  for (const path of raw) {
    const canonical = await canonicalDirectory(path)
    if (!canonical) return { ok: false, code: 'workspace_path_rejected' }
    resolved.push(canonical)
  }
  // Every root must be distinct and disjoint: the task copy cannot contain turn directories and
  // per-turn roots cannot overlap each other.
  for (let left = 0; left < resolved.length; left += 1) {
    const first = resolved[left]
    if (first === undefined) continue
    for (let right = left + 1; right < resolved.length; right += 1) {
      const second = resolved[right]
      if (second === undefined) continue
      if (isUnder(first, second) || isUnder(second, first)) {
        return { ok: false, code: 'workspace_path_rejected' }
      }
    }
  }
  const [workRoot, executionRoot, inputsRoot, outputRoot] = resolved
  if (!workRoot || !executionRoot || !inputsRoot || !outputRoot) {
    return { ok: false, code: 'workspace_path_rejected' }
  }
  return {
    ok: true,
    plan: {
      mode: 'staging',
      work_root: workRoot,
      execution_root: executionRoot,
      inputs_root: inputsRoot,
      output_root: outputRoot,
      access_mode: workspace.access_mode,
    },
  }
}

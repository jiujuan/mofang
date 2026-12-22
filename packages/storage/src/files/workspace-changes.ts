// Node implementation of the trusted workspace-change file port. Reads sealed manifests/blobs from the
// platform-managed root, previews against the real target directory and applies one atomic step at a time.
import { createHash } from 'node:crypto'
import {
  lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, unlinkSync, writeFileSync,
} from 'node:fs'
import { basename, dirname, extname, join, relative, sep } from 'node:path'
import type {
  WorkspaceChangeConflict, WorkspaceChangeConflictChoice, WorkspaceChangeFiles, WorkspaceChangeManifest,
  WorkspaceChangeManifestItem, WorkspaceChangePlan, WorkspaceChangePlanItem, WorkspaceChangePreview,
  WorkspaceChangePreviewItem, WorkspaceChangeStepResult,
} from '@mofang/platform-core/dependencies'

// Host adapters report failures through error codes; platform-core maps them to public errors.
function fail(code: string): never {
  throw Object.assign(new Error(code), { code })
}

export interface NodeWorkspaceChangeOptions {
  root: string
  /** Fault injection point: throws before the physical write of a step. */
  beforeWrite?: (stepNo: number, path: string) => void
}

type TargetState =
  | { kind: 'absent' }
  | { kind: 'file'; digest: string }
  | { kind: 'other' }

function sha256(content: string | Buffer): string {
  return createHash('sha256').update(content).digest('hex')
}

function assertRelative(ref: string, maxSegments = 64) {
  if (typeof ref !== 'string' || ref.length === 0 || ref.length > 4096) throw fail('INTERNAL_ERROR')
  const parts = ref.split('/')
  if (parts.length > maxSegments || parts.some(part => part.length === 0 || part === '.' || part === '..' ||
      part.includes('\\') || part.includes(':') ||
      [...part].some(character => character.charCodeAt(0) < 32) ||
      /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(part))) {
    throw fail('INTERNAL_ERROR')
  }
  return parts
}

function under(root: string, ref: string) {
  const target = join(root, ...assertRelative(ref))
  if (relative(root, target).startsWith('..')) throw fail('INTERNAL_ERROR')
  return target
}

// Directory components are checked for links so a target path cannot escape the authorized root.
function resolveTarget(root: string, ref: string): string {
  if (ref === '.') return root
  const parts = assertRelative(ref)
  let current = root
  for (const part of parts.slice(0, -1)) {
    const candidate = join(current, part)
    let info
    try { info = lstatSync(candidate) } catch { return join(root, ...parts) }
    if (info.isSymbolicLink() || !info.isDirectory()) throw fail('WORKSPACE_PATH_REJECTED')
    current = candidate
  }
  return join(current, parts.at(-1)!)
}

function targetState(root: string, ref: string): TargetState {
  const path = resolveTarget(root, ref)
  let info
  try { info = lstatSync(path, { throwIfNoEntry: false }) } catch { return { kind: 'other' } }
  if (!info) return { kind: 'absent' }
  if (info.isSymbolicLink()) return { kind: 'other' }
  if (!info.isFile()) return { kind: 'other' }
  try { return { kind: 'file', digest: sha256(readFileSync(path)) } } catch { return { kind: 'other' } }
}

function caseCollision(root: string, ref: string): boolean {
  const parent = resolveTarget(root, dirname(ref) === '.' ? '.' : dirname(ref))
  const name = basename(ref).toLowerCase()
  try {
    return readdirSync(parent, { withFileTypes: true })
      .some(entry => entry.name.toLowerCase() === name && entry.name !== basename(ref))
  } catch {
    return false
  }
}

function nextTargetPath(root: string, path: string): string {
  const dir = dirname(path) === '.' ? '' : dirname(path)
  const name = basename(path)
  const ext = extname(name)
  const stem = name.slice(0, name.length - ext.length)
  for (let attempt = 2; ; attempt += 1) {
    const candidate = join(dir, `${stem} (${attempt})${ext}`).split(sep).join('/')
    if (targetState(root, candidate).kind === 'absent' && !caseCollision(root, candidate)) return candidate
  }
}

function detectConflict(item: WorkspaceChangeManifestItem, state: TargetState, collision: boolean): WorkspaceChangeConflict['kind'] | null {
  if (collision) return 'case_collision'
  if (item.operation === 'added') {
    if (state.kind === 'other') return 'type_changed'
    return state.kind === 'absent' ? null : 'modified'
  }
  if (state.kind === 'other') return 'type_changed'
  if (state.kind === 'absent') return item.operation === 'modified' ? 'deleted' : null
  return state.digest === item.baseline_sha256 ? null : 'modified'
}

function digestString(value: unknown) {
  return sha256(JSON.stringify(value))
}

function currentDigest(state: TargetState): string | null {
  return state.kind === 'file' ? state.digest : null
}

function privateJson(root: string, ref: string, body: string) {
  const path = under(root, ref)
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  writeFileSync(path, body, { encoding: 'utf8', mode: 0o600 })
}

export function createNodeWorkspaceChangeFiles(options: NodeWorkspaceChangeOptions): WorkspaceChangeFiles {
  const root = options.root

  async function readManifest(ref: string, digest: string): Promise<WorkspaceChangeManifest> {
    const path = under(root, ref)
    const body = readFileSync(path, 'utf8')
    if (sha256(body) !== digest) throw fail('WORKSPACE_PROVISION_FAILED')
    const parsed = JSON.parse(body) as Partial<WorkspaceChangeManifest>
    if (parsed.schema_version !== 1 || !Array.isArray(parsed.items) || !parsed.summary ||
        typeof parsed.task_id !== 'string' || typeof parsed.execution_id !== 'string') {
      throw fail('WORKSPACE_PROVISION_FAILED')
    }
    for (const item of parsed.items) {
      if (!item || typeof item.path !== 'string' || item.type !== 'file' ||
          !['added', 'modified', 'deleted'].includes(item.operation)) {
        throw fail('WORKSPACE_PROVISION_FAILED')
      }
      assertRelative(item.path)
    }
    return parsed as WorkspaceChangeManifest
  }

  async function preview(input: {
    changesetId: string
    revision: number
    manifestRef: string
    manifest: WorkspaceChangeManifest
    targetRoot: string
    directoryIdentity: string
    conflicts: readonly WorkspaceChangeConflictChoice[]
  }): Promise<WorkspaceChangePreview> {
    let resolvedRoot: string
    try { resolvedRoot = realpathSync.native(input.targetRoot) } catch { throw fail('DIRECTORY_UNAVAILABLE') }
    const choices = new Map(input.conflicts.map(item => [item.path, item.choice]))
    const conflicts: WorkspaceChangeConflict[] = []
    const items: WorkspaceChangePreviewItem[] = []
    const planItems: WorkspaceChangePlanItem[] = []
    const blobDir = `${dirname(input.manifestRef) === '.' ? '' : dirname(input.manifestRef) + '/'}blobs`
    for (const item of input.manifest.items) {
      const state = targetState(resolvedRoot, item.path)
      const kind = detectConflict(item, state, caseCollision(resolvedRoot, item.path))
      const choice = kind ? choices.get(item.path) : undefined
      if (kind && !choice) conflicts.push({ path: item.path, kind })
      const effective = choice ?? (kind ? 'skip' : undefined)
      let action: WorkspaceChangePreviewItem['action']
      let targetPath: string | undefined
      if (!kind) {
        action = item.operation === 'deleted' ? 'delete' : item.operation === 'added' ? 'create' : 'overwrite'
      } else if (effective === 'skip') {
        action = 'skip'
      } else if (effective === 'keep_both') {
        if (item.operation === 'deleted') {
          action = 'skip'
        } else {
          action = 'keep_both'
          targetPath = nextTargetPath(resolvedRoot, item.path)
        }
      } else {
        action = item.operation === 'deleted' ? 'delete' : 'overwrite'
      }
      // `overwrite` on a modified item confirms the change: the baseline is no longer the expected state.
      const expectedBefore = kind && (effective === 'overwrite' || effective === 'keep_both')
        ? currentDigest(state) : (item.baseline_sha256 ?? null)
      const expectedAfter = action === 'delete' || action === 'skip' ? null : (item.sha256 ?? null)
      const entry: WorkspaceChangePreviewItem = { path: item.path, action, ...(targetPath ? { target_path: targetPath } : {}) }
      items.push(entry)
      planItems.push({
        path: item.path, action, targetPath: targetPath ?? null, expectedBefore, expectedAfter,
        sourceRef: expectedAfter ? `${blobDir}/${expectedAfter}` : null,
      })
    }
    const previewDigest = digestString([
      input.changesetId, input.revision, input.directoryIdentity,
      planItems.map(item => [item.path, item.action, item.targetPath, item.expectedBefore, item.expectedAfter]),
    ])
    return { items, conflicts, previewDigest, targetRootResolved: resolvedRoot, plan: planItems }
  }

  async function writePlan(changesetId: string, operationId: string, plan: WorkspaceChangePlan): Promise<string> {
    const ref = `changesets/${changesetId}/${operationId}.json`
    privateJson(root, ref, JSON.stringify(plan))
    return ref
  }

  function planItem(planRef: string, stepNo: number) {
    const plan = readPlanSync(planRef)
    const item = plan.items[stepNo - 1]
    if (!item) throw fail('INTERNAL_ERROR')
    return { plan, item }
  }

  function readPlanSync(planRef: string): WorkspaceChangePlan {
    const parsed = JSON.parse(readFileSync(under(root, planRef), 'utf8')) as WorkspaceChangePlan
    if (!parsed || !Array.isArray(parsed.items)) throw fail('INTERNAL_ERROR')
    return parsed
  }

  async function applyStep(input: {
    planRef: string
    stepNo: number
    assertGeneration?: () => void
  }): Promise<WorkspaceChangeStepResult> {
    const { plan, item } = planItem(input.planRef, input.stepNo)
    input.assertGeneration?.()
    let resolvedRoot: string
    try { resolvedRoot = realpathSync.native(plan.targetRoot) } catch { throw fail('DIRECTORY_UNAVAILABLE') }
    if (resolvedRoot !== plan.targetRootResolved) throw fail('DIRECTORY_UNAVAILABLE')

    if (item.action === 'skip') return { status: 'skipped', actualDigest: null }
    const state = targetState(resolvedRoot, item.path)
    if (currentDigest(state) !== item.expectedBefore || state.kind === 'other') {
      throw fail('WORKSPACE_CONFLICT')
    }
    const destinationRef = item.action === 'keep_both' && item.targetPath ? item.targetPath : item.path
    if (item.action === 'delete') {
      options.beforeWrite?.(input.stepNo, destinationRef)
      unlinkSync(resolveTarget(resolvedRoot, destinationRef))
      return { status: 'applied', actualDigest: null }
    }
    if (!item.sourceRef || !item.expectedAfter) throw fail('INTERNAL_ERROR')
    const blob = readFileSync(under(root, item.sourceRef))
    if (sha256(blob) !== item.expectedAfter) throw fail('WORKSPACE_PROVISION_FAILED')
    // `overwrite` replaces the verified target; only create/keep_both need a free destination.
    if (item.action !== 'overwrite' && targetState(resolvedRoot, destinationRef).kind !== 'absent') {
      throw fail('WORKSPACE_CONFLICT')
    }
    options.beforeWrite?.(input.stepNo, destinationRef)
    const destination = resolveTarget(resolvedRoot, destinationRef)
    mkdirSync(dirname(destination), { recursive: true })
    const temporary = `${destination}.mofang-apply-${input.stepNo}.tmp`
    writeFileSync(temporary, blob, { mode: 0o600, flag: 'wx' })
    renameSync(temporary, destination)
    return { status: 'applied', actualDigest: sha256(blob) }
  }

  async function inspectStep(input: { planRef: string; stepNo: number }): Promise<WorkspaceChangeStepResult> {
    const { plan, item } = planItem(input.planRef, input.stepNo)
    if (item.action === 'skip') return { status: 'skipped', actualDigest: null }
    let resolvedRoot: string
    try { resolvedRoot = realpathSync.native(plan.targetRoot) } catch { return { status: 'unknown', actualDigest: null } }
    if (resolvedRoot !== plan.targetRootResolved) return { status: 'unknown', actualDigest: null }
    const destinationRef = item.action === 'keep_both' && item.targetPath ? item.targetPath : item.path
    const state = targetState(resolvedRoot, destinationRef)
    if (item.action === 'delete') {
      return state.kind === 'absent'
        ? { status: 'applied', actualDigest: null }
        : { status: 'unknown', actualDigest: currentDigest(state) }
    }
    const digest = currentDigest(state)
    return digest === item.expectedAfter
      ? { status: 'applied', actualDigest: digest }
      : { status: 'unknown', actualDigest: digest }
  }

  return { readManifest, preview, writePlan, readPlan: async (ref: string) => readPlanSync(ref), applyStep, inspectStep }
}

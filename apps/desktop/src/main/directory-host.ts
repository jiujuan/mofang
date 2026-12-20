// Desktop Main adapter for DirectoryHost.chooseDirectory: validates the caller, opens the native directory
// picker, reads the selected directory identity and asks the trusted Host to issue a one-time grant.
import { randomUUID } from 'node:crypto'
import { realpathSync, statSync } from 'node:fs'
import { basename, isAbsolute } from 'node:path'
import { desktopIssueDirectoryGrant } from '@mofang/contracts/internal'
import { directoryGrantViewSchema, operationFailure } from '@mofang/contracts/public'
import { desktopDirectoryOperation } from '../bridge/public-api.js'
import type { startServices } from './processes.js'

const maxPathLength = 4096

export interface LocalDirectoryIdentity {
  canonicalPath: string
  displayName: string
  volumeId: string
  objectId: string
}

// Reads the physical directory identity used for the local pre-check; the Host re-inspects before issuing a grant.
export function readDirectoryIdentity(path: string): LocalDirectoryIdentity | undefined {
  if (typeof path !== 'string' || path.length === 0 || path.length > maxPathLength || !isAbsolute(path)) return undefined
  try {
    const canonicalPath = realpathSync.native(path)
    const info = statSync(canonicalPath, { bigint: true })
    if (!info.isDirectory() || info.ino === 0n) return undefined
    return {
      canonicalPath,
      displayName: basename(canonicalPath) || canonicalPath,
      volumeId: info.dev.toString(),
      objectId: info.ino.toString(),
    }
  } catch {
    return undefined
  }
}

type DesktopResultLike = { request_id: string; trace_id: string } &
  ({ ok: true; data: unknown } | { ok: false; error: Extract<ReturnType<typeof operationFailure>, { ok: false }>['error'] })

export interface DirectoryHostContext {
  signal: AbortSignal
  isCurrent(): boolean
}

export interface DirectoryHostDeps {
  invoke: ReturnType<typeof startServices>['invoke']
  chooseDirectory(): Promise<string | undefined>
}

export function createDirectoryHostAccess({ invoke, chooseDirectory }: DirectoryHostDeps) {
  return async function chooseDirectoryGrant(raw: unknown, context: DirectoryHostContext): Promise<DesktopResultLike> {
    const trace = randomUUID()
    const input = desktopDirectoryOperation.input.safeParse(raw)
    if (!input.success) return operationFailure(trace, trace, 'MALFORMED_REQUEST', 'transport')
    const current = () => !context.signal.aborted && context.isCurrent()
    if (!current()) return operationFailure(trace, trace, 'ACCESS_DENIED', 'transport')
    let selected: string | undefined
    try {
      selected = await chooseDirectory()
    } catch {
      return operationFailure(trace, trace, 'DIRECTORY_UNAVAILABLE', 'transport')
    }
    if (!current()) return operationFailure(trace, trace, 'ACCESS_DENIED', 'transport')
    if (!selected) return { request_id: trace, trace_id: trace, ok: true, data: null }
    const identity = readDirectoryIdentity(selected)
    if (!identity) return operationFailure(trace, trace, 'DIRECTORY_UNAVAILABLE', 'transport')
    const result = await invoke(desktopIssueDirectoryGrant, {
      path: identity.canonicalPath,
      purpose: input.data.purpose,
      ...(input.data.workspace_id ? { workspace_id: input.data.workspace_id } : {}),
    }, undefined, context.signal)
    if (!current()) return operationFailure(trace, trace, 'ACCESS_DENIED', 'transport')
    if (!result.ok) return result
    const view = directoryGrantViewSchema.safeParse(result.data)
    if (!view.success) return operationFailure(trace, trace, 'INTERNAL_ERROR', 'transport')
    return { request_id: trace, trace_id: trace, ok: true, data: view.data }
  }
}

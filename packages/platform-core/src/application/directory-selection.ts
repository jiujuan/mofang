// Local-web directory selection use cases: approved-root browsing, opaque handles and one-time grant exchange.
import {
  browseDirectoriesOperation, selectDirectoryOperation,
  type CommandMetadata, type DirectoryGrantView, type DirectoryHandleView,
  type OperationInput, type OperationOutput,
} from '@mofang/contracts/public'
import { operationCapabilities } from '../identity/capabilities.js'
import type { LocalSession } from '../identity/local-identity.js'
import { PlatformError } from '../kernel/errors.js'
import {
  directoryIdentityFingerprint, sameDirectoryIdentity, type DirectoryIdentity,
} from '../workspaces/directory.js'
import type { DirectoryHostPort, DirectoryInspection } from '../workspaces/directory-host.js'
import { LOCAL_DEVICE_ID } from '../workspaces/workspaces-repo.js'
import { createMemberAccess } from './member-access.js'
import { createDirectoryGrants, type DirectoryDependencies } from './workspace-directory.js'

export interface DirectorySelectionDeps extends DirectoryDependencies {
  handleTtlMs?: number
}

interface DirectoryHandleRecord {
  tokenHash: string
  sessionRef: string
  deviceId: string
  actorId: string
  canonicalPath: string
  directoryIdentity: string
  displayName: string
  rootCanonicalPath: string
  rootIdentity: string
  expiresAt: number
}

const DEFAULT_HANDLE_TTL_MS = 5 * 60_000
const MAX_HANDLES = 4096

export function createDirectorySelection(deps: DirectorySelectionDeps) {
  const { clock, newId, hash } = deps
  const host = deps.directoryHost
  const deviceId = deps.deviceId ?? (() => LOCAL_DEVICE_ID)
  const handleTtlMs = deps.handleTtlMs ?? DEFAULT_HANDLE_TTL_MS
  const handles = new Map<string, DirectoryHandleRecord>()
  const grants = createDirectoryGrants(deps)
  const { forMember } = createMemberAccess(deps, operationCapabilities['directories.browse'])

  function sessionRef(session: LocalSession, metadata?: CommandMetadata & { session_ref?: string }) {
    // A browser can open several cookie sessions over one local identity; its opaque cookie binds handles.
    return metadata?.session_ref ?? `${session.instanceId}:${session.credentialRef}`
  }

  function currentDevice() {
    return deviceId()
  }

  function prune(now: number) {
    for (const [key, record] of handles) if (record.expiresAt <= now) handles.delete(key)
    while (handles.size >= MAX_HANDLES) {
      const oldest = handles.keys().next().value
      if (oldest === undefined) break
      handles.delete(oldest)
    }
  }

  function identityOf(inspection: DirectoryInspection): DirectoryIdentity | undefined {
    return inspection.status === 'available' ? inspection.identity : undefined
  }

  function requireBrowserHost(): DirectoryHostPort & Required<Pick<DirectoryHostPort,
    'roots' | 'listDirectories' | 'parentDirectory' | 'contains'>> {
    if (!host?.roots || !host.listDirectories || !host.parentDirectory || !host.contains) {
      throw new PlatformError('CAPABILITY_REQUIRED')
    }
    return host as DirectoryHostPort & Required<Pick<DirectoryHostPort,
      'roots' | 'listDirectories' | 'parentDirectory' | 'contains'>>
  }

  function matches(record: DirectoryHandleRecord, identity: DirectoryIdentity) {
    return identity.canonicalPath === record.canonicalPath &&
      sameDirectoryIdentity(record.directoryIdentity, identity.volumeId, identity.objectId)
  }

  function rootMatches(record: DirectoryHandleRecord, identity: DirectoryIdentity) {
    return identity.canonicalPath === record.rootCanonicalPath &&
      sameDirectoryIdentity(record.rootIdentity, identity.volumeId, identity.objectId)
  }

  function validatedHandle(token: string, session: LocalSession, now: number,
    metadata?: CommandMetadata & { session_ref?: string }) {
    const key = hash(token)
    const record = handles.get(key)
    if (!record) throw new PlatformError('DIRECTORY_GRANT_INVALID')
    // A stolen handle from another cookie session must not revoke the legitimate owner's handle.
    if (record.sessionRef !== sessionRef(session, metadata)) throw new PlatformError('DIRECTORY_GRANT_INVALID')
    if (record.deviceId !== currentDevice() || record.expiresAt <= now) {
      handles.delete(key)
      throw new PlatformError('DIRECTORY_GRANT_INVALID')
    }
    const browserHost = requireBrowserHost()
    const current = identityOf(browserHost.inspect(record.canonicalPath))
    const root = identityOf(browserHost.inspect(record.rootCanonicalPath))
    if (!current || !root || !matches(record, current) || !rootMatches(record, root) ||
        !browserHost.contains(record.rootCanonicalPath, record.canonicalPath)) {
      handles.delete(key)
      throw new PlatformError('DIRECTORY_GRANT_INVALID')
    }
    return { record, browserHost, current }
  }

  function addHandle(session: LocalSession, actorId: string, identity: DirectoryIdentity, root: DirectoryIdentity,
    metadata?: CommandMetadata & { session_ref?: string }) {
    prune(clock())
    const token = newId()
    const record: DirectoryHandleRecord = {
      tokenHash: hash(token), sessionRef: sessionRef(session, metadata), deviceId: currentDevice(), actorId,
      canonicalPath: identity.canonicalPath,
      directoryIdentity: directoryIdentityFingerprint(identity.volumeId, identity.objectId),
      displayName: identity.displayName,
      rootCanonicalPath: root.canonicalPath,
      rootIdentity: directoryIdentityFingerprint(root.volumeId, root.objectId),
      expiresAt: clock() + handleTtlMs,
    }
    handles.set(record.tokenHash, record)
    return { token, record }
  }

  function view(handle: { token: string; record: DirectoryHandleRecord }): DirectoryHandleView {
    return { handle_id: handle.token, display_name: handle.record.displayName, selectable: true }
  }

  function browse(session: LocalSession, raw: unknown,
    metadata?: CommandMetadata & { session_ref?: string }): OperationOutput<typeof browseDirectoriesOperation> {
    const input = browseDirectoriesOperation.input.parse(raw)
    const actorId = forMember(session, (_tx, id) => id)
    const now = clock()
    prune(now)
    const browserHost = requireBrowserHost()
    if (!input.handle_id) {
      const entries = browserHost.roots().flatMap(root => {
        const inspected = identityOf(browserHost.inspect(root.canonicalPath))
        if (!inspected || inspected.canonicalPath !== root.canonicalPath ||
            !sameDirectoryIdentity(directoryIdentityFingerprint(root.volumeId, root.objectId),
              inspected.volumeId, inspected.objectId)) return []
        return [view(addHandle(session, actorId, inspected, inspected, metadata))]
      })
      return { current: null, parent_handle_id: null, entries }
    }

    const { record, current } = validatedHandle(input.handle_id, session, now, metadata)
    const root = identityOf(browserHost.inspect(record.rootCanonicalPath))
    if (!root) throw new PlatformError('DIRECTORY_GRANT_INVALID')
    const parentIdentity = browserHost.parentDirectory(record.canonicalPath, record.rootCanonicalPath)
    const parent = parentIdentity ? view(addHandle(session, actorId, parentIdentity, root, metadata)) : null
    const entries = browserHost.listDirectories(record.canonicalPath).flatMap(child => {
      if (!browserHost.contains(record.rootCanonicalPath, child.canonicalPath)) return []
      const inspected = identityOf(browserHost.inspect(child.canonicalPath))
      if (!inspected || inspected.canonicalPath !== child.canonicalPath ||
          !sameDirectoryIdentity(directoryIdentityFingerprint(child.volumeId, child.objectId),
            inspected.volumeId, inspected.objectId)) return []
      return [view(addHandle(session, actorId, inspected, root, metadata))]
    })
    return {
      current: { handle_id: input.handle_id, display_name: current.displayName, selectable: true },
      parent_handle_id: parent?.handle_id ?? null,
      entries,
    }
  }

  function select(session: LocalSession, raw: unknown, metadata: CommandMetadata): DirectoryGrantView {
    const input = selectDirectoryOperation.input.parse(raw)
    forMember(session, (_tx, id) => id)
    const { record } = validatedHandle(input.handle_id, session, clock(), metadata)
    // Selection is synchronous up to grant issuance, so removing the handle first makes replay impossible.
    handles.delete(record.tokenHash)
    return grants.issueGrant(session, {
      path: record.canonicalPath,
      purpose: input.purpose,
      ...(input.workspace_id ? { workspace_id: input.workspace_id } : {}),
      display_name: record.displayName,
    })
  }

  return { browse, select }
}

export type DirectorySelection = ReturnType<typeof createDirectorySelection>
export type BrowseDirectoriesInput = OperationInput<typeof browseDirectoriesOperation>
export type DirectoryBrowseOutput = OperationOutput<typeof browseDirectoriesOperation>

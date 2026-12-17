import { randomUUID } from 'node:crypto'
import { lstat, open, realpath, rename, rm } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path'
import { desktopConsumeArtifactTicket, desktopIssueArtifactTicket } from '@mofang/contracts/internal'
import { operationFailure } from '@mofang/contracts/public'
import { desktopFileOperations, type DesktopResult } from '../bridge/public-api.js'
import type { startServices } from './processes.js'

function isUnder(directory: string, root: string) {
  const offset = relative(root, directory)
  return offset === '' || !isAbsolute(offset) && offset !== '..' && !offset.startsWith('..' + sep)
}

async function assertRegularTarget(path: string) {
  const target = await lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error
  })
  if (target && (!target.isFile() || target.nlink !== 1)) throw new Error('Invalid export target')
}

async function saveExport(profile: string, selected: string, text: string, canWrite: () => boolean) {
  if (!isAbsolute(selected) || basename(selected).includes(':')) throw new Error('Invalid export target')
  const root = await realpath(profile)
  const parent = await realpath(dirname(selected))
  if (isUnder(parent, root)) throw new Error('Protected export target')
  const destination = join(parent, basename(selected))
  await assertRegularTarget(destination)
  const temporary = join(parent, '.mofang-' + randomUUID() + '.tmp')
  const handle = await open(temporary, 'wx', 0o600)
  try {
    try {
      await handle.writeFile(text, 'utf8')
      await handle.sync()
    } finally {
      await handle.close()
    }
    if (await realpath(parent) !== parent || !canWrite()) throw new Error('Export context changed')
    await assertRegularTarget(destination)
    if (!canWrite()) throw new Error('Export context changed')
    await rename(temporary, destination)
  } finally {
    await rm(temporary, { force: true }).catch(() => {})
  }
}

interface FileRequestContext {
  windowId: string
  signal: AbortSignal
  isCurrent(): boolean
}

export function createArtifactAccess({ profile, invoke, chooseDestination, writeClipboard }: {
  profile: string
  invoke: ReturnType<typeof startServices>['invoke']
  chooseDestination(): Promise<string | undefined>
  writeClipboard?(text: string): void
}) {
  return async function access<T extends keyof typeof desktopFileOperations>(key: T, raw: unknown, context: FileRequestContext):
    Promise<DesktopResult<ReturnType<(typeof desktopFileOperations)[T]['output']['parse']>>> {
    const trace = randomUUID()
    const { signal, windowId, isCurrent } = context
    const spec = desktopFileOperations[key]
    const input = spec.input.safeParse(raw)
    if (!input.success) return operationFailure(trace, trace, 'MALFORMED_REQUEST', 'transport')
    const current = () => !signal.aborted && isCurrent()
    const denied = () => operationFailure(trace, trace, 'ACCESS_DENIED', 'transport')
    if (!current()) return denied()
    const action = key === 'saveArtifactAs' ? 'save_as' : key === 'copyArtifact' ? 'copy' : 'preview'
    const success = (data: unknown) => ({
      request_id: trace, trace_id: trace, ok: true as const,
      data: spec.output.parse(data) as ReturnType<(typeof desktopFileOperations)[T]['output']['parse']>,
    })
    let destination: string | undefined
    if (action === 'save_as') {
      try { destination = await chooseDestination() } catch {
        return operationFailure(trace, trace, 'ARTIFACT_SAVE_FAILED', 'transport')
      }
      if (!current()) return denied()
      if (!destination) return success({ status: 'cancelled' })
    }
    const request = { ...input.data, window_id: windowId, action }
    const ticket = await invoke(desktopIssueArtifactTicket, request, undefined, signal)
    if (!current()) return denied()
    if (!ticket.ok) return ticket
    const permit = desktopIssueArtifactTicket.output.parse(ticket.data)
    const body = await invoke(desktopConsumeArtifactTicket, { ...request, ticket: permit.ticket }, undefined, signal)
    if (!current()) return denied()
    if (!body.ok) return body
    if (key === 'copyArtifact') {
      try {
        const file = desktopConsumeArtifactTicket.output.parse(body.data)
        if (!writeClipboard) throw new Error('Clipboard unavailable')
        writeClipboard(file.text)
        return success({ name: file.name })
      } catch {
        return operationFailure(trace, trace, 'ARTIFACT_COPY_FAILED', 'transport')
      }
    }
    if (!destination) return success(body.data)
    try {
      const file = desktopConsumeArtifactTicket.output.parse(body.data)
      await saveExport(profile, destination, file.text, current)
      return success({ status: 'saved' })
    } catch {
      return operationFailure(trace, trace, 'ARTIFACT_SAVE_FAILED', 'transport')
    }
  }
}

import type { z } from 'zod/v4'
import {
  createWorkspaceOperation, getCapabilitiesOperation, getStatusOperation, listWorkspacesOperation, lookupRequestOperation,
  operationFailure, renameWorkspaceOperation, type CommandMetadata, type Operation,
} from '@mofang/contracts/public'
import { desktopReply, desktopRequest, type DesktopReply, type DesktopRequest } from '@mofang/contracts/internal'
import { PlatformError, type LocalSession, type WorkspacePlatform } from '@mofang/platform-core'

function register<Input extends z.ZodType, Output extends z.ZodType>(
  operation: { name: string; input: Input; output: Output; idempotency: Operation['idempotency'] },
  handle: (session: LocalSession, input: z.output<Input>, metadata: CommandMetadata) => z.output<Output>,
) {
  return { name: operation.name, run(session: LocalSession, request: DesktopRequest, traceId: string): DesktopReply['response'] {
    const data = operation.input.safeParse(request.input)
    if (!data.success || (operation.idempotency === 'required') !== (request.idempotency_key !== undefined)) {
      throw new PlatformError('MALFORMED_REQUEST')
    }
    const result = handle(session, data.data, {
      request_id: request.request_id, idempotency_key: request.idempotency_key ?? '',
    })
    return { ok: true, request_id: request.request_id, trace_id: traceId, data: operation.output.parse(result) }
  } }
}

export function createDesktopDispatch(platform: WorkspacePlatform, authorize: (session: LocalSession) => unknown, newId: () => string) {
  const registrations = [
    register(getStatusOperation, () => platform.getStatus()),
    register(getCapabilitiesOperation, () => ({ schema_version: 1 as const, model_binding_selection: false, event_versions: [] })),
    register(listWorkspacesOperation, platform.listWorkspaces),
    register(createWorkspaceOperation, platform.createWorkspace),
    register(renameWorkspaceOperation, platform.renameWorkspace),
    register(lookupRequestOperation, platform.lookupRequest),
  ]
  const operations = new Map(registrations.map(operation => [operation.name, operation.run]))

  return (raw: unknown, session: LocalSession | null, generation: string) => {
    const parsed = desktopRequest.safeParse(raw)
    if (!parsed.success || parsed.data.generation !== generation) return
    const request = parsed.data
    const trace = newId()
    let response: DesktopReply['response']
    try {
      if (!session || !authorize(session)) throw new PlatformError('SESSION_EXPIRED')
      const execute = operations.get(request.operation)
      if (!execute) throw new PlatformError('CAPABILITY_REQUIRED')
      response = execute(session, request, trace)
    } catch (error) {
      const code = error instanceof PlatformError ? error.code : 'INTERNAL_ERROR'
      response = operationFailure(request.request_id, trace, code, 'platform',
        code === 'INTERNAL_ERROR' && request.idempotency_key !== undefined)
    }
    return desktopReply.parse({
      kind: 'desktop.reply', version: 1, generation, id: request.id, operation: request.operation, response,
    })
  }
}

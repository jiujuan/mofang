// Desktop IPC dispatcher: validates requests and runs handlers declared in the shared static table.
import {
  desktopReply, desktopRequest, type DesktopReply, type DesktopRequest,
} from '@mofang/contracts/internal'
import { operationFailure } from '@mofang/contracts/public'
import {
  asPlatformError, PlatformError, type Capability, type LocalSession, type WorkspacePlatform,
} from '@mofang/platform-core'
import { createHandlerTable, type HandlerServices, type HandlerTable } from './handlers.js'

export { createHandlerTable } from './handlers.js'
export type { HandlerServices, HandlerTable } from './handlers.js'

export interface DesktopDispatchOptions extends HandlerServices {
  platform: WorkspacePlatform
  authorize: (session: LocalSession, capability?: Capability) => unknown
  newId: () => string
  table?: HandlerTable
}

export function createDesktopDispatch(options: DesktopDispatchOptions) {
  const { authorize, newId, table = createHandlerTable(options) } = options
  const entries = new Map(table.map(entry => [entry.operation.name, entry]))

  return (raw: unknown, session: LocalSession | null, generation: string) => {
    const parsed = desktopRequest.safeParse(raw)
    if (!parsed.success || parsed.data.generation !== generation) return
    const request = parsed.data
    return executeRequest(request, session, generation)
  }

  async function executeRequest(request: DesktopRequest, session: LocalSession | null, generation: string) {
    const trace = newId()
    let response: DesktopReply['response']
    try {
      if (!session || !authorize(session)) throw new PlatformError('SESSION_EXPIRED')
      const entry = entries.get(request.operation)
      if (!entry?.handle) throw new PlatformError('CAPABILITY_REQUIRED')
      if (entry.capability !== null && !authorize(session, entry.capability)) throw new PlatformError('ROLE_FORBIDDEN')
      const data = entry.operation.input.safeParse(request.input)
      if (!data.success) {
        throw new PlatformError('MALFORMED_REQUEST', data.error.issues.map(issue => ({
          field: issue.path.map(String).join('.') || 'input', code: issue.code,
        })))
      }
      if ((entry.operation.idempotency === 'required') !== (request.idempotency_key !== undefined)) {
        throw new PlatformError('MALFORMED_REQUEST', [{ field: 'idempotency_key', code: 'required' }])
      }
      const result = await entry.handle(session, data.data, {
        request_id: request.request_id, idempotency_key: request.idempotency_key ?? '',
      })
      response = { ok: true, request_id: request.request_id, trace_id: trace, data: entry.operation.output.parse(result) }
    } catch (error) {
      // Dual module graphs (source TS vs built JS) can produce distinct PlatformError classes; validate by shape.
      const failure = asPlatformError(error)
      const code = failure?.code ?? 'INTERNAL_ERROR'
      response = operationFailure(request.request_id, trace, code, 'platform',
        code === 'INTERNAL_ERROR' && request.idempotency_key !== undefined, failure?.fieldErrors)
    }
    return desktopReply.parse({
      kind: 'desktop.reply', version: 1, generation, id: request.id, operation: request.operation, response,
    })
  }
}

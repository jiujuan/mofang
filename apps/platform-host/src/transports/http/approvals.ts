// HTTP routes for approvals and the read-only audit trail. No session resolver means fail-closed.
import { randomUUID } from 'node:crypto'
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify'
import {
  apiErrorSchema, approvalDecideHeadersSchema, approvalGetHttp, approvalGetOperation, approvalDecideHttp, approvalParamsSchema,
  approvalsListHttp, auditListHttp, operationFailure,
  type ApprovalDecisionResult, type ApprovalView, type AuditEntry, type OperationErrorCode, type OperationInput,
} from '@mofang/contracts/public'
import type { LocalSession } from '@mofang/platform-core'
import { asRoutePlatformError } from './platform-error.js'

export interface ApprovalRouteDeps {
  listApprovals?: (session: LocalSession, input: OperationInput<typeof approvalsListHttp.operation>) => { items: ApprovalView[] }
  getApproval?: (session: LocalSession, input: OperationInput<typeof approvalGetHttp.operation>) => ApprovalView
  decideApproval?: (
    session: LocalSession, input: OperationInput<typeof approvalDecideHttp.operation>,
    metadata: { request_id: string; idempotency_key: string },
  ) => ApprovalDecisionResult
  listAudit?: (session: LocalSession, input: OperationInput<typeof auditListHttp.operation>) => { items: AuditEntry[] }
  resolveSession?: (request: FastifyRequest) => LocalSession | undefined | Promise<LocalSession | undefined>
}

const httpStatusByCode: Partial<Record<OperationErrorCode, number>> = {
  MALFORMED_REQUEST: 400,
  SESSION_EXPIRED: 401,
  ACCESS_DENIED: 403,
  ROLE_FORBIDDEN: 403,
  APPROVAL_NOT_ALLOWED: 403,
  SELF_APPROVAL_FORBIDDEN: 403,
  CAPABILITY_REQUIRED: 403,
  RESOURCE_NOT_FOUND: 404,
  APPROVAL_EXPIRED: 409,
  APPROVAL_ALREADY_DECIDED: 409,
  APPROVAL_INVALIDATED: 409,
  REVISION_CONFLICT: 409,
  KEY_CONFLICT: 409,
  INTERNAL_ERROR: 500,
}

const errorResponse = {
  400: apiErrorSchema, 401: apiErrorSchema, 403: apiErrorSchema, 404: apiErrorSchema,
  409: apiErrorSchema, 500: apiErrorSchema,
}

function sendError(reply: FastifyReply, requestId: string, code: OperationErrorCode,
  fieldErrors?: readonly { field: string; code: string }[]) {
  const failure = operationFailure(requestId, requestId, code, 'platform', false, fieldErrors)
  if (!failure.ok) return reply.code(httpStatusByCode[code] ?? 500).send(failure.error)
  return reply.code(500).send(failure)
}

function requestIdOf(request: FastifyRequest) {
  const header = request.headers['x-request-id']
  return typeof header === 'string' && /^\S+$/.test(header) ? header : randomUUID()
}

export function createApprovalRoutes(deps: ApprovalRouteDeps = {}): FastifyPluginAsync {
  return async app => {
    const listed = approvalsListHttp
    app.route({
      method: listed.method, url: listed.path,
      schema: { operationId: listed.operation.name, querystring: listed.operation.input,
        response: { [listed.successStatus]: listed.operation.output, ...errorResponse } },
      async handler(request, reply) {
        const requestId = requestIdOf(request)
        const input = listed.operation.input.safeParse(request.query)
        if (!input.success) return sendError(reply, requestId, 'MALFORMED_REQUEST')
        if (!deps.listApprovals) return sendError(reply, requestId, 'CAPABILITY_REQUIRED')
        try {
          const session = await deps.resolveSession?.(request)
          if (!session) return sendError(reply, requestId, 'SESSION_EXPIRED')
          return reply.code(listed.successStatus).send(listed.operation.output.parse(deps.listApprovals(session, input.data)))
        } catch (error) {
          const failure = asRoutePlatformError(error)
          if (failure) return sendError(reply, requestId, failure.code, failure.fieldErrors)
          return sendError(reply, requestId, 'INTERNAL_ERROR')
        }
      },
    })

    const fetched = approvalGetHttp
    app.route({
      method: fetched.method, url: fetched.path,
      schema: { operationId: fetched.operation.name, params: approvalParamsSchema,
        response: { [fetched.successStatus]: fetched.operation.output, ...errorResponse } },
      async handler(request, reply) {
        const requestId = requestIdOf(request)
        if (!deps.getApproval) return sendError(reply, requestId, 'CAPABILITY_REQUIRED')
        try {
          const session = await deps.resolveSession?.(request)
          if (!session) return sendError(reply, requestId, 'SESSION_EXPIRED')
          const params = approvalGetOperation.input.safeParse(request.params)
          if (!params.success) return sendError(reply, requestId, 'MALFORMED_REQUEST')
          const result = deps.getApproval(session, params.data)
          return reply.code(fetched.successStatus).send(fetched.operation.output.parse(result))
        } catch (error) {
          const failure = asRoutePlatformError(error)
          if (failure) return sendError(reply, requestId, failure.code, failure.fieldErrors)
          return sendError(reply, requestId, 'INTERNAL_ERROR')
        }
      },
    })

    const decided = approvalDecideHttp
    app.route({
      method: decided.method, url: decided.path,
      schema: { operationId: decided.operation.name, params: approvalParamsSchema,
        headers: approvalDecideHeadersSchema, body: decided.operation.input,
        response: { [decided.successStatus]: decided.operation.output, ...errorResponse } },
      async handler(request, reply) {
        const headers = approvalDecideHeadersSchema.safeParse(request.headers)
        const params = approvalParamsSchema.safeParse(request.params)
        const body = request.body && typeof request.body === 'object' ? request.body : {}
        const input = params.success
          ? decided.operation.input.safeParse({ ...body, approval_id: params.data.approval_id })
          : { success: false as const }
        const fallbackId = requestIdOf(request)
        const requestId = headers.success ? headers.data['x-request-id'] : fallbackId
        if (!headers.success || !input.success) {
          return sendError(reply, requestId, 'MALFORMED_REQUEST')
        }
        if (!deps.decideApproval) return sendError(reply, requestId, 'CAPABILITY_REQUIRED')
        try {
          const session = await deps.resolveSession?.(request)
          if (!session) return sendError(reply, requestId, 'SESSION_EXPIRED')
          const result = await deps.decideApproval(session, input.data, {
            request_id: requestId, idempotency_key: headers.data['idempotency-key'],
          })
          return reply.code(decided.successStatus).send(decided.operation.output.parse(result))
        } catch (error) {
          const failure = asRoutePlatformError(error)
          if (failure) return sendError(reply, requestId, failure.code, failure.fieldErrors)
          return sendError(reply, requestId, 'INTERNAL_ERROR')
        }
      },
    })

    const audited = auditListHttp
    app.route({
      method: audited.method, url: audited.path,
      schema: { operationId: audited.operation.name, querystring: audited.operation.input,
        response: { [audited.successStatus]: audited.operation.output, ...errorResponse } },
      async handler(request, reply) {
        const requestId = requestIdOf(request)
        const input = audited.operation.input.safeParse(request.query)
        if (!input.success) return sendError(reply, requestId, 'MALFORMED_REQUEST')
        if (!deps.listAudit) return sendError(reply, requestId, 'CAPABILITY_REQUIRED')
        try {
          const session = await deps.resolveSession?.(request)
          if (!session) return sendError(reply, requestId, 'SESSION_EXPIRED')
          return reply.code(audited.successStatus).send(audited.operation.output.parse(deps.listAudit(session, input.data)))
        } catch (error) {
          const failure = asRoutePlatformError(error)
          if (failure) return sendError(reply, requestId, failure.code, failure.fieldErrors)
          return sendError(reply, requestId, 'INTERNAL_ERROR')
        }
      },
    })
  }
}

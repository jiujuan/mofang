// Public identity contracts: held roles, active role, capability list and the role switch command.
import { z } from 'zod/v4'
import { idSchema, revisionSchema } from '../shared/fields.js'
import { apiErrorSchema } from './errors.js'
import { commandRequestSchema, type Operation } from './operation.js'

export const localRoleSchema = z.enum(['Admin', 'Builder', 'Member', 'Approver'])
export type LocalRole = z.output<typeof localRoleSchema>

// Stable capability names shared with the UI shell; the server remains the only place that decides access.
export const identityCapabilities = [
  'workbench.use',
  'agents.read',
  'agents.manage',
  'runtime.manage',
  'audit.read',
  'approval.confirm',
  'approval.review',
  'identity.switch',
  'identity.manage',
] as const
export const identityCapabilitySchema = z.enum(identityCapabilities)
export type IdentityCapability = z.output<typeof identityCapabilitySchema>

// Single role-capability table shared by server authorization and the read-only UI matrix.
export const roleCapabilities: Record<LocalRole, readonly IdentityCapability[]> = {
  Member: ['workbench.use', 'agents.read', 'approval.confirm', 'identity.switch'],
  Builder: ['workbench.use', 'agents.read', 'agents.manage', 'approval.confirm', 'identity.switch'],
  Approver: ['approval.review', 'approval.confirm', 'identity.switch'],
  Admin: [
    'agents.read', 'agents.manage', 'runtime.manage', 'audit.read',
    'approval.confirm', 'approval.review', 'identity.switch', 'identity.manage',
  ],
}

export const identityCurrentSchema = z.strictObject({
  account_id: idSchema,
  roles: z.array(localRoleSchema).min(1).max(4),
  active_role: localRoleSchema,
  capabilities: z.array(identityCapabilitySchema).max(identityCapabilities.length),
  revision: revisionSchema,
}).refine(identity => identity.roles.includes(identity.active_role), { message: 'active_role_not_held', path: ['active_role'] })

export const identityCurrentOperation = {
  name: 'identity.current', kind: 'query', idempotency: 'none',
  input: z.strictObject({}),
  output: identityCurrentSchema,
  error: apiErrorSchema,
} as const satisfies Operation

export const switchRoleOperation = {
  name: 'identity.switchRole', kind: 'command', idempotency: 'required',
  input: z.strictObject({
    role: localRoleSchema,
    expected_revision: revisionSchema,
  }),
  output: identityCurrentSchema,
  error: apiErrorSchema,
} as const satisfies Operation

export const switchRoleRequestSchema = commandRequestSchema(switchRoleOperation)

export const identityCurrentHttp = {
  operation: identityCurrentOperation,
  method: 'GET',
  path: '/api/v1/identity/current',
  query: identityCurrentOperation.input,
  successStatus: 200,
} as const

export const switchRoleHeadersSchema = z.object({
  'x-request-id': idSchema,
  'idempotency-key': idSchema,
})

export const switchRoleHttp = {
  operation: switchRoleOperation,
  method: 'POST',
  path: '/api/v1/identity/role',
  headers: switchRoleHeadersSchema,
  successStatus: 200,
} as const

export type IdentityCurrent = z.output<typeof identityCurrentSchema>

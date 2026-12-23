// Role capability matrix and per-operation capability declarations for local authorization.
import { roleCapabilities, type IdentityCapability } from '@mofang/contracts/public'
import type { LocalRole } from './identity-repo.js'

export type Capability = IdentityCapability

// Canonical order keeps identity.current output and tests stable across roles.
const capabilityOrder: readonly Capability[] = [
  'workbench.use', 'agents.read', 'agents.manage', 'runtime.manage', 'audit.read',
  'approval.confirm', 'approval.review', 'identity.switch', 'identity.manage',
]

export function capabilitiesForRole(role: LocalRole): Capability[] {
  return capabilityOrder.filter(capability => roleCapabilities[role].includes(capability))
}

export function roleHasCapability(role: LocalRole, capability: Capability): boolean {
  return roleCapabilities[role].includes(capability)
}

// Every operation declares the capability it requires; the application layer rechecks it inside each transaction.
// Public status/capability queries are open to every authenticated session and declare null.
export const operationCapabilities = {
  'platform.getStatus': null,
  'platform.getCapabilities': null,
  'workspaces.list': 'workbench.use',
  'workspaces.create': 'workbench.use',
  'workspaces.rename': 'workbench.use',
  'workspaces.archive': 'workbench.use',
  'workspaces.restore': 'workbench.use',
  'workspaces.bindDirectory': 'workbench.use',
  'workspaces.trustDirectory': 'workbench.use',
  'workspaces.setIsolationPolicy': 'workbench.use',
  'workspaces.directoryStatus': 'workbench.use',
  'directories.issueGrant': 'workbench.use',
  'directories.browse': 'workbench.use',
  'directories.select': 'workbench.use',
  'executions.workspaceChanges': 'workbench.use',
  'executions.previewWorkspaceChanges': 'workbench.use',
  'executions.resolveWorkspaceChanges': 'workbench.use',
  'executions.closeWorkspaceChangesRecovery': 'workbench.use',
  'inputs.upload': 'workbench.use',
  'inputs.chooseAndUpload': 'workbench.use',
  'tasks.submit': 'workbench.use',
  'tasks.continue': 'workbench.use',
  'tasks.retry': 'workbench.use',
  'tasks.cancel': 'workbench.use',
  'tasks.list': 'workbench.use',
  'tasks.recent': 'workbench.use',
  'workbench.overview': 'workbench.use',
  'tasks.get': 'workbench.use',
  'tasks.inspect': 'workbench.use',
  'tasks.context': 'workbench.use',
  'tasks.timeline': 'workbench.use',
  'sessions.events': 'workbench.use',
  'sessions.messages': 'workbench.use',
  'deliveries.list': 'workbench.use',
  'deliveries.retry': 'workbench.use',
  'deliveries.provenance': 'workbench.use',
  'reviews.create': 'workbench.use',
  'artifacts.preview': 'workbench.use',
  'artifacts.copy': 'workbench.use',
  'artifacts.saveAs': 'workbench.use',
  'artifacts.issueTicket': 'workbench.use',
  'artifacts.consumeTicket': 'workbench.use',
  'requests.lookup': 'workbench.use',
  'agents.list': 'agents.read',
  'agents.runSummary': 'agents.read',
  'agents.get': 'agents.read',
  'agents.versions': 'agents.read',
  'agents.publish': 'agents.manage',
  'agents.saveDraft': 'agents.manage',
  'agents.discardDraft': 'agents.manage',
  'agents.disable': 'agents.manage',
  'agents.enable': 'agents.manage',
  'agents.runtimeOptions': 'agents.read',
  'agents.saveRuntimeProfile': 'agents.manage',
  'runtime.diagnostics': 'runtime.manage',
  'runtime.overview': 'runtime.manage',
  'runtime.reprobe': 'runtime.manage',
  'identity.current': 'identity.switch',
  'identity.switchRole': 'identity.switch',
  'tools.list': 'agents.read',
  'approvals.list': 'approval.confirm',
  'approvals.get': 'approval.confirm',
  'approvals.decide': 'approval.confirm',
  'audit.list': 'audit.read',
} as const satisfies Record<string, Capability | null>

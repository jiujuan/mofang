// Tool catalog application operations: built-in seeding and the read-only tools.list query.
import {
  toolsListOperation, type CommandMetadata, type OperationInput, type OperationOutput,
} from '@mofang/contracts/public'
import type { LocalSession } from '../identity/local-identity.js'
import { authorizeHeldRole, requireLocalActor } from '../identity/local-identity.js'
import { operationCapabilities } from '../identity/capabilities.js'
import type { LocalTransaction, ServiceDependencies } from '../dependencies.js'
import { initialToolCatalog, parseToolCatalogRecord, type ToolCatalogRecord } from '../governance/tool-catalog.js'
import { PlatformError } from '../kernel/errors.js'

export type ToolCatalogDeps = ServiceDependencies

function toSummary(record: ToolCatalogRecord) {
  let spec
  try {
    spec = parseToolCatalogRecord(record)
  } catch {
    throw new PlatformError('INTERNAL_ERROR')
  }
  return {
    tool_id: record.toolId,
    name: record.name,
    purpose: spec.purpose,
    status: record.status,
    version: record.versionNo,
    risk_level: spec.risk_level,
    parameter_constraints: spec.parameter_constraints,
  }
}

export function initializeToolCatalog(deps: ToolCatalogDeps, session: LocalSession): ToolCatalogRecord[] {
  return deps.transaction(({ identity, tools }) => {
    // Built-in tools are provisioned for an account holding Admin; the active role may be Member.
    const actor = authorizeHeldRole(identity.account(), session, 'Admin')
    if (!actor) throw new PlatformError('ACCESS_DENIED')
    const now = deps.clock()
    for (const entry of initialToolCatalog) {
      if (tools.findLatestTool(entry.id)) continue
      const specJson = JSON.stringify(entry.spec)
      tools.ensureTool({
        id: entry.id,
        name: entry.name,
        versionId: deps.newId(),
        specJson,
        digest: deps.hash(specJson),
        createdBy: actor.actorId,
        createdAt: now,
      })
    }
    return tools.listTools()
  })
}

export function createToolCatalogOperations({ transaction }: ToolCatalogDeps) {
  return {
    listTools(
      session: LocalSession,
      _input: OperationInput<typeof toolsListOperation> = {},
      _metadata?: CommandMetadata,
    ): OperationOutput<typeof toolsListOperation> {
      return transaction((tx: LocalTransaction) => {
        requireLocalActor(tx.identity.account(), session, operationCapabilities['tools.list'])
        return toolsListOperation.output.parse({ items: tx.tools.listTools().map(toSummary) })
      })
    },
  }
}

export type ToolCatalogOperations = ReturnType<typeof createToolCatalogOperations>

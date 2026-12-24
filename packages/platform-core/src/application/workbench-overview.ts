// Workbench overview query orchestration: one authorized snapshot of KPIs, todos, tabbed recent tasks and module cards.
import {
  workbenchOverviewOperation, type ApprovalView, type RuntimeOverviewResult,
  type WorkbenchApprovalTodo, type WorkbenchOverviewResult, type WorkbenchOverviewTab,
} from '@mofang/contracts/public'
import type { LocalTransaction } from '../dependencies.js'
import { capabilitiesForRole, operationCapabilities, roleHasCapability } from '../identity/capabilities.js'
import { requireLocalActor, type LocalSession } from '../identity/local-identity.js'
import { PlatformError } from '../kernel/errors.js'
import type { TaskRecord } from '../tasks/task-repo.js'
import { taskListItem, turnSummaries } from '../tasks/task-view.js'
import { taskQueueWait } from './task-queue-wait.js'
import { auditWindowStart, projectModuleCards } from '../workbench/overview.js'
import { createDirectoryBindings, type DirectoryBindingDeps } from './directory-binding.js'
import { approvalViewOf } from './approvals.js'

export interface WorkbenchOverviewDeps extends DirectoryBindingDeps {
  // Read-only runtime overview port for Admin module health; failures degrade only the runtime card.
  runtimeOverview?: (session: LocalSession) => Promise<RuntimeOverviewResult>
}

export function createWorkbenchOverview(deps: WorkbenchOverviewDeps) {
  const { transaction, clock } = deps
  const directories = createDirectoryBindings(deps)

  function projectRows(tx: LocalTransaction, rows: TaskRecord[], now: number) {
    return rows.flatMap(row => {
      try {
        return [taskListItem(
          row, now, turnSummaries(tx.turns.list(row.task.id)), taskQueueWait(tx, row, now, directories.currentDevice()))]
      } catch {
        // A single task with an unreadable snapshot must not suppress the remaining healthy tasks or KPI totals.
        return []
      }
    })
  }

  return {
    async overview(
      session: LocalSession, raw: unknown = {},
    ): Promise<WorkbenchOverviewResult> {
      const parsed = workbenchOverviewOperation.input.safeParse(raw)
      if (!parsed.success) throw new PlatformError('MALFORMED_REQUEST')
      const input = parsed.data
      const activeTab: WorkbenchOverviewTab = input.tab ?? 'all'

      const snapshot = transaction(tx => {
        const actor = requireLocalActor(tx.identity.account(), session, operationCapabilities['workbench.overview'])
        const { actorId, activeRole: role } = actor
        const capabilities = capabilitiesForRole(role)
        const now = clock()

        const tabs = {
          all: tx.tasks.countRecentOwned(actorId, undefined, { tab: 'all' }),
          in_progress: tx.tasks.countRecentOwned(actorId, undefined, { tab: 'in_progress' }),
          pending: tx.tasks.countRecentOwned(actorId, undefined, { tab: 'pending' }),
          delivered: tx.tasks.countRecentOwned(actorId, undefined, { tab: 'delivered' }),
          delivery_failed: tx.tasks.countRecentOwned(actorId, undefined, { tab: 'delivery_failed' }),
        }

        let after: TaskRecord | undefined
        if (input.cursor) {
          after = tx.tasks.findOwned(actorId, input.cursor)
          if (!after || !tx.workspaces.findOwned(actorId, after.task.workspaceId)) throw new PlatformError('INVALID_CURSOR')
        }
        const limit = input.limit ?? 20
        const pageRows = tx.tasks.listRecentOwned(actorId, after, limit + 1, undefined, { tab: activeTab })
        const pageSlice = pageRows.slice(0, limit)
        const pageItems = projectRows(tx, pageSlice, now)

        const review = roleHasCapability(role, 'approval.review')
        const canConfirm = roleHasCapability(role, 'approval.confirm')
        const pendingRecords = canConfirm
          ? tx.approvals.list()
              .filter(record => record.status === 'Pending' && record.expiresAt > now &&
                (review || record.requesterId === actorId))
              .sort((left, right) => left.expiresAt - right.expiresAt || left.requestedAt - right.requestedAt)
          : []
        const approvals: WorkbenchApprovalTodo[] = pendingRecords.slice(0, 32).flatMap(record => {
          try {
            const approval: ApprovalView = approvalViewOf(tx, record)
            const ownerRow = tx.tasks.execution(record.executionId)
            const ownTaskId = ownerRow && ownerRow.task.ownerId === actorId &&
              tx.workspaces.findOwned(actorId, ownerRow.task.workspaceId)
              ? ownerRow.task.id : undefined
            return [{ approval, ...(ownTaskId === undefined ? {} : { task_id: ownTaskId }) }]
          } catch {
            return []
          }
        })

        const awaitingInputCount = tx.tasks.countRecentOwned(actorId, undefined, { status: 'awaiting_input' })
        const awaitingRows = tx.tasks.listRecentOwned(actorId, undefined, 32, undefined, { status: 'awaiting_input' })

        const ownedAgents = roleHasCapability(role, 'agents.read')
          ? tx.agents.listOwnedAgents(actorId, undefined, 500) : []
        const auditEntries = roleHasCapability(role, 'audit.read')
          ? tx.audit.list({ since: auditWindowStart(now) }) : []

        return {
          capabilities,
          canManageRuntime: roleHasCapability(role, 'runtime.manage'),
          generatedAt: new Date(now).toISOString(),
          tabs,
          recent: {
            items: pageItems,
            next_cursor: pageRows.length > limit ? pageSlice.at(-1)?.task.id ?? null : null,
            total: tabs[activeTab],
            tab: activeTab,
          },
          kpi: {
            in_progress: tabs.in_progress,
            awaiting_me: pendingRecords.length + awaitingInputCount,
            delivered: tabs.delivered,
            abnormal: tx.tasks.countRecentOwned(actorId, undefined, { tab: 'abnormal' }),
            awaiting_confirm: pendingRecords.length,
            awaiting_input: awaitingInputCount,
          },
          todos: { approvals, awaiting_input: projectRows(tx, awaitingRows, now) },
          metrics: {
            highRiskApprovals: pendingRecords.filter(record => record.riskLevel === 'high').length,
            ownedAgents: ownedAgents.length,
            activeAgents: ownedAgents.filter(agent => agent.status === 'active' && agent.currentVersionId !== null).length,
            auditRecent: auditEntries.length,
            auditFailed: auditEntries.filter(entry => entry.outcome === 'failed').length,
          },
        }
      })

      let runtime: RuntimeOverviewResult | undefined
      if (snapshot.canManageRuntime && deps.runtimeOverview) {
        runtime = await deps.runtimeOverview(session).catch(() => undefined)
      }

      const modules = projectModuleCards({
        capabilities: snapshot.capabilities,
        tabs: snapshot.tabs,
        abnormalTasks: snapshot.kpi.abnormal,
        pendingApprovals: snapshot.kpi.awaiting_confirm,
        highRiskApprovals: snapshot.metrics.highRiskApprovals,
        ownedAgents: snapshot.metrics.ownedAgents,
        activeAgents: snapshot.metrics.activeAgents,
        runtime,
        auditRecent: snapshot.metrics.auditRecent,
        auditFailed: snapshot.metrics.auditFailed,
      })

      return workbenchOverviewOperation.output.parse({
        generated_at: snapshot.generatedAt,
        kpi: snapshot.kpi,
        todos: snapshot.todos,
        tabs: snapshot.tabs,
        recent: snapshot.recent,
        modules,
      })
    },
  }
}

export type WorkbenchOverviewOperations = ReturnType<typeof createWorkbenchOverview>

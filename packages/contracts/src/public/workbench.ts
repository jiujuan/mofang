// Public workbench overview contract: KPI counts, action todos, role-scoped module health and tabbed recent tasks.
import { z } from 'zod/v4'
import { idSchema, timestampSchema } from '../shared/fields.js'
import { approvalViewSchema } from './approvals.js'
import { apiErrorSchema } from './errors.js'
import type { Operation } from './operation.js'
import { pageInputFields, pageSchema } from './pagination.js'
import { taskListItemSchema } from './tasks.js'

export const workbenchOverviewTabSchema = z.enum(['all', 'in_progress', 'pending', 'delivered', 'delivery_failed'])
export type WorkbenchOverviewTab = z.output<typeof workbenchOverviewTabSchema>

export const moduleHealthStatusSchema = z.enum(['normal', 'attention', 'degraded'])
export type ModuleHealthStatus = z.output<typeof moduleHealthStatusSchema>

export const workbenchModuleKeySchema = z.enum(['tasks', 'agents', 'runtime', 'approvals', 'deliveries', 'audit'])
export type WorkbenchModuleKey = z.output<typeof workbenchModuleKeySchema>

// Module cards navigate either back to a workbench view/tab or to an admin section; the host never emits a target
// inside an admin section that the current active role cannot open.
export const workbenchModuleTargetSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('workbench'), tab: workbenchOverviewTabSchema.optional() }),
  z.strictObject({ kind: z.literal('admin'), section: z.enum(['agents', 'runtime', 'approvals', 'audit', 'roles']) }),
])
export type WorkbenchModuleTarget = z.output<typeof workbenchModuleTargetSchema>

export const workbenchModuleMetricSchema = z.strictObject({
  label: z.string().min(1).max(40),
  value: z.union([z.string().min(1).max(64), z.int().min(0)]),
})

export const workbenchModuleCardSchema = z.strictObject({
  module: workbenchModuleKeySchema,
  status: moduleHealthStatusSchema,
  metrics: z.array(workbenchModuleMetricSchema).min(2).max(3),
  target: workbenchModuleTargetSchema,
})
export type WorkbenchModuleCard = z.output<typeof workbenchModuleCardSchema>

const countSchema = z.int().min(0)

export const workbenchKpiSchema = z.strictObject({
  in_progress: countSchema,
  awaiting_me: countSchema,
  delivered: countSchema,
  abnormal: countSchema,
  // Sub-counts of awaiting_me: visible pending approvals plus tasks awaiting user input.
  awaiting_confirm: countSchema,
  awaiting_input: countSchema,
})
export type WorkbenchKpi = z.output<typeof workbenchKpiSchema>

// task_id is present only when the caller owns the approval's task and may open it directly.
export const workbenchApprovalTodoSchema = z.strictObject({
  approval: approvalViewSchema,
  task_id: idSchema.optional(),
})
export type WorkbenchApprovalTodo = z.output<typeof workbenchApprovalTodoSchema>

export const workbenchTodosSchema = z.strictObject({
  approvals: z.array(workbenchApprovalTodoSchema).max(32),
  awaiting_input: z.array(taskListItemSchema).max(32),
})
export type WorkbenchTodos = z.output<typeof workbenchTodosSchema>

export const workbenchTabCountsSchema = z.strictObject({
  all: countSchema,
  in_progress: countSchema,
  pending: countSchema,
  delivered: countSchema,
  delivery_failed: countSchema,
})
export type WorkbenchTabCounts = z.output<typeof workbenchTabCountsSchema>

export const workbenchOverviewResultSchema = z.strictObject({
  generated_at: timestampSchema,
  kpi: workbenchKpiSchema,
  todos: workbenchTodosSchema,
  tabs: workbenchTabCountsSchema,
  recent: pageSchema(taskListItemSchema).extend({ total: countSchema, tab: workbenchOverviewTabSchema }),
  modules: z.array(workbenchModuleCardSchema).max(6),
})
export type WorkbenchOverviewResult = z.output<typeof workbenchOverviewResultSchema>

export const workbenchOverviewInputSchema = z.strictObject({
  tab: workbenchOverviewTabSchema.optional(),
  ...pageInputFields,
})

export const workbenchOverviewOperation = {
  name: 'workbench.overview', kind: 'query', idempotency: 'none',
  input: workbenchOverviewInputSchema,
  output: workbenchOverviewResultSchema,
  error: apiErrorSchema,
} as const satisfies Operation

export const workbenchOverviewHttp = {
  operation: workbenchOverviewOperation, method: 'GET', path: '/api/v1/workbench/overview',
  query: workbenchOverviewOperation.input, successStatus: 200,
} as const

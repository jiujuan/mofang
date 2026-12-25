# TASK-10 Delivery 摘要 `projectDeliverySummary` 与 raw 读模型

> 所属专项：[Repository 状态机与业务规则修复](../README.md) · 所属阶段：Phase 4 Delivery 交付规则与读写分离 · 状态：**待执行**

> 开始前请阅读共享规则：[§0 源码复核校准说明](../03-Repository-State-Rules-Task-Execution.md#0-源码复核校准说明执行前必读) · [§1 全局执行纪律与技术约束](../03-Repository-State-Rules-Task-Execution.md#1-全局执行纪律与技术约束) · [§2 依赖图与阶段门禁](../03-Repository-State-Rules-Task-Execution.md#2-task-依赖图与并行分组)

---

**元信息**
- 依赖：TASK-09｜提交：`refactor(delivery): move delivery summary derivation to domain`

**端口修改**：`packages/platform-core/src/delivery/deliveries-repo.ts`
1. 新增导出接口 `DeliverySummarySourceRow`（纯内部类型，字段名全部 camelCase）：
   ```ts
   export interface DeliverySummarySourceRow {
     readonly itemId: string
     readonly key: string
     readonly required: boolean
     readonly rawStatus: DeliveryStatus
     readonly rawReasonCode: string | null
     readonly executionState: string
     readonly executionFailurePhase: string | null
     readonly executionErrorCode: string | null
     readonly lastAttemptId: string | null
     readonly artifacts: DeliveryList['items'][number]['artifacts']
   }
   ```
2. 删除 `items(row: TaskRecord): DeliveryList['items']`（先在终端跑 `grep -rn "\.deliveries\.items(" packages apps tests` 确认输出为空；TASK-18 会再次核对）。
3. `itemsForExecution(executionId: string): DeliverySummarySourceRow[]`。

**更新 `dependencies.ts`**：在 `delivery/deliveries-repo.js` 的 `export type` 列表加入 `DeliverySummarySourceRow`。

**Domain 纯函数追加到 `delivery-policy.ts`**：
```ts
import { deliverySummarySchema, type DeliveryList } from '@mofang/contracts/public'

export function projectDeliverySummary(row: DeliverySummarySourceRow): DeliveryList['items'][number] {
  const interrupted = row.rawStatus === 'pending' && row.executionFailurePhase === 'delivery'
  const status = interrupted
    ? (row.executionErrorCode === 'candidate_persistence_failed' ? 'invalid' : 'transfer_failed')
    : row.rawStatus
  const reason = interrupted ? row.executionErrorCode : row.rawReasonCode
  const retryable = status === 'transfer_failed' && row.executionState === 'Failed' &&
    row.executionFailurePhase === 'delivery' && row.executionErrorCode === 'publish_failed'
  return {
    ...deliverySummarySchema.parse({ key: row.key, required: row.required, status }),
    item_id: row.itemId, last_attempt_id: row.lastAttemptId, reason_code: reason, artifacts: row.artifacts,
    allowed_actions: row.artifacts.some(file => file.availability === 'available') ? ['preview', 'save_as']
      : retryable ? ['retry_delivery'] : [],
  }
}
```
（保留 `deliverySummarySchema.parse` 与原 `deliveries-repo.ts:105` 完全一致，保证 Zod 校验行为不变。）

**修改 SQLite `packages/storage/src/sqlite/deliveries-repo.ts`**
1. 删除无人调用的 `mediaTypeOf`（`:35-43`）和 `summaryRows` 中的 `interrupted/status/reason/retryable` 计算与 `deliverySummarySchema` 导入。
2. `summaryRows(executionId)` 改返回 `DeliverySummarySourceRow[]`：保留原有 5 个查询（execution/turn/task join、items 按 `itemKey` asc、attempts、`artifacts`、context snapshot、assistant message）和 `files` 的 `artifactSchema.parse` 逻辑（`:89-96`），map 成 raw 字段对象（`itemId: item.id, key: item.itemKey, rawStatus: item.status as DeliveryStatus, ...`）。
3. 删除返回对象里的 `items(row) { ... }`；`itemsForExecution(executionId) { return summaryRows(executionId) }`。

**修改调用方 `delivery-operations.ts`**：
- 在 `renderDeliveryTurns`（`:281,284`）把 `deliveries.itemsForExecution(...)` 改为 `deliveries.itemsForExecution(...).map(projectDeliverySummary)`；其余 `renderDeliveryTurns` 逻辑不变。

**测试**
1. 在 `tests/unit/delivery-policy.test.mjs` 增加 `projectDeliverySummary` 矩阵（覆盖 `interrupted` true/false × `candidate_persistence_failed`/`publish_failed`/其他 × Execution state × 有/无 `available` artifact 全组合），断言输出对象键集合与 `TASK-01` 基线快照一致。
2. 跑 `result-delivery.test.mjs`、`workspaces.test.mjs`、`local-storage.test.mjs`（确认无测试调用已删除的 `tx.deliveries.items`）。

**验证命令**
```bash
pnpm build && node --test tests/unit/delivery-policy.test.mjs tests/integration/result-delivery.test.mjs tests/integration/workspaces.test.mjs tests/integration/local-storage.test.mjs
pnpm check:boundaries
```

---

**导航**：[任务索引](./README.md) · [上一任务 TASK-09](./TASK-09-delivery-policy-helpers.md) · [下一任务 TASK-11](./TASK-11-delivery-source-selection.md) · [总览与全局规则](../03-Repository-State-Rules-Task-Execution.md)

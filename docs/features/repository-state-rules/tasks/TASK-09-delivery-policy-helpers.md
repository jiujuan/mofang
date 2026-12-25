# TASK-09 Delivery 基础纯策略与重试资格抽取

> 所属专项：[Repository 状态机与业务规则修复](../README.md) · 所属阶段：Phase 4 Delivery 交付规则与读写分离 · 状态：**待执行**

> 开始前请阅读共享规则：[§0 源码复核校准说明](../03-Repository-State-Rules-Task-Execution.md#0-源码复核校准说明执行前必读) · [§1 全局执行纪律与技术约束](../03-Repository-State-Rules-Task-Execution.md#1-全局执行纪律与技术约束) · [§2 依赖图与阶段门禁](../03-Repository-State-Rules-Task-Execution.md#2-task-依赖图与并行分组)

---

**元信息**
- 依赖：TASK-01｜提交：`refactor(platform-core): extract pure delivery policy helpers`

**新增文件**：`packages/platform-core/src/delivery/delivery-policy.ts`

第一版先放纯基础规则（后续 TASK-10～13 继续往本文件追加函数，不新建更多碎文件，符合内聚原则）：
1. 常量：`export const retryableDeliveryErrorCode = 'publish_failed'`、`export const validDeliveryNamePattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/`。
2. `mediaTypeFor(name: string): string`：从 `delivery-operations.ts:63-71` 原样搬来（`.md/.csv/.tsv/.json/.pdf` 映射与 `text/plain` 兜底，字符串逐字符不变）。
3. `isRetryableFailedDelivery`：供 `prepareRetryDelivery`（原 `:400-402`）使用，精确公式：
   `failed.status === 'failed' && failed.errorCode === retryableDeliveryErrorCode && item.status === 'transfer_failed' && item.reasonCode === failed.errorCode && latest?.id === failed.id`。
4. `canStartManualRetry(currentItem: { status: string } | undefined, latest: { id: string } | undefined, failedId: string): boolean`：精确对应原 `:433` `Boolean(currentItem && currentItem.status === 'transfer_failed' && latest?.id === failedId)`。
5. `otherRequiredMissing(manifest: readonly { id: string; required: boolean; status: string }[], currentItemId: string): boolean`：`manifest.some(item => item.id !== currentItemId && item.required && item.status !== 'verified')`（原 `:225-226`）。
6. `attemptViewTaskResult(baseResult: DeliveryList['task_result'], isLatest: boolean, attemptItems: readonly { status: string }[]): DeliveryList['task_result']`：精确对应原 `:285-289`（`if (!isLatest && result === 'delivery_failed' && attemptItems.some(item => item.status === 'verified')) return 'delivered'; return baseResult`）。`baseResult` 由调用方传 `isLatest ? record.taskResult : taskResultForExecution(...)`，本模块**不 import `tasks/*`**。

**修改 `application/delivery-operations.ts` 委托调用**
- 删除本地 `retryableFailure`、`validDeliveryName`、`mediaTypeFor`，改从 `../delivery/delivery-policy.js` 导入 `retryableDeliveryErrorCode as retryableFailure`（或替换引用名）、`validDeliveryNamePattern as validDeliveryName`、`mediaTypeFor` 等；`prepareRetryDelivery` 的 `RESOURCE_NOT_FOUND` 查找顺序和 `target.executionState/failurePhase` 判断（`:392-398`）保留在 application 原位置不动，只把 `:400-402` 复合布尔替换为 `!isRetryableFailedDelivery(...)`；`startRetryDelivery` `:433` 替换为 `!canStartManualRetry(...)`；`commitPlannedDelivery` 的 `otherRequiredMissing` 和 `renderDeliveryTurns` 的结果覆盖改用纯函数。

**导出与测试**
- `package.json` 增加 `./delivery/delivery-policy`。
- 在 `tests/unit/delivery-policy.test.mjs` 编写上述 6 项的表驱动单测（含文件名边界：空、超长 129、首字符点/横杠、合法 128 长度；MIME 大小写扩展名）。

**验证命令**
```bash
pnpm build && node --test tests/unit/delivery-policy.test.mjs tests/integration/result-delivery.test.mjs
pnpm check:boundaries
```

---

**导航**：[任务索引](./README.md) · [上一任务 TASK-08](./TASK-08-approval-write-plans.md) · [下一任务 TASK-10](./TASK-10-delivery-summary-projection.md) · [总览与全局规则](../03-Repository-State-Rules-Task-Execution.md)

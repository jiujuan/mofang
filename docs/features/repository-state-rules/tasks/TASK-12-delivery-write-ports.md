# TASK-12 Delivery 写端口条件化、`turnPatch` 与验证计划

> 所属专项：[Repository 状态机与业务规则修复](../README.md) · 所属阶段：Phase 4 Delivery 交付规则与读写分离 · 状态：**待执行**

> 开始前请阅读共享规则：[§0 源码复核校准说明](../03-Repository-State-Rules-Task-Execution.md#0-源码复核校准说明执行前必读) · [§1 全局执行纪律与技术约束](../03-Repository-State-Rules-Task-Execution.md#1-全局执行纪律与技术约束) · [§2 依赖图与阶段门禁](../03-Repository-State-Rules-Task-Execution.md#2-task-依赖图与并行分组)

---

**元信息**
- 依赖：TASK-10、TASK-11｜提交：`refactor(storage): make delivery writes plan-driven and conditional`

**设计取舍（符合 KISS 与 `BEGIN IMMEDIATE` 原子性）**
- `delivery_items.revision` 目前存在于表但不在 `DeliveryItemRecord` 返回。本任务在 `DeliveryItemRecord` 中补 `revision: number`，仓储 `itemRecord` 返回 `revision: row.revision`（纯内部接口，非公开 HTTP DTO，`manifest`/`item` 返回多一个内部字段不影响公开契约）。
- 对只写 `delivery_items` 的 `setItem`、`failItem`：用 `expectedRevision` 做显式 CAS 并返回 `boolean`。
- 对同时写 `delivery_attempts` 与 `delivery_items` 的 `verify`、`fail`：**以 `delivery_attempts` 的条件 UPDATE（`expectedStatuses`）作为并发栅栏**（先更新 attempt，命中 1 行后再写 item/artifact）。因为整个调用包在同一个 `BEGIN IMMEDIATE` 事务内，attempt 栅栏命中后同事务写 item 不存在并发穿插；这样不需要调用方额外传可能已过期的 `item.revision`，避免多余 SELECT。

**端口与 Plan 类型修改**：`packages/platform-core/src/delivery/deliveries-repo.ts`
1. `DeliveryItemRecord` 增加 `revision: number`。
2. `DeliveryCompletionPlan`：删除 `updateTurn: boolean`，增加可选字段 `turnPatch?: { status: 'delivered' }`。
3. 新增 `DeliveryVerificationOptions`：
   ```ts
   export interface DeliveryVerificationOptions {
     readonly expectedStatuses: readonly DeliveryAttemptRecord['status'][]
     readonly validation: { readonly utf8: boolean; readonly digest_verified: boolean; readonly size_verified: boolean }
   }
   ```
4. `DeliveriesRepo` 方法签名更新：
   - `completeDelivery(plan: DeliveryCompletionPlan): void`（不变）
   - `setItem(input: { itemId: string; expectedRevision: number; status: DeliveryStatus; reasonCode: string | null }): boolean`
   - `verify(attempt: Pick<NewAttempt, 'id' | 'taskId' | 'itemId' | 'executionId' | 'sourceFileId' | 'sourceEventId' | 'sha256'>, artifact: RegisteredArtifact, options: DeliveryVerificationOptions): boolean`
   - `fail(attempt: Pick<NewAttempt, 'id' | 'itemId'>, failure: ResultFailure, now: number, expectedStatuses?: readonly DeliveryAttemptRecord['status'][]): boolean`
   - `failItem(input: { itemId: string; expectedRevision: number; failure: ResultFailure }): boolean`
- `dependencies.ts` 类型导出块补 `DeliveryVerificationOptions`。

**Domain 修改**
1. `delivery-transition.ts` 的 `planDeliveryCompletion`：把 `updateTurn: isLatestAttempt` 改为 `...(isLatestAttempt ? { turnPatch: { status: 'delivered' as const } } : {})`；其它字段不动。
2. `delivery-transition.ts` 的 `markDeliveryDelivered`：
   - 保持现有 `completionSource` 缺失时抛 `'Missing delivery execution'`。
   - 增加轻量领域前置守卫：若 `input.item.status !== 'verified'` 抛 `new Error('Delivery item not verified')`。当前唯一生产调用点 `commitRetryDelivery` 传入的就是 `status: 'verified'`（`:489`），正常路径不触发。补一个纯/轻单测或在集成测试中覆盖正常路径。
   - **再次强调**：不得在这里加 Execution `Finalizing` 检查（见 [03 文档 §0 第 6 条](../03-Repository-State-Rules-Task-Execution.md#0-源码复核校准说明执行前必读)）。
3. `delivery-policy.ts` 增加 `planDeliveryVerification(expectedStatuses: readonly DeliveryAttemptRecord['status'][]): DeliveryVerificationOptions`：
   - 返回 `{ expectedStatuses, validation: { utf8: true, digest_verified: true, size_verified: true } }`（由 Domain 明确给出验证事实，仓储不再写死）。

**SQLite 实现修改**：`packages/storage/src/sqlite/deliveries-repo.ts`
1. 私有 helper 改为返回布尔的条件更新：
   `updateItem(id: string, expectedRevision: number, status: DeliveryStatus, reasonCode: string | null): boolean`，`WHERE id = ? AND revision = ?`（`set` 仍含 `revision: sql`${deliveryItems.revision} + 1``），返回 `.run().changes === 1`。
2. `completeDelivery`：
   - `if (plan.turnPatch)` 时执行 `db.update(turns).set(plan.turnPatch).where(eq(turns.id, plan.turnId)).run()`，`turnWrite.changes !== 1` 时抛 **`new Error('Stale delivery turn')`**（字符串不改）。
   - task/session CAS 与 `'Stale delivery completion'` 原样保留。
3. `itemRecord` 返回对象补上 `revision: row.revision`。
4. `setItem(input)` → `return updateItem(input.itemId, input.expectedRevision, input.status, input.reasonCode)`。
5. `verify(attempt, artifact, options)`：
   - 先执行 attempt 条件更新：`UPDATE delivery_attempts SET status = 'verified', finishedAt = artifact.now WHERE id = ? AND status IN (options.expectedStatuses)`（若 `options.expectedStatuses.length === 0` 直接 `return false`）。
   - 若 `changes !== 1` → 立即 `return false`（不插 `artifacts`、不改 item、无部分写入）。
   - 成功后读取 `deliveryAttempts.sourceRef`（原 `:235` 查询保留），插入 `artifacts`：`objectRef` 仍用 `stored?.sourceRef ?? attempt.executionId + '/' + artifact.name`，`validationJson: JSON.stringify(options.validation)`，其余字段与原 `:238-243` 完全相同。
   - 最后更新 item 为 `'verified'`（在同一事务内按 `attempt.itemId` 更新，可复用无条件内部 helper 或先读当前 revision 做 CAS；为保证单事务内简洁一致，内部保留一个私有 `setItemValue(id, status, reasonCode)` 供 `verify/fail` 在 attempt 栅栏成功后调用，外部 `setItem`/`failItem` 用带 `expectedRevision` 的版本）。
   - 返回 `true`。
6. `fail(attempt, failure, now, expectedStatuses)`：同样先条件更新 attempt 为 `'failed'`（`errorCode: failure.reason, finishedAt: now`，`WHERE id = ?` + 可选 `inArray(status, expectedStatuses)`），`changes !== 1` 返回 `false`；成功后更新 item 为 `failure.status/failure.reason`，返回 `true`。
7. `failItem(input)` → `return updateItem(input.itemId, input.expectedRevision, input.failure.status, input.failure.reason)`。

**调用点同步修改**：`packages/platform-core/src/application/delivery-operations.ts`
- `planFinalizingTurn`（同一事务内 `manifest` 刚读于 `:155`，`item.revision` 为最新）：
  - `:162` `failItem` 改为 `deliveries.failItem({ itemId: item.id, expectedRevision: item.revision, failure: { status: 'missing', reason: ... } })`；若返回 `false` 抛 `new Error('Stale delivery item')`（同事务刚读必不触发）。
  - `:171` `failItem` 同理传 `item.revision`。
  - `:182` `setItem` 改为 `deliveries.setItem({ itemId: item.id, expectedRevision: item.revision, status: 'transferring', reasonCode: null })`，并检查返回 `true`（此 item 本轮未再更新过 revision，必命中）。
  - `:186` `fail` 调用补第 4 参 `['queued', 'uploading']`（`activeAttempt` 定义即这两种状态，`deliveries-repo.ts:212`；新创建 attempt 初始为 `'uploading'`），检查返回 `true`。
- `commitPlannedDelivery`（`:230-243`）：
  - 若 `failure`：`if (!deliveries.fail(action.attempt, failure, now, ['queued', 'uploading'])) return undefined` 后再 `transitionExecution`（`:222` 的 `active` 来自 `activeAttempt`，预期状态集就是 `['queued', 'uploading']`；返回 `undefined` 符合函数注释「失效计划返回 undefined」的契约）。
  - 成功路径：`if (!deliveries.verify(action.attempt, { ... }, planDeliveryVerification(['queued', 'uploading']))) return undefined` 后再 `transitionExecution(... Succeeded ...)`。
- `startRetryDelivery`（`:444`）：`currentItem` 在 `:432` 同事务刚读，改为 `tx.deliveries.setItem({ itemId: prepared.item.id, expectedRevision: currentItem.revision, status: 'transferring', reasonCode: null })` 并检查返回 `true`。
- `commitRetryDelivery`（`:475-485`）：`:470` 已断言 `current.status === 'uploading'`；调用 `fail` 传第 4 参 `['uploading']`、`verify` 传 `planDeliveryVerification(['uploading'])`；若返回 `false` 抛 `new PlatformError('RETRY_NOT_ALLOWED')`（与同函数 `:470` 对陈旧 attempt 抛的错误码完全一致）。

**测试**
1. 在 `tests/integration/local-storage.test.mjs` 增加 Delivery 条件写 CAS 用例：
   - `setItem` 传正确 `revision` 返回 `true` 且 `revision + 1`，传旧 `revision` 返回 `false` 且状态不变。
   - `failItem` 旧 revision 返回 `false`。
   - `verify` 对 `status = 'failed'` 的 attempt 传 `['uploading']` 返回 `false`，且不新增 `artifacts` 行、item 状态不变；对 `'uploading'` 返回 `true` 并落库正确的 `validationJson`。
2. 跑 `result-delivery.test.mjs`、`workspaces.test.mjs`、`local-storage.test.mjs` 和 `pnpm check`。

**验证命令**
```bash
pnpm build && node --test tests/unit/delivery-policy.test.mjs tests/integration/local-storage.test.mjs tests/integration/result-delivery.test.mjs tests/integration/workspaces.test.mjs
pnpm check
```

---

**导航**：[任务索引](./README.md) · [上一任务 TASK-11](./TASK-11-delivery-source-selection.md) · [下一任务 TASK-13](./TASK-13-finalizing-turn-planning.md) · [总览与全局规则](../03-Repository-State-Rules-Task-Execution.md)

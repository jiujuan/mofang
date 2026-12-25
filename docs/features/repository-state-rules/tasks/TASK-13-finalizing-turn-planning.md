# TASK-13 `planFinalizingTurn` 逐项判定纯函数化

> 所属专项：[Repository 状态机与业务规则修复](../README.md) · 所属阶段：Phase 4 Delivery 交付规则与读写分离 · 状态：**待执行**

> 开始前请阅读共享规则：[§0 源码复核校准说明](../03-Repository-State-Rules-Task-Execution.md#0-源码复核校准说明执行前必读) · [§1 全局执行纪律与技术约束](../03-Repository-State-Rules-Task-Execution.md#1-全局执行纪律与技术约束) · [§2 依赖图与阶段门禁](../03-Repository-State-Rules-Task-Execution.md#2-task-依赖图与并行分组)

---

**元信息**
- 依赖：TASK-12｜提交：`refactor(platform-core): extract finalizing turn planning rules`

**目标与不可破坏的顺序约束**
将 `delivery-operations.ts:150-208` `planFinalizingTurn` 中的业务选择逻辑搬到 `delivery-policy.ts` 纯函数，同时保持：
- 只在「无活动 attempt 且名称合法、确认要新建 attempt」的分支内才调用 `deps.newId()` 和 `deps.clock()`（原 `:174-180`），**不得提前为所有 item 预生成 ID**；
- `addAttempt` → `setItem` → `fail` 的仓储调用顺序与原循环一致；
- 事务外 `publishSource` 与 `deps.files.discard` 清理策略（`:261-268`）原样留在 application。

**在 `delivery-policy.ts` 新增纯函数与类型**
1. `selectFinalizingTarget(manifest: readonly DeliveryItemRecord[]): DeliveryItemRecord | undefined`
   - `manifest.find(item => item.itemKey === 'result') ?? (manifest.length === 1 ? manifest[0] : undefined)`（原 `:157-158`）。
2. `attemptMatchesOrigin(attempt: Pick<DeliveryAttemptRecord, 'sourceEventId' | 'sha256'>, origin: ResultSource): boolean`
   - `attempt.sourceEventId === origin.sourceEventId && attempt.sha256 === origin.sha256`（原 `:185`）。
3. 为避免提前为跳过项调用 `newId`/`clock` 或做多余 SQL 查询，采用两个小而明确的纯函数（不引入带预生成 ID 的大联合类型）：
   ```ts
   // 非目标或无 origin 时返回待写入的 missing failure；否则返回 undefined（原 :161-164 条件与三元原因）。
   export function finalizingMissingFailure(
     item: Pick<DeliveryItemRecord, 'id' | 'required'>,
     targetItemId: string | undefined,
     origin: ResultSource | undefined,
   ): ResultFailure | undefined

   // 原 :170 文件名合法性（调用方在 !activeAttempt 时调用，不在目标筛选阶段提前调用）。
   export function isValidDeliveryName(name: string): boolean

   // 原 :185 来源一致性判断。
   export function attemptMatchesOrigin(
     attempt: Pick<DeliveryAttemptRecord, 'sourceEventId' | 'sha256'>,
     origin: ResultSource,
   ): boolean

   // 原 :201-203 的未启动原因推导；started=true 时返回 undefined 表示不需要失败迁移。
   export function finalizingFailureReason(
     origin: ResultSource | undefined,
     manifest: readonly { required: boolean }[],
     started: boolean,
   ): string | undefined
   ```
   application 循环骨架按上述纯函数组装（保证查询与副作用顺序与原循环逐项一致）：
   - `const target = selectFinalizingTarget(manifest)`；`let started = false`。
   - 遍历 `item of manifest`：
     1. `const missing = finalizingMissingFailure(item, target?.id, origin)`：若存在 → 执行条件 `failItem`（参数构造与原代码相同），`continue`（**不查 attempt**）。
     2. 此处 `origin` 必非空；调 `const active = deliveries.activeAttempt(...)`，若无 active 先跑纯名称校验 `isValidDeliveryName(item.name)`（失败则 `failItem` 并 `continue`），再算 `nextNo`（原 `:174` 查询 `deliveries.attempt(...)` 保留在 application）并构造 `NewAttempt`（`deps.newId()`、`deps.clock()` 位置与原来逐行一致）→ `addAttempt` → `setItem` → 组装本地 `attempt` 对象。
     3. 若 `active` 已存在则直接用 `active`。调纯 `attemptMatchesOrigin(attempt, origin)`：不匹配 → 执行 `fail(..., ['queued', 'uploading'])` 并 `continue`；匹配 → 构造 `chosen` 与 `actions.push({...})`（原 `:189-198` 原样保留），`started = true`。
   - 循环后：`const reason = finalizingFailureReason(origin, manifest, started)`（纯函数，返回 `undefined` 表示无需失败迁移；公式原样为 `started ? undefined : (!origin ? 'result_missing' : manifest.some(item => item.required) ? 'required_delivery_missing' : 'invalid_delivery_source')`）。若 `reason` 存在则执行原 `:205` 的 `transitionExecution`（参数一字不动）。

**测试**
- 在 `tests/unit/delivery-policy.test.mjs` 增加：
  - `selectFinalizingTarget`：有 `result` 优先、无 `result` 且单 item、无 `result` 且多 item 返回 undefined。
  - `finalizingMissingFailure`：无 origin 时目标 required → `result_missing`、非目标 required → `not_produced`、无 target 且 required → `not_produced`（原三元精确结果）等矩阵。
  - `isValidDeliveryName` 与 `attemptMatchesOrigin`、`finalizingFailureReason` 分支全测。
- 集成回归：`result-delivery.test.mjs`、`execution-recovery.test.mjs`（Finalizing 与恢复链路）、`workspaces.test.mjs`。

**验证命令**
```bash
pnpm build && node --test tests/unit/delivery-policy.test.mjs tests/integration/result-delivery.test.mjs tests/integration/execution-recovery.test.mjs
pnpm check
```
通过后提交，完成 **Gate D**。

---

**导航**：[任务索引](./README.md) · [上一任务 TASK-12](./TASK-12-delivery-write-ports.md) · [下一任务 TASK-14](./TASK-14-initial-task-plan.md) · [总览与全局规则](../03-Repository-State-Rules-Task-Execution.md)

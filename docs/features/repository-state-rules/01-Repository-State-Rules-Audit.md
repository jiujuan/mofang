# Repository 状态机与业务规则审计报告

> 2026-12-25 · 基线提交 `645cb0b` · 范围 `packages/storage/src/sqlite/*`、`packages/platform-core/src` 调用方与架构/契约测试 · 只读审计（未修改生产代码）

本文记录「将状态机与业务规则从 Repository 移出」专项的完整审查证据与问题清单。修复设计、端口改造与分步实施计划见 [02 Repository 状态机与业务规则修复方案](./02-Repository-State-Rules-Fix-Plan.md)。

## 1. 审查目标与口径

检查重点：以下 7 类规则是否混入 SQLite Repository，以及 Repository 与调用方之间是否具备原子状态更新（版本检查或条件更新）：

1. Execution 状态迁移是否合法。
2. Task 是否能进入完成状态。
3. Lease 是否允许续租或释放。
4. Runtime Command 是否允许重试。
5. Approval 是否满足通过条件。
6. Delivery 是否满足交付条件。
7. 失败原因是否推导出某种终态。
8. 横向要求：原子状态更新、并发写入有版本检查或条件更新。

修复目标：

- 状态机归 Domain，所有合法迁移由领域模型或领域服务判定。
- Repository 只负责持久化与读取聚合，不推导业务终态。
- 状态机可独立测试，不依赖 SQLite 即可覆盖全部迁移。
- 原子状态更新，并发写入有版本检查或条件更新。
- **不影响现有程序逻辑和功能**（等价重构优先；疑似缺陷另列清单，不在本次重构中暗改行为）。

## 2. 审计方法与既有事实校准

### 2.1 审计范围

- SQLite 仓储实现：`packages/storage/src/sqlite/`（重点：`executions-repo.ts`、`tasks-repo.ts`、`turns-repo.ts`、`leases-repo.ts`、`approvals-repo.ts`、`tool-decisions-repo.ts`、`deliveries-repo.ts`、`context-repo.ts`、`workspace-apply-repo.ts`、`index.ts`、`schema/*`）。
- 事务与端口契约：`packages/platform-core/src/dependencies.ts`、`packages/platform-core/src/*/[*]-repo.ts`（或对应 Repo 接口文件）。
- Domain / Application 调用方：`execution/`（`state-machine.ts`、`transition.ts`、`lease.ts`、`reconciliation.ts`、`evidence-ingestion.ts`、`tool-approval.ts`、`execution-review.ts` 等）、`tasks/`（`task.ts`、`task-policy.ts`、`turn-transition.ts`）、`delivery/`（`delivery-transition.ts`）、`application/`（`approvals.ts`、`delivery-operations.ts`、`submit-task.ts` 等）。
- 约束与测试：`tooling/boundaries/check.mjs`、`tests/unit/state-machine.test.mjs`、`tests/unit/task-domain.test.mjs`、`tests/unit/boundaries.test.mjs`、`tests/integration/approvals.test.mjs`、`tests/integration/execution-recovery.test.mjs`、`tests/integration/dispatch-wakeup.test.mjs`。
- 架构文档：`docs/architecture/02-Platform-Architecture.md`、`04-Project-Structure.md`、`05-Platform-Core-Structure.md`、`06-API-Architecture.md`、`08-Schema-and-Contracts-Architecture.md`。

### 2.2 已确认符合目标的部分（避免误报）

1. **Execution 主状态机已不在 SQLite**：合法迁移表 `transitionOrigins` 与 `canTransitionExecution` 位于 `packages/platform-core/src/execution/state-machine.ts:25-46`；迁移计划 `planExecutionTransition` 位于 `execution/transition.ts:27-97`，已在 Domain 计算 `taskResultForExecution`、`runtimeOutcomeForExecution`、Start Command 阶段与租约释放标志。
2. **`executions-repo.ts:17-55` `change(plan)` 已基本合格**：按 `id + revision + state` 对 `executions` 做 CAS，按 `id + expectedPhase` 对 `startCommand` 做条件更新，按 `revision` 更新 `tasks`，同步 `turns/sessions`，检查 `changes !== 1` 抛 `'Stale task transition'`，写入快照与事件；`plan.releaseLease` 时调用 `leases.release`。它已经是「执行领域计划 + 条件持久化」，不是主状态机本体。
3. **边界检查已禁止 storage 值依赖领域逻辑**：`tooling/boundaries/check.mjs` 限制 `storage` 只能依赖 `contracts/public` 与 `platform-core/dependencies`，且对 `@mofang/platform-core/dependencies` 强制 `import type`（`storage/dependencies-type-only`，0 基线豁免）。因此领域判定只能在 `platform-core` 完成，以计划/前置条件传给 storage 执行，不能让仓储反向调用领域函数。
4. **单进程事务内「读后写」有写锁保护**：`packages/storage/src/sqlite/index.ts:58-119` 使用 `connection.transaction(...).immediate()`（`BEGIN IMMEDIATE`），并做同步回调检查（`isThenable` 拒绝 async）、事务句柄过期检查（`'Transaction context expired'`），事件/唤醒 Hook 在提交后才执行。因此在**同一个 `transaction(tx => ...)` 内**先 SELECT 再 UPDATE 对其它写事务是串行化的，不应把所有「先查后写」误报为 TOCTOU 竞态。
5. **部分唯一索引与 CHECK 约束是持久化不变量**：例如 `one_live_lease`、`one_active_attempt`、`one_upload`、状态 CHECK、复合外键，属于数据库层完整性防线，应当保留，不算业务规则混入仓储。
6. **既有测试钉死的部分行为属于产品/契约基线**：如 `transitionOrigins` 精确表由 `tests/unit/state-machine.test.mjs:85-103` 固定；`approvals.test.mjs` 断言审批通过后 `revision === 2`。
7. **交付结果回写粒度符合架构文档**：`planDeliveryCompletion` 中 `updateTurn: isLatestAttempt` 与 `deliversTask = isLatestAttempt && turnNo === latestTurnNo` 区分，以及手动交付重试只更新 Task/Turn 结果、不改写历史 Execution `state`，与 `02-Platform-Architecture.md` 交付规则一致，**不是 bug**。

### 2.3 问题归类标准

本文将发现分为三类：

- **A 类：业务规则直接写在 SQLite Repository**（本次核心治理对象）。
- **B 类：Domain/Port 不完整或并发条件缺口**（规则虽在 `platform-core` 但不完整、放错层到 application、端口无条件更新或吞掉 CAS 结果）。
- **C 类：疑似语义缺陷或文档分歧**（重构期保持现状，另立决策/缺陷单处理，避免违反「不影响现有程序逻辑和功能」）。

---

## 3. 逐项审查结果

### 3.1 Execution 状态迁移是否合法

**总体结论：主状态迁移合法性已在 Domain（符合目标），残余问题在仓储附带条件、命令联动与证据映射耦合（B/C 类）。**

| 编号 | 位置 | 发现 | 归类 |
|---|---|---|---|
| EX-1 | `platform-core/execution/state-machine.ts:25-46`、`execution/transition.ts:27-97` | 迁移合法性、Task 结果与 Runtime Outcome 推导、命令阶段映射都在 Domain；`transitionExecution` 委托 `tx.executions.change(planExecutionTransition(...))` | 符合目标，保留 |
| EX-2 | `storage/sqlite/executions-repo.ts:38-41` | `change(plan)` 写 `turns.status` 的值本身已来自 `plan.turnStatus`（仓储未决定状态值），但 `WHERE` 硬编码了 `plan.attemptNo = (select max(attempt_no) from executions ...)` 子查询，隐含「只有最新 attempt 才能更新 turn 状态」的业务前提，非最新 attempt 的 Execution 收尾会抛 `'Stale task transition'`。另注意 `turns` 表没有 `attempt_no` 列，`attempt_no` 属于 `executions` 表 | A 类（附带业务假设）/ B 类 |
| EX-3 | `platform-core/execution/transition.ts:23,46-55` + `execution/execution-review.ts` | `transitionOrigins` 允许 `Unknown -> Cancelled`、`NeedsAttention -> Cancelled`；`execution-review` 结论 `not_sent` 只检查 `target.execution.startedAt === null`（`startedAt` 仅进入 `Running` 时写入）。若 Start Command 已发至 `sending` 但尚未进入 `Running`，`planExecutionTransition` 因 `commandPhase[Cancelled] = 'voided'` 把 Start Command 置 `voided`，并在非 `Starting` 分支清空 `generation` 与 `sentAt` | C 类（疑似缺陷，需单独确认） |
| EX-4 | `transition.ts:34` | `state === 'Failed'` 且未显式传 `change.phase` 时默认 `failurePhase = change.phase ?? 'preparation'`。属领域默认策略，应保留并用测试固定 | B 类（测试补齐项） |
| EX-5 | `state-machine.ts:25-41` vs `02-Platform-Architecture.md` §6.1 | `transitionOrigins` 中 `WaitingApproval: []`、`Recovering: []`、`NeedsAttention: []`，`Cancel` 来源为 `['Queued','Preparing','Unknown','NeedsAttention']`；架构图包含 `Running <-> WaitingApproval`、`Recovering -> Running/Unknown` 等边。实现与文档不一致，且精确表被单测钉死 | C 类（产品/架构决策） |
| EX-6 | `platform-core/execution/evidence-ingestion.ts:252-355`（尤其 `:264-294`） | `applyRun` 把证据到 `TaskTransition` 的映射（如 `failed` 证据按 `not_started` 决定 `failurePhase = preparation / execution`、阶段失败时 `errorCode = candidate_persistence_failed`）与 `stage()` 等副作用混写在一个流程里，不能脱离 I/O 独立穷举测试 | B 类（规则位置在 platform-core，但不可独立测试） |

### 3.2 Task 是否能进入完成状态

**总体结论：Task 策略模块（`task-policy.ts`、`turn-transition.ts`）方向正确；完成时的目标状态字面量与初始聚合构造仍部分留在仓储，交付完成计划缺少资格前置条件。**

| 编号 | 位置 | 发现 | 归类 |
|---|---|---|---|
| TK-1 | `platform-core/tasks/task.ts`（`taskResultForExecution`）、`tasks/task-policy.ts`（`retryBlocker`、`continuationBlocker`、`cancelDecision`）、`tasks/turn-transition.ts`（`planTurnAcceptance`、`planRetryAcceptance`） | Task 结果映射、可继续/可重试/可取消判定、续轮与重试接受计划均已在 Domain，并有纯单测 `tests/unit/task-domain.test.mjs` | 符合目标，保留 |
| TK-2 | `storage/sqlite/deliveries-repo.ts:143-159`（尤其 `:149`） | `completeDelivery(plan)` 在仓储内根据布尔值 `plan.updateTurn` 硬编码写入 `{ status: 'delivered' }`；`turns` 更新失败抛 `'Stale delivery turn'`（`:150`），task/session 更新失败抛 `'Stale delivery completion'`（`:155`）。`turns` 的 UPDATE `WHERE` 只有 `eq(turns.id, plan.turnId)`，无状态或版本条件（前置 `tasks.revision` 与 `sessions.lastSequence` CAS 在 `BEGIN IMMEDIATE` 下可防止并发覆盖） | A 类（仓储硬编码目标状态）+ B 类（条件不足） |
| TK-3 | `platform-core/delivery/delivery-transition.ts:18-46` | `planDeliveryCompletion` 只计算 `revision`、`sequence`、`deliversTask`、`updateTurn` 和写入内容；`markDeliveryDelivered` 只检查 `completionSource` 是否存在。两者都不校验「交付是否已满足条件」（Execution 可交付状态、目标交付项/attempt 是否 `verified`），资格判断全依赖 application 调用方预检 | B 类（领域前置校验缺失） |
| TK-4 | `storage/sqlite/tasks-repo.ts:116-149` `add`，直接调用方 `application/submit-task.ts:128` | 调用方已传入全部 ID、snapshots、deliveries、inputs，但仓储仍在 `add` 内拼装初始聚合的固定业务初值并落库：session `lastSequence: 1`、turn `turnNo: 1, status: 'pending'`、初始消息 `${goal}\n${instructions}` 或 `goal`、快照 `sequence: 1/capturedAt: now/schemaVersion 默认 1`、deliveries `minCount: 1, maxCount: 1`、事件 `task.accepted`（`attemptNo: 1, sequence: 1, taskRevision: 1`，payload `{ execution_state: 'Queued' }`）、初始命令 `kind: 'start', dedupeKey: 'initial', payloadJson: '{}'`。另外 `submit-task.ts:108` 为构造 context 也单独计算了一遍同样的消息文本，存在两处公式漂移风险。与 `turn-transition.ts` 的 `planTurnAcceptance` 概念重叠且分处两层 | A 类（初始聚合规则在仓储） |
| TK-5 | `application/delivery-operations.ts` `commitRetryDelivery` 等 | 手动交付重试成功后更新 `tasks.result` 等而不改历史 Execution `state`，与交付规则文档一致 | 刻意设计，禁止改动 |

### 3.3 Lease 是否允许续租或释放

**总体结论：A 类与 B 类问题同时突出——仓储 SQL 编码租约种类与冲突策略，领域 `lease.ts` 的续租/释放接口是空壳透传，且更新缺少 fencing 条件。**

| 编号 | 位置 | 发现 | 归类 |
|---|---|---|---|
| LS-1 | `storage/sqlite/leases-repo.ts:9,145,154,160-161,169-170` | 定义 `APPLY_WORKER_PREFIX = 'workspace-apply:'`，用 `workerId not like 'workspace-apply:%'` 区分运行时 Execution 租约与工作区 apply 占用。业务「租约类别」由仓储解析 `workerId` 字符串前缀决定 | A 类 |
| LS-2 | `platform-core/execution/lease.ts:48-54` | `releaseSlots`（`:48-50`）、`renewSlots`（`:52-54`）是对 `tx.leases.release/renew` 的直接透传，没有领域层的续租资格或释放资格判定（对比 `reclaimOrphanedSlots` `:58-65` 有 `holdsSlots` 领域检查）。另外两个仓储方法现状已返回 `boolean`：`renew` 检查 UPDATE 的 `changes === 1`，`release` 先读后更新未检查影响行数即返回 `true` | B 类（Domain 空壳 + 返回值未覆盖全部写路径） |
| LS-3 | `leases-repo.ts:50-99` `acquire`（`:66-76`） | 仓储内嵌槽位分配与目录槽编号选择策略：`freeSlot` 循环、system/workspace/engine scope、目录独占槽 `DIRECTORY_EXCLUSIVE_SLOT_NO = 1`、共享槽从 2 起分配。前置目录互斥准入已由 `execution/directory-admission.ts` 调用 Domain `lease.ts:44-46` 的 `directorySlotBusy(tx.leases.directorySlots(...), exclusive)` 完成，但 `acquire` 内部仍重复了一套目录槽编号选择规则（与 `directorySlotBusy` 同源） | A 类（分配策略重复）/ 部分属物理分配机制 |
| LS-4 | `leases-repo.ts:42-47` vs `:105-108` | `activeDirectorySlots` 通过 join `leases` 检查 `leases.releasedAt is null` 计算占用；`acquireDirectoryHold` 中的 `held` 检查只看 `slotHolds.releasedAt`。两处「占用中」口径存在不一致隐患 | A/B 类 |
| LS-5 | `leases-repo.ts:157-165` `renew(executionId, now, expiresAt)` | 已返回 `boolean` 并检查 UPDATE 的 `changes === 1`，但仍是「先按 `executionId` 查 live 非 apply 行 `live`，再按 `live.id` 更新」，端口不接收调用方预期的 `epoch`：持有旧租约意图的调用方可能续到该 execution 当前 live 的新租约上（逻辑 fencing 缺口）。由于查询与更新在同一 `BEGIN IMMEDIATE` 事务内，不存在跨连接插入 L2 的 SQL 竞态；且 `renew` 不检查 `expiresAt`（已过期但未释放的租约仍可续期，属当前对账依赖的现状，首期保留） | B 类（fencing 缺口） |
| LS-6 | `leases-repo.ts:166-177` `release(executionId, now)` | 返回 `boolean`，但先读 `live` 后 `UPDATE leases SET releasedAt WHERE id = live.id`，未检查 `run().changes` 即更新 `slotHolds`、触发 `markDispatchWake` 并返回 `true`；端口不接收 `epoch` fencing，通过 `workerId` 前缀隐式拒绝 apply 租约 | B 类 + A 类 |
| LS-7 | `leases-repo.ts:128-137` `releaseDirectoryHold(leaseId, now)` | 返回 `boolean`，但只先检查 lease 存在且 `releasedAt === null`（不校验它确实是目录占用类型，非 runtime 租约）；UPDATE 只 `where(eq(leases.id, leaseId))` 不带 `isNull(releasedAt)`，且未检查影响行数即更新 `slotHolds`、触发 `markDispatchWake` 并返回 `true` | B 类 |
| LS-8 | `leases` 表结构（`schema`） | 有 `epoch` 列、`(executionId, epoch)` 唯一约束与 `one_live_lease` 部分唯一索引（`releasedAt is null`），**没有 `revision` 列**。可用 `epoch + workerId + releasedAt IS NULL` 做条件更新，无需新增数据库列 | 设计依据 |

### 3.4 Runtime Command 是否允许重试

**总体结论：Domain 缺少独立的命令阶段状态机；仓储 `markCommand` 是无类型约束的通用 setter 且静默吞掉 CAS 失败；重试/重发资格散落在 reconciliation 与 transition 两处。**

| 编号 | 位置 | 发现 | 归类 |
|---|---|---|---|
| CM-1 | `schema` `commands` 表 vs `platform-core` | schema CHECK 定义 8 个阶段：`pending, claimed, sending, accepted, uncertain, voided, rejected, settled`。Domain 只有 `transition.ts:23` 的 `commandPhase` 映射（`Queued: pending, Preparing: claimed, Starting: sending, Cancelled: voided`），没有独立的命令阶段迁移判定。`uncertain` 在代码中实际未被写入 | B 类 |
| CM-2 | `storage/sqlite/executions-repo.ts:59-63` `markCommand(id, phase, previous, sent)` | `phase`、`previous` 为不受约束字符串；SQL 做了 `WHERE id AND phase = previous` 条件更新，但**忽略 `run().changes`、返回 `void`**。CAS 未命中时调用方完全无感知 | B 类（CAS 静默失败 + 弱类型端口） |
| CM-3 | `platform-core/execution/reconciliation.ts:156-162` | interrupt 命令为 `pending` 时调用 `markCommand(..., 'sending', 'pending', ...)`，随后**无条件** `planned.push` 加入发送列表。若 `markCommand` CAS 未命中（例如其它路径已改动命令阶段），内存计划仍会继续触发发送 | B 类（由 CM-2 放大） |
| CM-4 | `reconciliation.ts:125-127` 与 `transition.ts:23,46-55` | 「`Preparing` 且 start 命令 `phase === 'claimed'` → 退回 `Queued`，命令重置为 `pending`」规则分散在两处；interrupt 命令重发条件内嵌在 reconciliation 循环 SQL 里。文档 `02-Platform-Architecture.md` §5.3 规定：发送前可 `voided`；`sending/accepted/uncertain` 不得重发输入；仅确认未送达的握手阶段允许有限重试；租约过期/心跳丢失只触发检查，不自动释放槽位或重新执行 | B 类 |
| CM-5 | `platform-core/tasks/task-policy.ts`（`retryBlocker`）、`turns-repo.ts` `acceptRetry`（`:55-80`） | Task 级重试（`tasks.retry`）设计良好：Domain 有 `retryBlocker` 与 `planRetryAcceptance`，仓储对 `tasks.revision` 做 CAS（冲突抛 `'Stale task retry'`），并在同一事务内更新 turn。`acceptRetry` 中 `turns` 更新（`:65-66`）`WHERE id AND taskId` 虽未带状态条件，但因同事务前置 `tasks.revision` CAS + `BEGIN IMMEDIATE`，正常路径安全 | 符合目标（可补防御性条件） |
| CM-6 | `executions-repo.ts:69-89` `retrySources(executionId)`（`:76-79`） | 仓储内硬编码业务快照选择规则：取 `sequence` 最新的 `environment` 快照（含冷却环境快照），而 `spec/context/policy` 只取 `sequence === 1`。调用方为 `application/retry-task.ts` | A 类（快照选择规则在仓储） |

### 3.5 Approval 是否满足通过条件

**总体结论：通过条件不在 SQLite SQL 主路径中，但重复写在 application 两个事务里且第二遍漏条件；仓储硬编码多个终态/原因字面量，且 `decide/claim` 缺少关键 SQL 前置条件。**

| 编号 | 位置 | 发现 | 归类 |
|---|---|---|---|
| AP-1 | `platform-core/application/approvals.ts` `decideApproval`（`:126-166` 与 `:173-207`） | 函数内顺序开启两个同步 `transaction`（中间无 `await`）。**两个事务结构本身是必要的**：第一事务（`:126-166`）在过期/哈希/绑定失效分支故意返回 `{ error }` 对象而非事务内 throw，让 `expire`/`invalidate` 与审计先提交，随后事务外 `settle` 并抛出 `check.error`（`:167-170`）；第二事务（`:173-207`，经 `acceptCommand`）把幂等请求记录与业务 receipt 放在同一事务。真正的问题是审批通过条件在这两段里重复实现且第二段漂移：第一段检查 `authorizeApprovalDecision` 权限、`status === 'Pending'`、`expiresAt <= now`（`:138`）、`argumentsHash`、`expected_revision`、绑定/generation/`isLiveExecutionState`、`binding.risk_level === approval.riskLevel`；第二段复查 `status/revision/argumentsHash`（`:180-181`）与部分绑定/live state（`:182-184`），**但漏掉 `expiresAt` 检查、`risk_level` 匹配、权限复核**，且在 `:187` 重新取 `now = clock()` 写 `decidedAt`。两段之间同步执行无其它 JS 穿插，只有墙钟可推进，因此修复方向是共享纯谓词而非合并事务 | B 类（领域规则放错层、重复实现并漂移；不得合并两事务） |
| AP-2 | `storage/sqlite/approvals-repo.ts:56-65` `decide` | 条件更新包含 `id`、`revision = expectedRevision`、`status = 'Pending'`，递增 `revision + 1`，写 `decidedAt/decidedBy/decisionReason`，经 `.returning().get()` 返回行或 `undefined`。**SQL 不含 `expiresAt` 条件**，完全依赖第一事务前置检查；端口参数为原始字段散参而非显式计划（修复时可传第一事务预检通过的 `now` 作 `expiresAt > notExpiredAfter`，既原子复核又不误伤第二事务墙钟推进） | B 类（端口前置条件缺失） |
| AP-3 | `application/approvals.ts:63-66` `invalidate` 辅助函数 | 仓储 `tx.approvals.invalidate(approvalId, clock(), reasonCode)` 本身已经返回更新后的 `ApprovalRecord | undefined`（`.returning().get()`），但调用方**忽略返回值、不检查是否命中**，就无条件写入 `Invalidated` 审计。当前调用点在同事务刚验证过 `status === 'Pending'` 所以正常路径必命中，但未命中时会出现「数据未改但审计已记」 | B 类 |
| AP-4 | `approvals-repo.ts:66-70` `expire`、`:71-76` `expireOne` | 仓储硬编码 `status: 'Expired'` 终态及筛选条件 `Pending` + `expiresAt <= now`，经 `.returning()` 返回数组/行；两者均不递增 `revision`。`expire` 不写 `decidedAt/decisionReason`（留 null），`expireOne` 却写 `decidedAt: now, decisionReason: 'approval_timed_out'`（注释允许到期前触发），字段口径不一致。注意 `approvals.ts:139` 调用的是批量 `expire(now)` 而非 `expireOne` | A 类（状态迁移与原因字面量在仓储） |
| AP-5 | `approvals-repo.ts:77-81` `cancelForExecution`、`:82-87` `invalidate` | 仓储硬编码终态 `status` 与 `decisionReason`（`cancelForExecution` 写 `'Cancelled'` + `'execution_stopped'` + `decidedAt: now`；`invalidate` 写 `'Invalidated'` + 入参 reason + `decidedAt: now`）以及 `Pending -> 终态` 过滤，均不递增 `revision`，经 `.returning()` 返回行 | A 类 |
| AP-6 | `approvals-repo.ts:88-95` `claim` | 现状已返回 `'claimed' | 'unavailable'`：按入参向 `approvalConsumptions` 插入（`onConflictDoNothing`，靠 `approval_id` 唯一索引防重复消费），不额外查询审批状态。调用点 `approvals.ts:196-198` 在**同一事务** `decide` 成功且 `approve` 之后立即调用（传入 `decided.revision`），并已对 `'unavailable'` 抛 `APPROVAL_INVALIDATED`。在 `BEGIN IMMEDIATE` + 唯一索引 + 调用顺序保证下无实际缺口，**不属于必须改造项**（可保持原样，避免无谓扩大改动面） | 现状可接受（保留 `claim` 不变） |
| AP-7 | `storage/sqlite/schema/governance.ts`、`storage/sqlite/tool-decisions-repo.ts:26-34` `save` | `approvalConsumptions` 的 CHECK（`approvalRevision > 0`、`outcome IN ('Claimed','Invalidated')`）与唯一约束属持久化不变量，保留。`toolDecisions` 的 `revision` 列是 Worker 启动 revision 而非决策行版本；`save` 用 `onConflictDoUpdate` 无条件覆盖 `decision/reasonCode/approvalId/updatedAt`，无前置 decision 条件。注意 `execution/tool-approval.ts` `handleWorkerResult`（`:283-342`）合法存在 `allow -> deny`（Worker 拒绝上报，`:327-330`），因此不能套用「只允许单调正向迁移」的通用状态表 | B 类（端口无 CAS；提炼规则须忠实于现有场景） |

### 3.6 Delivery 是否满足交付条件

**总体结论：本项在 SQLite Repository 中的业务规则混入最直接、最集中——仓储直接推导展示终态、原因、可执行操作，写死验证证据，并用 SQL JSON 路径编码交付来源资格。**

| 编号 | 位置 | 发现 | 归类 |
|---|---|---|---|
| DL-1 | `storage/sqlite/deliveries-repo.ts:68-111` `summaryRows`（供 `items`、`itemsForExecution` 调用） | 仓储直接推导业务状态、原因与操作：<br>- `:97-101`：当 `item.status === 'pending' && execution.failurePhase === 'delivery'` 时，按 `execution.errorCode === 'candidate_persistence_failed'` 推导展示状态为 `'invalid'`，否则推导为 `'transfer_failed'`，并令 `reason = execution.errorCode`。<br>- `:102-103`：推导 `retryable = status === 'transfer_failed' && execution.state === 'Failed' && execution.failurePhase === 'delivery' && execution.errorCode === 'publish_failed'`。<br>- `:107-108`：有可用文件则 `allowed_actions = ['preview','save_as']`，否则 `retryable ? ['retry_delivery'] : []` | **A 类（核心违规）** |
| DL-2 | `deliveries-repo.ts:102-103` vs `application/delivery-operations.ts:379-412`（`prepareRetryDelivery`）与 `:418-446`（`startRetryDelivery`） | 仓储展示的 `retryable` / `allowed_actions` 与实际重试资格口径**不完全相同**：<br>- `summaryRows` 用推导后的 `status === 'transfer_failed'`，并要求 `execution.state === 'Failed'`、`failurePhase === 'delivery'`、`errorCode === 'publish_failed'`，且**有可用文件时不展示 retry 操作**。<br>- `prepareRetryDelivery` 用原始 `item.status === 'transfer_failed'`、`item.reasonCode === failed.errorCode`、attempt `failed.status === 'failed'`、`failed.errorCode === 'publish_failed'`、是否最新 attempt（`latest.id === failed.id`）、活动 attempt 检查，**不直接检查 `summaryRows` 的可用文件抑制条件**。<br>两者重叠但不恒等，不能未经等价性验证就合并公式 | A 类 + C 类（口径差异需测试锁定） |
| DL-3 | `deliveries-repo.ts:185-200` `source(row)` | 仓储在 SQL 中编码结果交付来源资格：`json_extract(payloadJson, '$.source_event_id')` 非空、`$.evidence = 'settled_with_final_answer'`、`$.outcome = 'normal'`、`eventType = 'runtime.finished'`、按 `sequence` 取最新；并在 JS 中用正则 `/^[a-f0-9]{64}$/` 校验 sha256。这些是「什么证据算可交付结果来源」的领域规则 | A 类 |
| DL-4 | `deliveries-repo.ts:233-248` `verify` | 仓储写入 `artifacts` 时硬编码 `objectRef` 兜底和验证结论字面量 `validationJson: JSON.stringify({ utf8: true, digest_verified: true, size_verified: true })`——仓储替领域断言了「UTF-8、摘要、大小均已验证通过」的事实。随后把 attempt 更新为 `status: 'verified'` 时 `WHERE` 只有 `id`（**不检查当前是否仍为 `uploading/queued` 等活动状态**，端口层面存在把 `failed/verified` 改写为 `verified` 的风险），item 同样按 `id` 更新为 `'verified'`。当前 `commitPlannedDelivery`（`delivery-operations.ts:214-245`）与 `commitRetryDelivery`（`:452-497`）在事务内预检了 `attempt.status`（如 `'uploading'`）和 Execution `Finalizing`，所以正常路径未暴露 | A 类（仓储写死验证证明）+ B 类（无条件端口） |
| DL-5 | `deliveries-repo.ts:48-51` `updateItem`、`:53-59` `itemRecord`、`:249-253` `fail`、`:254-256` `failItem` | `delivery_items` 表有 `revision` 列（默认 1），但 `itemRecord` 返回给上层的 `DeliveryItemRecord` **不含 `revision`**；`updateItem` 做 `revision + 1` 却在 `WHERE` 里只有 `eq(deliveryItems.id, id)`（无 `expectedRevision`、无期望状态）；`fail/failItem` 同样仅按 `id` 无条件更新。当前 `delivery-operations.ts` 在事务内先读后写降低了实际并发风险，但端口契约本身不安全 | B 类（版本字段未用于 CAS） |
| DL-6 | `application/delivery-operations.ts`（`planFinalizingTurn` `:150-208`、`commitPlannedDelivery` `:214-245`、`renderDeliveryTurns` `:275-303`、`:287-289`、`:44-45`、`:63-71`） | 大量纯业务规则放在 application 服务中而非 `delivery/` 领域模块：目标项选择（`itemKey === 'result'` 或单 item）、非目标项 `failItem` 原因（`missing` / `result_missing` / `not_produced`）、`validDeliveryName` 正则、`addAttempt` + `setItem('transferring')`、`otherRequiredMissing` 判断；提交时 Execution `Finalizing` 检查、失败转 `Failed`（phase `'delivery'`）/成功转 `Succeeded`；历史 attempt `task_result` 在任一 item verified 时从 `delivery_failed` 展示覆盖为 `delivered`（`:287-289`）。MIME 映射 `mediaTypeFor`（`:63-71`）也是纯领域/展示映射 | B 类（规则位置在 application，未独立成领域策略） |
| DL-7 | `deliveries-repo.ts:35-43` `mediaTypeOf`、`DeliveriesRepo.items(row)` | `mediaTypeOf` 全仓无引用，与 `delivery-operations.ts` 的 `mediaTypeFor` 重复；`DeliveriesRepo.items(row)` 也无生产/测试调用（仅 `itemsForExecution` 被 `renderDeliveryTurns` 使用），可清理。另核实：`turns-repo.ts:13-30` `addTurn` 虽无生产代码调用，但被 `tests/integration/local-storage.test.mjs` 直接使用，**不属于可删除死代码，需保留** | 部分可清理（保留 `addTurn`） |
| DL-8 | `schema/delivery.ts` | `delivery_items` 状态 CHECK（`'pending','checking','missing','invalid','transferring','transfer_failed','verified'`）、`delivery_attempts` 状态 CHECK（`'queued','uploading','failed','verified'`）、`one_upload` 部分唯一索引（同 execution/sourceFile 仅一个活动尝试）、`retryOf` 自引用外键 | 持久化不变量，保留 |

### 3.7 失败原因是否推导出某种终态

**总体结论：Execution → Task 结果/Runtime Outcome 的推导已在 Domain；最明确的「仓储从失败原因推导终态」发生在 `deliveries-repo.ts:97-103`。**

- **Repository 内违规**：`deliveries-repo.ts:97-103` 直接根据 `execution.errorCode === 'candidate_persistence_failed'` 把 pending delivery item 的展示状态推导为 `'invalid'`，其它 delivery 阶段失败错误码推导为 `'transfer_failed'`，同时用 `errorCode` 覆盖展示 `reason_code`。此外 `approvals-repo.ts` 的 `cancelForExecution/invalidate` 等由仓储直接写入业务原因字面量（`'execution_stopped'`、`'approval_timed_out'`）。
- **Domain 内合理映射（位置正确，需独立穷举测试保护）**：
  - `tasks/task.ts` 的 `taskResultForExecution`、`runtimeOutcomeForExecution`；
  - `tasks/task-policy.ts` 的失败/重试策略；
  - `platform-core` 各领域中基于错误码的领域分类（如 `candidate_persistence_failed`、`publish_failed` 的语义判定）。
- **位置在 Domain 但耦合副作用**：`evidence-ingestion.ts:264-294` 的证据失败 → `failurePhase`（`preparation`/`execution`）→ `TaskTransition` 的映射，需抽成纯函数 `planEvidenceTransition`（见修复方案）。

---

## 4. 横向问题：原子状态更新、版本检查与并发条件

1. **已有良好 CAS 基础**：`executions.change`（`id + revision + state`）、`turns-repo.acceptTurn/acceptRetry`（`tasks.revision`、`sessions.lastSequence`）、`deliveries.completeDelivery`（`tasks.revision`、`sessions.lastSequence`）、`approvals.decide`（`id + revision + status`）都在 `BEGIN IMMEDIATE` 事务内执行并检查 `changes !== 1`。
2. **静默 CAS 失败（最高优先级并发端口缺陷）**：`executions-repo.markCommand` 的 `WHERE` 虽含 `phase = previous`，但不读 `changes`、返回 `void`（CM-2/CM-3）。
3. **无前置条件的裸 `id` 更新**：
   - Delivery：`updateItem`、`fail`、`failItem`、`verify`（`WHERE id`）；`delivery_items.revision` 存在于表却未用于并发控制。
   - Lease：`renew`、`release`、`releaseDirectoryHold` 的 UPDATE `WHERE` 不带 `released_at IS NULL`、`epoch`、`workerId`（LS-5～LS-7）。
   - Approval：`claim` 不带审批状态/revision 条件（AP-6）；`invalidate` 调用方不检查未命中（AP-3）。
   - Tool Decision：`toolDecisions.save` 无条件 upsert（AP-7）。
4. **SQL 条件与领域条件重复或缺口**：`approvals.decide` 无 `expiresAt` 条件；`executions.change` 的 `turns` 条件硬编码 `max(attempt_no)`（EX-2）。
5. **次要同类模块（建议第二批独立处理，避免本次爆炸半径过大）**：
   - `storage/sqlite/context-repo.ts:77-101` `bindNativeSession`：仓储内包含幂等判定（同 native session 直接返回）、时间过期校验（抛 `'Stale native session binding'`）、跨 execution 冲突判定（抛 `'Native session already bound'`）、结束旧绑定并插入新绑定的领域流程。
   - `storage/sqlite/workspace-apply-repo.ts`、`turn-workspace-repo.ts`、`task-workspace-repo.ts`：`updateOperation`/`updateStep` 以及 workspace `update` 等方法只按 `id` + patch 更新，无 `expectedRevision` 或期望状态条件（部分表本身无 `revision` 列），状态迁移目标由调用方自由传入。

---

## 5. 汇总清单：重构必须保持不变的语义（C 类与契约基线）

为严格满足「不能影响现有程序逻辑和功能」，以下事项在等价重构阶段**不得顺手修改**，只通过特征测试（characterization test）锁定：

1. **`transitionOrigins` 精确表**：包括 `WaitingApproval`、`Recovering`、`NeedsAttention` 空来源及 `Cancel` 来源集合（由 `tests/unit/state-machine.test.mjs:85-103` 固定）。
2. **Approval 的 `revision` 与字段写入现状**：
   - 只有 `decide` 使 `revision + 1`（Pending `1` → Approved/Rejected `2`）；`expire`、`expireOne`、`cancelForExecution`、`invalidate` **均不递增 `revision`**。
   - `expire` 不写 `decidedAt/decisionReason`（保持 null），`expireOne` 写 `decidedAt: now` 和 `decisionReason: 'approval_timed_out'`；`cancelForExecution`/`invalidate` 保留各自现有 reason 字面量。
3. **交付回写与重试规则**：
   - `planDeliveryCompletion` 的 `updateTurn: isLatestAttempt` 与 `deliversTask = isLatestAttempt && turnNo === latestTurnNo`。
   - 交付重试后只更新最新 turn/task 的结果，不改写历史 Execution 的 `state`。
   - `renderDeliveryTurns` 对历史 attempt `task_result` 的展示覆盖规则。
   - `retrySources` 对 environment（最新 sequence）与 spec/context/policy（sequence = 1）的选择结果。
4. **Delivery 展示与重试资格两套口径暂不强行统一**：`projectDeliverySummary` 先原样搬运 `summaryRows` 公式；`prepareRetryDelivery` 原样保留其既有校验条件。两者差异另列产品决策项。
5. **已知 3 个疑似缺陷只记录、不在等价重构中暗改**：
   - `Unknown/NeedsAttention -> Cancelled` 且 `startedAt === null` 时，对已 `sending` 的 Start Command 置 `voided` 并清空 `generation/sentAt`（现有测试 `execution-recovery.test.mjs:264-267` `unknownTask('未开始即失联', { beforeRunning: true })` → `review('not_sent')` 只断言 `execution_state === 'Cancelled'`、`task_result === 'cancelled'`，未断言命令字段）。
   - Approval 过期边界：第一个事务检查后若时间推进（第二事务重新取 `clock()`），原代码第二事务不再检查 `expiresAt`。收敛为单一事务 + 统一 `now` 后，过期判定更严格一致；在正常未过期路径行为不变，但需用 `expiresAt == now` 边界测试确认输出与错误码符合原第一事务规则（`expiresAt <= now` 拒绝）。
   - `summaryRows` 的 `retryable` 与 `prepareRetryDelivery` 的资格差异（有可用文件时展示操作不含 retry，但直接调用重试接口可能仍通过部分校验）。

## 6. 审计结论

- 当前仓储并非「所有状态机都在 SQL 里」：Execution 主迁移表与计划层已在 `platform-core`，事务基础设施（`BEGIN IMMEDIATE`、句柄失效保护、提交后 Hook）健全。
- 真正需要动刀的是：
  1. **A 类**：Delivery 状态/原因/操作推导与来源资格 SQL、Lease 前缀类型与槽位冲突策略、Approval 终态与原因字面量、Task 初始聚合拼装、Turn 目标状态字面量、Execution turn `max(attempt_no)` 假设、Retry 快照选择规则。
  2. **B 类**：Approval 通过条件在 application 双事务重复漂移、Delivery 规则集中在 application 而非领域策略、Delivery/Lease/Command/ToolDecision 写端口的 CAS 与 fencing 缺口、`markCommand` 静默失败、`planDeliveryCompletion` 缺资格校验、证据迁移映射耦合副作用。
  3. **C 类**：`transitionOrigins` 文档分歧、已发送命令在 `not_sent` 复核时被 `voided`、两套 Delivery 重试口径差异——全部隔离到后续单独决策，不阻塞等价重构。

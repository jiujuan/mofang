# Repository 状态机与业务规则修复方案

> 2026-12-25 · 配套审计：[01-Repository-State-Rules-Audit.md](./01-Repository-State-Rules-Audit.md) · Task 执行总览：[03-Repository-State-Rules-Task-Execution.md](./03-Repository-State-Rules-Task-Execution.md) · Task 文件索引：[tasks/](./tasks/README.md) · 目标：状态机与业务判定全部归 Domain、Repository 只做条件持久化、纯单测覆盖全部迁移、并发写带版本/条件检查、**现有公开行为与功能零变化**

本方案是 [Platform Core 依赖环修复](../platform-core-dependency-cycles/README.md)（含 [依赖环审计](../platform-core-dependency-cycles/01-Dependency-Cycle-Audit.md) 与 [拆环修复方案](../platform-core-dependency-cycles/02-Cycle-Fix-Plan.md)）之后的新增独立改造方案，**代码已落地（TASK-00～TASK-17 已实施，实施提交 `5c074ea`～`0590969`），待 TASK-18 最终回归**。它严格遵守前序专项已落地的防环约束（`platform-core/no-file-cycle` 0 豁免、`platform-core/tasks-no-execution-import`、`storage/dependencies-type-only`）。

> **执行入口与源码校准说明**：本文描述架构目标、端口设计与边界原则；具体落地时**以 [03 总览与共享规则](./03-Repository-State-Rules-Task-Execution.md) 及 [tasks/ 下的 `TASK-00`～`TASK-18` 任务文件](./tasks/README.md) 为准**（每个 Task 正文为独立文件）。03 在编写前逐一打开了仓储接口与调用源码核对，修正了本文早期草拟中的接口细节（例如：`ApprovalRepo` 时间戳为 `number` 且 `claim` 已返回 `'claimed'|'unavailable'`、`LeasesRepo` 写方法已返回 `boolean`、`decideApproval` 两事务与 `acceptCommand` 因「先提交失效写入再拒绝 / 同事务写幂等回执」而必须保留、`turn` 错误消息为 `'Stale delivery turn'`、`addTurn` 被集成测试使用而保留等）。下文 §3～§5 已同步这些校准结论。

## 1. 总体原则与不变量

### 1.1 核心执行模型

沿用项目已验证的 AR-T08 模式（`execution/transition.ts` 的 `planExecutionTransition` → `executions.change(plan)`），推广到全部 7 类规则：

```text
Application（编排层：事务边界、外部 I/O 编排、公开 DTO 组装）
  │ 1. 在 transaction(tx => ...) 内读取原始事实（raw records）
  ▼
Domain（纯函数：state-machine / *-policy / *-transition / *-factory）
  │ 2. 判定合法性；非法则返回领域拒绝原因或抛既有 PlatformError
  │ 3. 合法则产出显式「写入计划 Plan + 前置条件 Precondition」
  ▼
Repository（SQLite 持久化：只做 CRUD 与条件更新）
  │ 4. 把前置条件写进同一条 SQL 的 WHERE，把目标补丁写进 SET
  │ 5. 检查 changes：已约定抛错的抛原错误；其余返回 boolean / row | undefined
  ▼
提交后：执行 post-commit hooks、peer.send、stage、publish 等外部副作用
```

四条不可违背的规则：

1. **Domain 不导入 `application/`、不依赖 SQLite、不执行 I/O**；纯判定函数不读时钟（`now` 由参数传入），不生成随机 UUID（id 由调用方/工厂参数传入）。
2. **Application 只做流程编排**：开启事务、读取仓储原始记录、调用 Domain 纯函数、调用仓储执行计划、按原有映射把结果转成公开 DTO/错误码。不在 application 里散落可复用的状态迁移表与资格表。
3. **Repository 不写业务推导与目标字面量**：不出现 `candidate_persistence_failed → invalid`、`publish_failed → retryable` 之类的分支；不根据布尔开关替领域决定写 `'delivered'`；SQL `WHERE` 中的 `'Pending'` 等状态若属于领域前置条件，由 plan 的 `expected` 字段传入（首期为减少改动面，条件方向固定的查询过滤如 `status = 'Pending'` 可保留，但目标 patch 与业务原因字符串必须由 plan 提供）。
4. **持久化不变量保留**：CHECK 约束、外键、部分唯一索引（`one_live_lease`、`one_active_attempt`、`one_upload`、`approvalConsumptions.approvalId` 唯一）全部保留，不新增数据库列、不写新迁移（`leases` 用现有 `epoch + workerId + releasedAt IS NULL` 做 fencing）。

### 1.2 与依赖环治理规则的兼容（重要）

本目录前两轮治理已建立以下硬约束，实施本方案时**必须逐条满足**，否则会触发 `platform-core/no-file-cycle` 或 `platform-core/tasks-no-execution-import`：

1. **Plan / Patch / Repo 记录类型归属对应 `*-repo.ts`**（沿用 02 方案规则）：
   - 放在领域目录的 Repo 接口文件中，例如 `tasks/task-repo.ts`、`tasks/turn-repo.ts`、`execution/execution-repo.ts`、`execution/lease-repo.ts`、`delivery/deliveries-repo.ts`、`governance/approval-repo.ts`。
   - `dependencies.ts` 继续只做 `import type` 汇总暴露 `LocalTransaction`，storage 继续 `import type { ... } from '@mofang/platform-core/dependencies'`。
2. **单向依赖方向**：`policy / transition / factory` 文件可以 `import type` 对应 `*-repo.ts` 的 Plan 类型；**`*-repo.ts` 绝不反向 import policy/transition/factory 文件**。`policy` 若需导出给旧调用路径，可在原文件做单向 `export type { ... } from '<repo 文件>'`，但 re-export 边也必须纳入无环检查。
3. **领域纯函数优先返回自有轻量类型或 Repo Plan 类型**：如果 `delivery-policy.ts` 同时需要 `deliveries-repo.ts` 的记录类型，`deliveries-repo.ts` 内只能放纯类型定义（或仅依赖纯类型叶子如 `events/event-repo.ts`），确保 `delivery-policy.ts → deliveries-repo.ts` 不成环。实施前用与 02 相同的内存依赖图模拟确认 SCC = 0。
4. **`tasks` 禁止导入 `execution`**：
   - `tasks/turn-transition.ts`、`tasks/task-policy.ts` 如需 Execution 状态字符串，从 `@mofang/contracts/public` 导入类型与常量，不 import `execution/*`。
5. **跨领域只依赖公开接口**：`application/` 可以组合 `execution`、`delivery`、`governance`、`tasks` 的领域函数；领域之间如确需共享基础值（如 `ExecutionState`），优先从 `@mofang/contracts/public` 取类型，不在 `tasks ↔ delivery ↔ execution` 之间新增横向 value import。
6. **防止文件级类型环（执行时新发现）**：`task-repo.ts` 当前零相对 import，而 `event-repo.ts` 导入 `task-repo.ts` 的 `TaskRecord`。因此 `task-repo.ts` 定义 `InitialTaskPlan` 时 `event` 字段使用内联结构类型，**不 import `NewEventRecord`**；`command-phase.ts` 不 import 任何本地模块。

## 2. 目标模块布局

以下路径均相对 `packages/platform-core/src/`。新增领域目录归属遵循现有领域划分（审批在 `governance/`，不在不存在的 `approvals/` 目录新建）。导出名称以 [03 Task 执行文档](./03-Repository-State-Rules-Task-Execution.md) 为准：

| 模块（新增或增强） | 类型 | 核心导出（纯函数 / 类型） | 替代或收编的现有逻辑 |
|---|---|---|---|
| `execution/state-machine.ts`（保留） | 增强测试 | `transitionOrigins`、`canTransitionExecution`、`executionTransitionEvent`、`holdsSlots` | 原样保留，不改表内容 |
| `execution/command-phase.ts`（新增） | Domain 阶段分类 | `commandPhases`、`CommandPhase`、`isCommandPhase`、`parseCommandPhase`、`executionStartCommandPhase` | `transition.ts:23` 映射与命令 phase 强类型 |
| `execution/transition.ts`（增强） | Domain 计划器 | `planExecutionTransition` 增加 `turnOnlyLatestAttempt` 字段；`commandPhase` 改从 `command-phase.ts` 单向引用 | 原逻辑保留；消除仓储硬编码 `max(attempt_no)` 业务前提 |
| `execution/evidence-transition.ts`（新增） | Domain 纯映射 | `planPreStageRunEvidence`、`planStagedCandidateOutcome`（`VerifiedRunEvidence`、`RunNotice` 类型） | `evidence-ingestion.ts:255-294` 的证据 → TaskTransition/notice/recordedEvidence 映射 |
| `execution/lease-policy.ts`（新增） | Domain 策略 | `canRenewLease`、`canReleaseLease` | `lease.ts` 续/释放入口空壳透传；`leases-repo.ts` 生命周期过滤 |
| `execution/lease.ts`（增强） | Domain 服务入口 | `acquireSlots`、`renewSlots`、`releaseSlots`、`reclaimOrphanedSlots` | `renewSlots`/`releaseSlots` 先经 `lease-policy.ts` 判定并传 `lease.epoch` 做 fencing |
| `governance/approval-policy.ts`（新增） | Domain 策略 | `authorizeApprovalPrecheckActor`、`evaluateApprovalPrecheck`、`approvalBindingMatches`、`approvalRiskMatches`、`approvalCommitGuardPasses`、`planApprovalDecision`、`planBulkApprovalExpiry`、`planSingleApprovalExpiry`、`planApprovalCancellation`、`planApprovalInvalidation` | `application/approvals.ts` 重复审批检查；`approvals-repo.ts` 各终态/原因字面量 |
| `delivery/delivery-policy.ts`（新增） | Domain 策略 + 投影 | `projectDeliverySummary`、`selectDeliverySource`、`planDeliveryVerification`、`mediaTypeFor`、`validDeliveryNamePattern`、`isRetryableFailedDelivery`、`canStartManualRetry`、`otherRequiredMissing`、`attemptViewTaskResult`、`selectFinalizingTarget`、`finalizingMissingFailure`、`isValidDeliveryName`、`attemptMatchesOrigin`、`finalizingFailureReason` | `deliveries-repo.ts` `summaryRows`/`source`/`verify` 推导；`application/delivery-operations.ts` 中纯规则 |
| `delivery/delivery-transition.ts`（增强） | Domain 计划器 | `planDeliveryCompletion` 输出 `turnPatch`；`markDeliveryDelivered` 增加交付项 `verified` 守卫（不加 Finalizing 限制） | 仓储硬编码 `'delivered'` 与资格校验缺失 |
| `tasks/task-repo.ts` + `tasks/turn-transition.ts`（增强） | Domain 工厂与 Plan 类型 | `InitialTaskPlan`（定义在 `task-repo.ts`，event 内联）；`planInitialTaskPlan`、`initialUserMessageContent`（定义在 `turn-transition.ts`） | `tasks-repo.ts:116-149` 初始值拼装 |
| `tasks/task-policy.ts`（增强） | Domain 策略 | `selectRetrySnapshots<T>(snapshots)` | `executions-repo.ts:76-79` 快照选择规则 |
| `execution/tool-decision-outcome.ts`（增强） | Domain 纯映射 | `updateToolDecisionOutcome`、`buildToolDecisionRecord`、`denyExistingToolDecision` | `tool-approval.ts` 6 处 `save` 前的合并字段规则（`save` upsert 保留） |
| 各 `*-repo.ts` | 端口与 Plan 类型 | 新增/调整 Plan、Patch、Precondition 类型与仓储方法签名（见 §4） | 新类型需同步加入 `dependencies.ts` 的 `export type` 列表 |

## 3. 七类规则的具体修复映射

### 3.1 Execution 状态迁移合法性

1. **保留** `state-machine.ts` 的 `transitionOrigins` 与 `canTransitionExecution` 原表原实现，不改任何允许/禁止边。
2. **消除仓储里的 `max(attempt_no)` 隐含业务条件**：
   - 在 `ExecutionTransitionPlan`（`execution/execution-repo.ts`）中为 `turn` 更新项增加显式字段（例如 `expectedAttemptNo?: number` 或 `turnTarget: { attemptNo: number }`）。
   - 首期 `planExecutionTransition` 按原仓储行为计算并填入该条件（传入当前最新 attemptNo 或 `onlyLatestAttempt: true`），仓储 `executions-repo.ts:change` 只按 plan 给出的字段拼 `WHERE`，不再自己写子查询 `max(attempt_no)`。
   - 正常路径下生成的 SQL 语义与现状完全一致（仍只允许最新 attempt 更新成功，仍抛 `'Stale task transition'`）。非最新 attempt 是否允许收尾属于后续产品议题，不在本次修改。
3. **保留默认 `failurePhase`**：`transition.ts:34` 的 `change.phase ?? 'preparation'` 原样保留，补充纯单测锁定「未显式传 phase 的 Failed 默认记为 preparation」。
4. **证据 → 状态迁移纯函数化**：从 `evidence-ingestion.ts` 抽出 `planPreStageRunEvidence` 与 `planStagedCandidateOutcome`（放在 `execution/evidence-transition.ts`，具体签名见 03 TASK-04）。保留原 `applyRun` 顺序与细节：`finalMessage` 在 `normal` 且非空时即使 `stage` 失败也会写入；`notice` 仅在 `failed` 与 `interrupted` 设置；`normal` 的 `recordedEvidence` 仅在 `stage` 成功后才加 `source_event_id`；`interrupted` 命令不匹配时直接 `return` 不写 receipt。
5. **不暗改 `Unknown -> Cancelled` 的 Start Command 行为**：`Unknown/NeedsAttention -> Cancelled` 下 `planExecutionTransition` 首期仍产出与现状一致的 `startCommand` patch，同时补特征测试记录该输出（见 §7 的独立后续议题）。

### 3.2 Task 完成条件与初始聚合

1. **`turnPatch` 替代仓储硬编码 `'delivered'`**：
   - 修改 `DeliveryCompletionPlan`（`delivery/deliveries-repo.ts`）：把 `updateTurn: boolean` 改为 `turnPatch?: { status: 'delivered' }`。
   - `planDeliveryCompletion` 在原 `updateTurn` 为 `true` 的位置生成 `turnPatch: { status: 'delivered' }`。
   - `deliveries-repo.ts` `completeDelivery` 若存在 `turnPatch` 则执行 `set(plan.turnPatch).where(eq(turns.id, plan.turnId))` 并检查 `changes === 1`（不满足时抛原有 `'Stale delivery turn'`；task/session CAS 失败仍抛 `'Stale delivery completion'`），仓储源码中不再出现 `'delivered'` 状态赋值。
2. **补齐交付完成领域前置校验（不改变合法调用结果）**：
   - `markDeliveryDelivered` 的唯一生产调用点是**手动交付重试成功后**的 `commitRetryDelivery`（此时历史 Execution 仍为 `Failed`），自动交付成功走 `transitionExecution('Succeeded')`。因此领域守卫只校验交付项 `input.item.status === 'verified'` 等事实，**严禁要求 Execution 为 `Finalizing`**。
   - `delivery/delivery-policy.ts` 提供 `otherRequiredMissing`、重试资格与 attempt 期望状态等纯规则；`verify`/`fail` 的并发栅栏用调用方传给的期望 attempt 状态（如 `['queued', 'uploading']` 或 `['uploading']`）写入 SQL `WHERE`。
3. **初始 Task 聚合计划移入 Domain（Plan 类型放 `task-repo.ts`，纯工厂放 `turn-transition.ts`）**：
   - 在 `tasks/task-repo.ts` 定义 `InitialTaskPlan`（`event` 用内联结构类型，**不 import `event-repo.ts`**，避免与 `event-repo → task-repo` 形成文件环）；`TasksRepo.add` 改收 `InitialTaskPlan`（保留 `AcceptedTask` 类型供 `turn-repo.ts` 引用）。
   - 在既有 `tasks/turn-transition.ts` 新增纯函数 `initialUserMessageContent` 与 `planInitialTaskPlan(input: AcceptedTask)`（内部不调 `newId`/`clock`）。
   - `submit-task.ts` 保持 `commandId`（1 次 `newId`）→ `snapshotsFor`（4 次 `newId`）→ delivery ids 的原始 `newId()` 顺序先算出局部变量，再调 `tx.tasks.add(planInitialTaskPlan(...))`；`tasks-repo.ts:add` 只按 plan 字段 INSERT。`submit-task.ts` 外层事务、幂等键与 receipt 完全不变。
4. **保留手动交付重试只更新结果、不改写历史 Execution state 的行为**。

### 3.3 Lease 续租与释放

1. **领域准入/生命周期判定与存储类型映射分层**：
   - 新增纯模块 `execution/lease-policy.ts`，导出 `canRenewLease`/`canReleaseLease`（检查 `lease` 存在且 `releasedAt === null`；**首期保留「已过期但未释放租约仍可续期」的现状**，不加 `expiresAt` 拦截）。
   - 仓储 `current`/`live` 与续释放 SQL 中排除 `workspace-apply:` 前缀的条件属于**存储物理行的类型编码映射**（配套 `acquireDirectoryHold` 与 `releaseDirectoryHold` 专用通道），Domain 通过 `canRenewLease/canReleaseLease` 显式表达生命周期规则，不把字符串前缀规则散到业务分支。
   - `acquire` 的物理槽位分配与冲突回滚（`leases-repo.ts:31-40,85-93`）属于持久化分配算法，不在首期重写；前置目录互斥准入已由 `directory-admission.ts` 调用 Domain `directorySlotBusy` 完成。`activeDirectorySlots` 与 `acquireDirectoryHold` 占用口径差异列入后续议题，不在等价重构暗改。
2. **Domain 服务入口先做策略判定（`execution/lease.ts`）**：
   - `renewSlots`/`releaseSlots` 参数类型收窄为 `{ leases: LeasesRepo }`；先通过 `tx.leases.current(executionId)` 读取当前运行时租约，跑 `canRenewLease`/`canReleaseLease`，再把 `lease.epoch` 传给仓储做 fencing。
   - `reclaimOrphanedSlots` 直接遍历 `tx.leases.live()` 已有 `lease.epoch`，释放时传入该 `epoch`。
3. **fencing 与单语句条件更新（不新增表列）**：
   - 端口在现有签名后加可选第 4/3 参 `expectedEpoch?: number`（`renew`/`release` 已返回 `boolean`，保持兼容测试中的直接调用）。
   - SQLite 用单条 `UPDATE ... WHERE execution_id = ? AND released_at IS NULL AND epoch = ?（传入时）...`（`renew` 直接返回 `changes === 1`；`release` 用 `.returning({ id: leases.id }).get()`，未命中直接 `return false` 且不更新 `slotHolds`、不触发 `markDispatchWake`）。
   - `releaseDirectoryHold` 同样改为带 `isNull(leases.releasedAt)` 的单条条件 UPDATE（`.returning({ id })`），未命中 `false`、不触发 `markDispatchWake`；命中后再释放 `slotHolds` 并触发 `markDispatchWake`。正常首次释放断言 `true` 不变。

### 3.4 Runtime Command 重试与阶段迁移

1. **新增 `execution/command-phase.ts` 纯模块（零本地 import，避免任何文件环）**：
   - 导出 `commandPhases`、`CommandPhase`（8 阶段联合类型）、`isCommandPhase`、`parseCommandPhase`、`executionStartCommandPhase`（原 `transition.ts` 的 `commandPhase` 映射）。
   - **不设置一刀切的 `canTransitionCommandPhase` 拦截门禁**：现有 run finished 逻辑（`evidence-ingestion.ts:334-336`）会把读到的任意当前 phase 直接置 `settled`，新增严格表可能误杀既有路径；阶段并发正确性由 `previous` CAS 保证。
   - `transition.ts` 从 `./command-phase.js` 单向引用 `executionStartCommandPhase`。
2. **`markCommand` 改强类型 + 返回 `boolean`**：
   - 端口签名：`markCommand(id: string, phase: CommandPhase, previous: CommandPhase, sent?: { generation: string; now: number }): boolean`。
   - SQLite `UPDATE` 字段与 `WHERE id AND phase = previous` 不变，返回 `.run().changes === 1`。
   - 精确更新 4 处生产调用点（`evidence-ingestion.ts:217,334-336`、`reconciliation.ts:159`）：
     - 回复分支：`transaction` 返回 `marked`，仅当 `!response.ok && command.phase === 'sending' && marked` 时走 `uncertain`（正常路径 `marked` 为 `true`）。
     - finished 分支：`current.start.phase`/`interrupt.phase` 用 `parseCommandPhase` 转换后传入。
     - `reconciliation.ts` interrupt：只有 `markCommand` 返回 `true` 才 `planned.push` 发送。
3. **集中重发/退回规则**：`Preparing + claimed → Queued/pending` 现有逻辑不变（`transition.ts` 已统一生成命令 `pending` patch，reconciliation 调用 `transitionExecution`），不另造重复分支。
4. **快照选择规则移入 `tasks/task-policy.ts`**：
   - 新增纯泛型函数 `selectRetrySnapshots(snapshots)`：精确复刻原谓词（最后一个 environment，其余 kind `sequence === 1`，保持输入相对顺序）。
   - `executions-repo.retrySources` 返回排序后的全部候选 `snapshots`（manifest `deliveries` 不变）；`retry-task.ts` 用 `selectRetrySnapshots` 过滤一次，将结果同时用于 `requiredSnapshots` 校验与 `acceptRetry` 的 `snapshots` 拷贝，保证 `newId()` 调用次数与顺序不变。

### 3.5 Approval 通过条件与状态写入

1. **在 `governance/approval-policy.ts` 抽取纯判定函数，但保留两事务与 `acceptCommand` 结构**：
   - 为什么必须保留两事务：第一事务的过期/失效分支故意返回 `{ error }` 让 `expire`/`invalidate` 与审计**先提交**，随后在事务外 `settle` 通知 Worker 并 `throw check.error`；合并成单事务并在内部 throw 会把这些状态修正回滚。第二事务的 `acceptCommand` 负责同事务写入幂等记录与 receipt。
   - 纯函数拆分：`authorizeApprovalPrecheckActor`（权限检查，返回 `PlatformError | undefined`，通过后应用层在原 `:136` 位置调 `clock()`，权限失败不消耗时钟）；`evaluateApprovalPrecheck`（按原 `:137-165` 精确顺序返回 `{ kind: 'ready' } | { kind: 'throw', error } | { kind: 'commit_and_reject', write, audit, error, settle }`）；`approvalBindingMatches`（两事务共享的绑定/live state 谓词）；`approvalCommitGuardPasses`（精确对应第二事务原有 `:180-184` 条件）；`planApprovalDecision`（生成 status/decidedAt/decidedBy/reason 与 decisionCode）。
   - `commit_and_reject` 的 `write` 明确区分 `expire_bulk`（原 `expire(now)` 会批量过期所有到期 Pending 审批，不能只改当前一条）与 `invalidate_one`；hash 不一致的 error 带 details、binding 不一致不带 details，原样保留。
2. **仓储 `approvals.decide` 改 Plan 驱动并补 SQL 过期条件**：
   - `ApprovalDecisionWrite`（定义在 `governance/approval-repo.ts`）：`{ approvalId, expectedRevision, notExpiredAfter: number, patch: { status: 'Approved'|'Rejected', decidedAt: number, decidedBy: string, decisionReason: string | null } }`（所有时间戳为毫秒 `number`）。
   - SQL `WHERE id AND revision = expectedRevision AND status = 'Pending' AND expiresAt > notExpiredAfter`，继续 `.returning().get()`。`notExpiredAfter` 传第一事务预检通过的 `now`，因此正常路径恒命中，第二事务墙钟微推进不会误伤，同时 SQL 具备原子快照校验。
3. **终态写入收口为 `transitionPending`，目标 patch 由领域工厂生成**：
   - 端口新增 `PendingApprovalTransition`（`filter` 为 `expired_before { now } | approval { approvalId } | execution { executionId }` 判别联合，`patch` 为 `{ status: 'Expired'|'Cancelled'|'Invalidated', decidedAt: number | null, decisionReason: string | null }`），用一个 `transitionPending(input): ApprovalRecord[]` 替代 `expire/expireOne/cancelForExecution/invalidate`（这 4 个方法均有真实调用方，属同一抽象层级，不是为未来预留）。
   - 领域工厂 `planBulkApprovalExpiry`（`decidedAt: null, decisionReason: null`）、`planSingleApprovalExpiry`（`decidedAt: now, decisionReason: 'approval_timed_out'`）、`planApprovalCancellation`（`decidedAt: now, decisionReason: 'execution_stopped'`）、`planApprovalInvalidation` 精确保留四者现有差异。仓储 `.set(input.patch)` 不增 `revision`，`WHERE` 恒带 `status = 'Pending'`。
4. **修复 `invalidate` 审计误写（仅影响未命中路径）**：`application/approvals.ts:63-66` 在 TASK-07 先检查现有 `tx.approvals.invalidate` 返回的行，TASK-08 改用 `transitionPending(...)[0]`；只有拿到更新后的行才写 `Invalidated` 审计。
5. **`claim` 端口保持原样**：
   - 现状已经返回 `'claimed' | 'unavailable'`，靠 `approval_id` 唯一索引保证一次性，且 `approvals.ts:196-198` 已对 `'unavailable'` 抛 `APPROVAL_INVALIDATED`；调用发生在同一事务 `decide` 成功之后。因此不改 `claim` 签名与 SQL。
6. **`toolDecisions.save` 保持 upsert 持久化，规则收敛到纯函数**：
   - 所有 6 处 `save` 调用都在 `BEGIN IMMEDIATE` 事务内先 `get` 后 `save`，无跨连接读旧写新竞态，且 `tool-approval.ts:328` 的 `allow -> deny` 保留原 `approvalId`（与 `saveOutcome` 覆盖 `approvalId` 不同）。
   - 因此不改 `save` SQL 签名，只在既有纯模块 `execution/tool-decision-outcome.ts` 新增 `updateToolDecisionOutcome`、`buildToolDecisionRecord`、`denyExistingToolDecision` 三个纯函数，把合并字段差异集中管理并单测覆盖。

### 3.6 Delivery 交付条件与读模型投影

1. **`projectDeliverySummary` 纯函数原样接管 `summaryRows` 推导**：
   - `deliveries-repo.ts` 的 `items`/`itemsForExecution` 不再在仓储内计算业务展示 `status`、`reason_code`、`allowed_actions`，改为返回包含原始 `item`、`attempt` 和关联 `execution` 必要原始字段的 `DeliverySummaryRow`（类型定义在 `delivery/deliveries-repo.ts`）。
   - 在 `delivery/delivery-policy.ts` 中**逐行原样翻译** `summaryRows:97-108` 的公式为 `projectDeliverySummary(row)`：
     - `interrupted = item.status === 'pending' && execution.failurePhase === 'delivery'`；
     - `status = !interrupted ? item.status : (execution.errorCode === 'candidate_persistence_failed' ? 'invalid' : 'transfer_failed')`；
     - `reason = interrupted ? execution.errorCode : item.reasonCode`（以原代码实际变量名为准逐行核对）；
     - `retryable`、`allowed_actions` 公式原样搬运，包括「有可用文件时返回 `['preview','save_as']`、不展示 retry」的原逻辑。
   - 在 `application/` 的 Delivery 查询入口（或公开查询 service）调用仓储拿 raw rows 后 map `projectDeliverySummary`，对外 DTO 的每个字段、排序、枚举值保持完全一致。**不在此步合并 `prepareRetryDelivery` 的不同口径。**
2. **交付来源资格 `selectDeliverySource`**：
   - 仓储 `source(row)` 改为 `sourceCandidates(row): ResultSourceCandidate[]`：保留 session/execution/`runtime.finished` 粗筛与 `receipts` join，select 出 `linkedSourceEventId`、`evidence`、`receiptOutcome`、`eventOutcome`、`eventType`、`sequence`、`sha256`，按 `desc(sequence)` 排序但**不 `LIMIT 1`**。
   - `delivery-policy.ts` 的 `selectDeliverySource(candidates)` 严格按原语义三步执行：先过滤全部业务条件（含 `linkedSourceEventId === eventId`）→ 取其中 `sequence` 最高的一条 → 最后校验 sha256 正则 `/^[a-f0-9]{64}$/`，不合法返回 `undefined`（**不回退次高 sequence**，与原 SQL `limit(1)` 后才测正则的行为一致）。
3. **`verify` 不再由仓储编造验证事实**：
   - 由 Domain `planDeliveryVerification(expectedStatuses)` 返回 `{ expectedStatuses, validation: { utf8: true, digest_verified: true, size_verified: true } }`。两个 verify 调用点分别传 `['queued', 'uploading']`（`commitPlannedDelivery`，与 `activeAttempt` 查询口径一致）与 `['uploading']`（`commitRetryDelivery`）。
   - 仓储 `verify` **先**执行 attempt 条件 UPDATE（`WHERE id AND status IN expectedStatuses`），未命中直接返回 `false`（不写 artifact、不改 item）；命中后再插入 `artifacts`（`objectRef` 仍按原逻辑读 `deliveryAttempts.sourceRef` 并保留兜底，`validationJson` 用 `options.validation`）并更新 item。这样避免 attempt 栅栏失败时插入孤儿 artifact 或部分写入。
4. **Delivery item/attempt 写端口补 CAS 与 revision 返回**：
   - `DeliveryItemRecord`（内部接口）补充 `revision: number`；`manifest`/`item` 同步返回。`delivery_items` 的 CAS 遵循 KISS：`setItem`/`failItem` 接收 `expectedRevision`（`WHERE id AND revision = expected`，自增 `revision` 并返回 `boolean`）；`fail`/`verify` 同时写 attempt 与 item，用 attempt 的条件 UPDATE 作为事务内并发栅栏（`BEGIN IMMEDIATE` 下 attempt 命中后同事务更新 item 无并发穿插），未命中返回 `false` 由调用方按原契约处理（`commitPlannedDelivery` 返回 `undefined`，`commitRetryDelivery` 抛原 `RETRY_NOT_ALLOWED`）。
5. **application 纯规则下沉到 `delivery/delivery-policy.ts`**：
   - 搬迁/委托（不改公式）：`retryableDeliveryErrorCode = 'publish_failed'`、`validDeliveryNamePattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/`、`mediaTypeFor`、`isRetryableFailedDelivery`、`canStartManualRetry`、`otherRequiredMissing`、`attemptViewTaskResult`（接收调用方算好的 `baseResult`，不 import `tasks/*`）。
   - `planFinalizingTurn` 的逐项规则拆为 `selectFinalizingTarget`、`finalizingMissingFailure`、`isValidDeliveryName`、`attemptMatchesOrigin`、`finalizingFailureReason`。application 循环只在真正创建新 attempt 的分支里调用 `deps.newId()`/`deps.clock()`（不提前为跳过项生成 ID），保持 `addAttempt → setItem → fail` 顺序与 SQL 查询顺序不变。
6. **死代码清理校准**：
   - 删除已确认无引用的 `mediaTypeOf` 和 `DeliveriesRepo.items(row)`（后者在删除前再用 Grep 确认 0 调用）；`itemsForExecution` 改返回 `DeliverySummarySourceRow[]`，由 `renderDeliveryTurns` 调用 `.map(projectDeliverySummary)`。
   - **保留 `turns.addTurn`**：它虽无生产代码调用，但被 `tests/integration/local-storage.test.mjs` 用于验证未开始 turn 与输入行的外键关系，不删。

### 3.7 失败原因 → 终态推导

- 把失败推导统一收敛到 Domain 模块并禁止在仓储出现：
  - Execution 失败 → Task 结果 / Runtime Outcome：继续使用并测试 `tasks/task.ts` 的 `taskResultForExecution`、`runtimeOutcomeForExecution`。
  - 证据失败 → Execution 目标迁移与 `failurePhase`/`errorCode`：`execution/evidence-transition.ts` 的 `planPreStageRunEvidence` / `planStagedCandidateOutcome`。
  - Delivery 失败展示状态与原因：`delivery/delivery-policy.ts` 的 `projectDeliverySummary`（首期公式与 `summaryRows` 完全一致）。
  - Approval 超时/停止原因字符串：`governance/approval-policy.ts` 常量集中管理（原字符串值不变），仓储只接收 patch。
- 仓储只保留存储映射（如列名与 DB CHECK 值约束），不通过错误码推导新的业务终态。

## 4. 端口改造汇总与代码范式

所有改动集中在 `packages/platform-core/src/*/*-repo.ts`（接口与 Plan 类型）、`packages/platform-core/src/dependencies.ts`（接口名不变则无需改 `LocalTransaction`；新增需在 storage 侧引用的类型要加入对应 `export type { ... }` 块）、`packages/storage/src/sqlite/*-repo.ts`（实现）以及 `platform-core` 调用点。

### 4.1 改造前后对照表（已按源码签名核对）

| 仓储方法 | 现状签名/行为 | 目标签名/行为（内部端口，非公开 HTTP 契约） | 正常路径兼容性 |
|---|---|---|---|
| `executions.change` | `change(plan)`，`turnStatus` 来自 plan，但 `WHERE` 硬编码 `max(attempt_no)` 子查询 | `change(plan)` 增加 `turnOnlyLatestAttempt` 字段驱动子查询条件；错误消息完全不变 | 完全一致 |
| `executions.markCommand` | `(id, phase: string, previous: string, sent?) → void`，忽略 `changes` | `(id, phase: CommandPhase, previous: CommandPhase, sent?) → boolean`（`changes === 1`） | 正常命中写同样字段；`reconciliation` 仅命中才发送 |
| `executions.retrySources` | 仓储内挑选环境最新 + seq=1 快照 | 仓储返回排序后的全部候选快照（签名不变），Domain `selectRetrySnapshots` 挑选 | 挑选结果与顺序一致 |
| `tasks.add` | `add(AcceptedTask)`，仓储补初始常量与消息文本 | `add(plan: InitialTaskPlan)` 按 plan 行对象 INSERT | 插入行内容一致，`newId` 顺序不变 |
| `turns.addTurn` | 被 `local-storage.test.mjs` 使用 | **保留不删** | 无影响 |
| `leases.renew/release` | 已返回 `boolean`；`renew` UPDATE 检查 `changes`，`release` 先查再按 id 更新未检查 changes | 保持 `boolean` 返回，追加可选 `expectedEpoch` 参数；改为带 `released_at IS NULL` + `epoch` 的单语句条件 UPDATE，`release` 未命中立即返回 `false` 且不触发 hook | 当前持有租约正常续/释放结果一致 |
| `leases.releaseDirectoryHold` | 已返回 `boolean`，但 UPDATE 不带 `released_at IS NULL` | 带 `isNull(releasedAt)` 的条件 UPDATE 加 `.returning({ id })`，未命中返回 `false` 且不触发 `markDispatchWake` | 首次正常释放返回 `true` 不变 |
| `approvals.decide` | 已返回 row/undefined；无 `expiresAt` SQL 条件 | `ApprovalDecisionWrite`（含 `notExpiredAfter` 与 `patch.decisionReason`），`WHERE` 加 `expiresAt > notExpiredAfter` | 正常通过返回行与 `revision = 2` 不变 |
| `approvals.expire/expireOne/cancelForExecution/invalidate` | 4 个命名方法，仓储写死 `status`/`decisionReason`，不增 `revision` | 合并为 `transitionPending(PendingApprovalTransition): ApprovalRecord[]`，filter/patch 由 4 个领域工厂生成，不增 `revision` | 各字段值与 revision 保持原样 |
| `approvals.claim` | 已返回 `'claimed' \| 'unavailable'`，调用方已处理冲突 | **保持不变** | 完全一致 |
| `deliveries.items/itemsForExecution` | `items` 无调用；`itemsForExecution` 返回仓储推导的 DTO | 删除 `items`；`itemsForExecution` 返回 `DeliverySummarySourceRow[]`，调用方 `.map(projectDeliverySummary)` | 公开 DTO 逐字段一致 |
| `deliveries.source` | `source(row): ResultSource \| undefined`，SQL 过滤 + limit 1 后测 sha | `sourceCandidates(row): ResultSourceCandidate[]` + Domain `selectDeliverySource` | 选择结果一致（含不回退次高 sequence） |
| `deliveries.completeDelivery` | `updateTurn: boolean` → 写死 `'delivered'`，turn 失败抛 `'Stale delivery turn'` | `turnPatch` 显式传入目标字段；仍分别抛 `'Stale delivery turn'`/`'Stale delivery completion'` | 完全一致 |
| `deliveries.setItem/fail/failItem/verify` | `setItem/updateItem` 按 id 无版本条件；`verify` 写死 `validationJson` 且先插 artifact | `setItem/failItem` 用 `expectedRevision`；`verify/fail` 用 `expectedStatuses` 先更新 attempt 作栅栏再写其余行；`validation` 由 Domain 传入；返回 `boolean` | 原事务内预检通过的正常路径均命中 |
| `toolDecisions.save` | upsert（调用方在 `BEGIN IMMEDIATE` 内先读后写） | **保持 upsert 签名不变**，合并规则抽到 `tool-decision-outcome.ts` 纯函数 | 完全一致 |

### 4.2 并发未命中的统一处理原则

- **原本会抛特定错误的写方法**：保持抛完全相同的 `Error('Stale ...')` 消息与 `PlatformError` code，确保 `submit-task`、`cancel-task`、`approvals`、`delivery-operations` 现有 catch/映射逻辑零变化。
- **原本返回 `void` 的新增 `boolean` 返回方法**：由调用方显式处理，不一律改成抛新异常（避免正常容错路径突然抛错）：
  - `reconciliation` 发送 interrupt：未命中则不发送，下次调度按数据库真实 phase 再评估。
  - `lease.ts` `renewSlots`：未命中不向上抛新异常，按原续租失败后的既有对账/观察流程处理（调用原流程处理分支）。
  - `delivery-operations` 中事务内刚做完 `attempt.status`/`revision` 预检的调用：同事务 `BEGIN IMMEDIATE` 下理论必命中；若防御性返回未命中，抛原流程已有的冲突/状态错误码，不引入新公开错误码。

## 5. 实施路线与 Task 执行入口

> **具体执行请以 [03 总览与共享规则](./03-Repository-State-Rules-Task-Execution.md) 及 [tasks/ 任务执行计划](./tasks/README.md) 为唯一权威版本。** 03 将本节路线拆成了 19 个可直接派发给开发者或子 Agent 的细粒度 Task（`TASK-00`～`TASK-18`），每个 Task 正文已按序号拆分为 `tasks/TASK-*.md` 独立文件，包含前置依赖、可并行任务、精确文件清单、TypeScript 类型签名与代码骨架、源码关键陷阱（`newId`/`clock` 调用顺序、SQL 查询次数、Zod 校验、错误消息字符串）、验证命令、建议英文提交信息与验收勾选标准。本节只保留阶段路线总览，不再重复维护易漂移的细节步骤。

| 阶段（对应 03 的 Task） | 核心目标 | 阶段门禁 | 权威 Task 文档 |
|---|---|---|---|
| Phase 0（`TASK-00`～`TASK-01`） | 全量基线跑通；在 `local-storage`/`approvals`/`execution-recovery` 冻结公开与端口行为特征（不改生产代码） | Gate A：基线特征测试全绿，生产代码 diff 为空 | [03 Phase 0](./03-Repository-State-Rules-Task-Execution.md#phase-0基线与特征测试冻结) |
| Phase 1（`TASK-02`～`TASK-05`） | Command 阶段纯模块、`planExecutionTransition` 无库全矩阵测试与显式 turn 条件、证据映射纯函数化、`markCommand` 强类型 `boolean` CAS | Gate B：`pnpm check` 通过，无文件环，`markCommand` 静默失败消除 | [03 Phase 1](./03-Repository-State-Rules-Task-Execution.md#phase-1execution-与-runtime-command) |
| Phase 2（`TASK-06`） | Lease `lease-policy.ts` 纯判定 + `renew`/`release`/`releaseDirectoryHold` 单语句条件更新与可选 `epoch` fencing | 与后续阶段统一 `pnpm check`；Lease 相关集成测试全绿 | [03 Phase 2](./03-Repository-State-Rules-Task-Execution.md#phase-2lease-续租与释放规则) |
| Phase 3（`TASK-07`～`TASK-08`） | Approval 纯预检/提交守卫（**保留两事务先提交失效写入与 `acceptCommand` 幂等回执**）、`decide` SQL 过期条件、`transitionPending` 替代 4 个硬编码方法 | Gate C：`pnpm check` 通过；`approvals`/`tool-execution`/`local-storage` 全绿；仓储无审批原因字面量 | [03 Phase 3](./03-Repository-State-Rules-Task-Execution.md#phase-3approval-通过条件与终态写入) |
| Phase 4（`TASK-09`～`TASK-13`） | Delivery 基础纯规则、`projectDeliverySummary` raw 投影、`sourceCandidates` + `selectDeliverySource`、条件写端口与 `turnPatch`、`planFinalizingTurn` 纯规则拆分 | Gate D：`pnpm check` 通过；Delivery 公开快照与重试集成测试全绿；仓储无交付状态/错误码推导 | [03 Phase 4](./03-Repository-State-Rules-Task-Execution.md#phase-4delivery-交付规则与读写分离) |
| Phase 5（`TASK-14`～`TASK-16`） | 初始 Task `InitialTaskPlan` 移出仓储（严格保持 `newId` 顺序、内联 event 防环）、`selectRetrySnapshots` 上移、Tool Decision 合并纯函数化（不改 `save` upsert） | 每个 Task 独立通过定向测试与 `pnpm check`；0 新增文件环 | [03 Phase 5](./03-Repository-State-Rules-Task-Execution.md#phase-5初始聚合重试快照与-tool-decision) |
| Phase 6（`TASK-17`～`TASK-18`） | `storage-rule-purity` 防回归单测、04/05 架构文档同步、`pnpm check` 全量回归、`api:export` 契约零 diff 核对、桌面 e2e 验证 | Gate E：03 §4 冻结项核对表全部打勾 | [03 Phase 6](./03-Repository-State-Rules-Task-Execution.md#phase-6防回归守护文档同步与最终验收) |

执行时的通用要求（详见 03 §1）：

1. 测试导入的是构建产物 `dist`，**源码改动后必须先 `pnpm build` 再运行 `node --test`**；新增纯领域模块若用包名子路径导入需在 `packages/platform-core/package.json` 的显式 `exports` 白名单中补映射。
2. 新增需在 storage 引用的类型必须加入 `dependencies.ts` 的 `export type` 列表，并保持 storage 侧 `import type`；每次结构改动后跑 `pnpm check:boundaries` 确认文件级全类型 SCC 仍为 0。
3. 保持 `newId()`/`clock()` 调用次数与顺序、事务同步性（无 `await`）、C 类冻结语义（`transitionOrigins`、Approval `revision` 差异、Delivery 双口径、`not_sent` 现状）不变。

## 6. 并发与事务边界核对清单

实施每个写方法时逐项核对：

- [ ] 条件更新全部在一条 SQL 的 `WHERE` 中完成（或同一 `BEGIN IMMEDIATE` 事务内前置 `tasks.revision` CAS 保护子表更新），不依赖事务外读取的结果。
- [ ] 所有条件 UPDATE 都检查 `run().changes`：不允许再出现 `markCommand` 式静默丢弃。
- [ ] 返回 `boolean` 的方法调用点明确处理 `false` 分支；不允许「裸调用然后无条件假定成功」。
- [ ] 乐观版本号语义未变：`tasks`、`executions`、`sessions` 原有 CAS 与自增规则不变；`approvals.revision` 仍只在 `decide` 递增；`delivery_items.revision` 按原 `+1` 规则自增（`setItem`/`failItem` 用 `expectedRevision` 条件；`fail`/`verify` 用 attempt 的 `expectedStatuses` 条件 UPDATE 作为同事务栅栏，命中后再更新 item）。
- [ ] Lease 无 `revision` 列，使用 `epoch` + `releasedAt IS NULL` 作为并发栅栏；不为此新建迁移。
- [ ] 外部 I/O（`peer.send`、`stage`、`publish`）不放进新增的 SQLite 事务内；`reconciliation` 的命令预标记仍在发送前事务内完成，发送失败后的 `evidence.uncertain` 路径与原逻辑一致。
- [ ] 提交后 Hook（`onSessionChanged`、`onDispatchWake`）仍在事务成功提交后才触发，且未命中 CAS 而未写入的调用不产生伪事件。

## 7. 不纳入本次等价重构、需单独决策的后续议题

以下事项已记录在案，**本次不修**，避免影响现有逻辑与测试基线：

1. **执行状态表与架构图分歧**：`WaitingApproval`、`Recovering`、`NeedsAttention` 空来源以及 `Cancel` 来源集合是否按 `02-Platform-Architecture.md` §6.1 扩展。需产品确认后修改 `transitionOrigins` 并同步更新 `state-machine.test.mjs`。
2. **`not_sent` 复核误作废已发送命令**：`Unknown/NeedsAttention -> Cancelled` 时 `startedAt === null` 不足以证明命令未发送（命令可能已 `sending`）。后续应由产品确认「未送达」判定依据（例如命令从未离开 `pending/claimed` 或明确握手回执），再调整 `planExecutionTransition` 的 `startCommand` patch（不要清空真实已发命令的 `generation`/`sentAt`，或改走非 `voided` 处理）。
3. **Approval 批量过期与单条过期字段口径不一致**：`expire` 不写 `decidedAt/decisionReason` 而 `expireOne` 写，以及非 decide 路径不递增 `revision` 是否应统一。涉及外部乐观锁与审计语义，需单独 RFC。
4. **Delivery 展示 `allowed_actions` 与实际 `prepareRetryDelivery` 资格差异**：是否允许「存在可用文件时仍可手动重试交付」或「直接调接口也必须满足展示层抑制条件」。需产品确认后统一到一个纯函数。
5. **`leases.expiresAt` 是否阻止续期已过期租约**、以及统一 `activeDirectorySlots` 与 `acquireDirectoryHold` 占用查询口径。
6. **第二批仓储清理**：`context-repo.ts:77-101` `bindNativeSession` 的领域规则上移至 `context/` 领域策略；`workspace-apply-repo.ts`、`turn-workspace-repo.ts`、`task-workspace-repo.ts` 的更新加状态/版本前置条件（若需新增 `revision` 列则走 `pnpm db:generate` 独立迁移流程）。

## 8. 独立测试方案（不依赖 SQLite 覆盖全部迁移）

沿用 `tests/unit/state-machine.test.mjs` 与 `tests/unit/task-domain.test.mjs` 直接 import `platform-core` 领域子路径模块的模式，新增以下纯单元测试（不打开数据库、不依赖 `storage` 包）：

| 测试文件（`tests/unit/`） | 覆盖矩阵 / 断言重点 |
|---|---|
| `execution-transition-plan.test.mjs` | 遍历 Execution 全部状态（15 个）× 全部 `TaskTransition` 分支：断言 `canTransitionExecution` 与钉死的 `transitionOrigins` 一致；合法迁移断言 `planExecutionTransition` 输出的 `taskResult`、`runtimeOutcome`、`startCommand`、租约释放标志、`turnStatus`/`turnOnlyLatestAttempt`、失败默认 `phase = 'preparation'`；非法迁移断言拒绝 |
| `command-phase.test.mjs` | 断言 8 个 `CommandPhase` 常量与 schema 一致；4 个 Execution→start 命令 phase 映射与旧常量一致；`parseCommandPhase`/`isCommandPhase` 合法与非法输入 |
| `evidence-transition.test.mjs` | 覆盖 `running`/`unknown`/`failed`（`not_started` true/false）/`interrupted`（命令匹配与不匹配 `skip`）/`normal`（`staged` true/false）全部组合：断言目标迁移、`failurePhase`、`errorCode`（含 `candidate_persistence_failed`）、`notice` 仅两类分支出现、`recordedEvidence` 的 `source_event_id` 规则与 `finalMessage` 行为 |
| `lease-policy.test.mjs` | 覆盖 `undefined`、已释放、未释放、已过期但未释放（现状仍可续）组合的 `canRenewLease`/`canReleaseLease` |
| `approval-domain-policy.test.mjs` | 覆盖预检 9 步判定优先级（如权限失败不取 `clock`、hash 与 revision 同时不匹配先返回 hash 失效、status 非 Pending 优先于过期）、绑定/risk 谓词、commit guard 与 `planApprovalDecision`/4 个终态 plan 工厂的精确字段差异（`expire` 与单条过期 `decidedAt/decisionReason` 不同、`revision` 不增） |
| `delivery-policy.test.mjs` | 覆盖 `projectDeliverySummary` 全部分支（含 available files 抑制 retry）、`selectDeliverySource`（最高 sequence 的 sha 非法时不回退次高）、`planDeliveryCompletion` 的 `turnPatch`/`deliversTask` 四象限、`isRetryableFailedDelivery`/`canStartManualRetry`、`otherRequiredMissing`、`attemptViewTaskResult`、`selectFinalizingTarget`/`finalizingMissingFailure`/`finalizingFailureReason` 矩阵与 MIME/文件名正则 |
| `task-domain.test.mjs`（或新增 `task-initial-plan.test.mjs`） | 断言 `initialUserMessageContent`/`planInitialTaskPlan` 对空/多行 `instructions`、不同 `goal` 生成的 message 文本、sequence、delivery min/max、事件 payload、initial command 字段与原 `tasks-repo.ts:add` 完全一致；断言 `selectRetrySnapshots` 对多版本 environment 和 spec/context/policy 的选择结果与相对顺序 |
| `tool-decision-outcome.test.mjs`（复用或新建） | 断言 `denyExistingToolDecision` 保留原 `approvalId`，`updateToolDecisionOutcome` 更新 `approvalId`，`buildToolDecisionRecord` 的 `createdAt/updatedAt/approvalId` 精确字段；`revision` 均保持原值 |

### 真实 SQLite 集成测试（验证持久化原子性而非状态机）

保留并补充 `tests/integration/` 用例，验证 Domain 计划交给真实仓储后的原子与并发效果：

1. **版本/条件失配不部分写入**：错误 `expectedRevision`、`epoch`、`expectedPhase` 时，主表、子表、事件表均不产生部分更新，事务整体回滚，post-commit Hook 不触发。
2. **命令 CAS 未命中不触发发送**：在 interrupt 命令阶段已被其它事务推进的场景下，调度函数返回的 `planned` 不包含该命令。
3. **租约 fencing**：旧 `epoch` 对同 execution 新租约执行 renew/release 返回 `false` 且不修改新租约 `expiresAt/releasedAt`；目录占用释放后再次释放返回 `false`（在原有断言之外新增）。
4. **审批原子性**：过期边界（`expiresAt = now`）审批返回原过期错误码且不写审批结果与消费记录；`invalidate` 目标已非 Pending 时不写 `Invalidated` 审计；`claim` 在并发/重复调用下最多成功一次。
5. **既有集成回归**：`approvals.test.mjs`、`execution-recovery.test.mjs`、`dispatch-wakeup.test.mjs`、delivery 全流程集成测试、`state-machine.test.mjs` 原有用例全部原样通过（除非测试直接 import 了被收窄的内部 TS 端口签名，只做类型层面的调用参数同步，不改断言期望）。

## 9. 验证命令与交付验收标准

### 9.1 验证命令

按仓库根目录 `AGENTS.md` 执行：

```bash
# 每个阶段/小步提交前至少执行：
pnpm check

# 单独复核边界与防环（若已包含在 pnpm check 中可确认输出）：
pnpm check:boundaries

# 因本方案涉及 IPC/桌面启动链路依赖的核心事务行为，完整交付前补跑桌面端到端回归：
pnpm test:e2e:desktop
```

数据库结构：本方案**零表结构变更、零新增迁移**，无需运行 `db:generate`（仅后续第二批若给无版本表加 `revision` 列时才单独走数据库变更流程）。

公共契约：本方案不改变公开 HTTP/IPC DTO 与错误码，因此 `tests/fixtures/contracts/v1.json` **应保持不变**；跑契约测试确认无 diff。若意外需要改公开契约，立即停止并回到「是否违反不影响现有功能」原则审查。

### 9.2 最终交付验收标准

1. **状态机与规则归 Domain**：Execution、Command 阶段、Lease 续/释放、Approval 通过/终态、Delivery 交付/重试/来源资格、失败原因 → 状态推导全部由 `platform-core` 领域模块纯函数判定；`application/` 只保留事务与 I/O 编排。
2. **Repository 只持久化与读取**：`packages/storage/src/sqlite` 中不再出现：
   - 由 `errorCode` 推导交付展示终态（`invalid`/`transfer_failed`）与 `allowed_actions` 的逻辑；
   - 硬编码 `'delivered'` 目标 turn 状态的布尔分支、硬编码审批终态原因字符串（`'execution_stopped'`/`'approval_timed_out'`）作为业务写入源；
   - 仓储自行拼接初始任务消息文本与初始命令/事件业务负载；
   - 仓储自行断言 `digest_verified: true` 等验证结论。
3. **可独立测试**：上述 7 类规则无需 SQLite 即可由 `tests/unit` 纯函数测试覆盖全部合法迁移、非法迁移与边界值。
4. **原子条件更新**：所有可变状态写入具备版本检查（`revision`）或条件更新（期望 `status`/`phase`/`epoch` + `releasedAt IS NULL`）；所有条件 UPDATE 均检查 `changes`，无静默 CAS 丢弃。
5. **功能与兼容性零回归**：公开 API 返回字段、HTTP 状态码、错误码、幂等行为、`revision` 变化序列、事件 payload 与重构前完全一致；`pnpm check` 与 `pnpm test:e2e:desktop` 通过；文件级全类型 SCC 为 0，`tasks → execution` 导入为 0，`storage` 值依赖 `platform-core` 为 0。

# Repository 状态机与业务规则 Task 任务执行文档

> 2026-12-25 · 基线提交 `645cb0b` · 状态：**待执行** · 配套设计：[01 审计报告](./01-Repository-State-Rules-Audit.md)、[02 修复方案](./02-Repository-State-Rules-Fix-Plan.md)

本文是 [02 修复方案](./02-Repository-State-Rules-Fix-Plan.md) 中实施计划的**总览与共享规则文档**。19 个可独立提交、可独立验证的 Task（`TASK-00`～`TASK-18`）正文已按序号拆分为独立执行计划文件，统一收录于 [tasks/ 目录索引](./tasks/README.md)；本文档保留源码校准、全局执行纪律、依赖图与阶段门禁、冻结项核对表与执行回报模板。


## 0. 源码复核校准说明（执行前必读）

在编写本执行文档时逐一打开接口与调用点核对，修正了 02 初稿中的几处接口假设。以下事实以当前源码为准，执行任务时不得按旧印象改错：

1. **时间戳全部是毫秒级 `number`**（`ApprovalRecord.expiresAt/requestedAt/decidedAt`、`LeaseRecord.epoch` 为整数、`now` 均为 `number`），不是 ISO 字符串。
2. **`LeasesRepo` 的 `renew`/`release`/`releaseDirectoryHold` 已经返回 `boolean`**（`lease-repo.ts:73,78-79`），`renew` 已经检查了 `UPDATE` 的 `changes === 1`（`leases-repo.ts:163-164`），`release`/`releaseDirectoryHold` 的缺口在于 UPDATE 的 `WHERE` 未带 `released_at IS NULL`、`release` 未检查影响行数即返回 `true`，以及续/释放未绑定调用方预期的 `epoch`。所有调用都处于 `BEGIN IMMEDIATE` 事务内，不存在「SELECT 与 UPDATE 之间被其它连接插入 L2」的跨连接竞态，只有「旧 epoch 意图续/释放新租约」的逻辑 fencing 缺口。
3. **`ApprovalRepo` 返回值现状**（`governance/approval-repo.ts:48-65`、`approvals-repo.ts:56-95`）：
   - `decide` 已用 `.returning()` 返回 `ApprovalRecord | undefined`；`expire`/`cancelForExecution` 返回 `.returning().all()`；`expireOne`/`invalidate` 返回 `.returning().get()` 映射值。
   - `claim` **已经**返回 `'claimed' | 'unavailable'`（靠 `approvalConsumptions.approvalId` 唯一索引），且 `approvals.ts:196-198` **已经**处理 `'unavailable'` 并抛 `APPROVAL_INVALIDATED`。因此 **`claim` 端口保持原样，不改签名、不加多余 SQL 条件**。
   - 真正的问题只是 `application/approvals.ts:63-66` 的 `invalidate` 辅助函数忽略了 `tx.approvals.invalidate` 返回值并无条件写审计，以及 `approvals-repo.ts` 内硬编码了终态与原因字符串。
4. **`decideApproval` 的两个事务不能合并**（`application/approvals.ts:120-209`）：
   - 第一事务（`check`）的过期/哈希/绑定失效分支**故意返回 `{ error }` 对象而不是在事务内 throw**，让 `expire`/`invalidate` 状态变更和 `Invalidated/Expired` 审计**先提交**，随后在事务外调用 `settle`（通知 Worker 拒绝）并 `throw check.error`（`:167-170`）。若合并为一个事务并在内部 throw，这些失效写入会被回滚。
   - 第二事务通过 `acceptCommand`（`application/accept-command.ts:23-37`）把幂等请求记录与业务 receipt 放在**同一事务**写入。改造后必须保留 `acceptCommand` 包裹与两段提交结构。
   - 两个事务之间无 `await`、在单线程同步执行，其它 JS 代码不可能在中间改变审批行；唯一可推进的是墙钟 `clock()`。因此第二事务共享领域谓词时保持原有判定字段集合，避免改变既有行为与错误码。
5. **代码中的硬编码终态与错误消息精确值**：
   - `deliveries.completeDelivery`：turn 更新失败抛 `'Stale delivery turn'`（`deliveries-repo.ts:150`），task/session 失败抛 `'Stale delivery completion'`（`:155`）。两者字符串都必须原样保留。
   - `executions.change` 已经使用 `plan.turnStatus` 写 `turns.status`（`executions-repo.ts:38`），未在仓储决定状态值；只有 `WHERE` 中的 `max(attempt_no)` 子查询条件硬编码在仓储（`:39-41`）。注意 **`turns` 表本身没有 `attempt_no` 列**（`schema/execution.ts` `turns` 定义），`attempt_no` 在 `executions` 表上。
6. **`markDeliveryDelivered` 的唯一生产调用点是手动交付重试**：`delivery-operations.ts:486`（`commitRetryDelivery` 在交付重试成功后调用，此时历史 Execution 仍为 `Failed`）。自动交付成功走的是 `transitionExecution(..., { state: 'Succeeded' })`（`:239`）。因此**严禁给 `markDeliveryDelivered` 加「Execution 必须处于 Finalizing」的前置条件**，否则手动重试全部失败。
7. **死代码核实结果**：
   - `mediaTypeOf`（`deliveries-repo.ts:35-43`）全仓无引用，可删。
   - `DeliveriesRepo.items(row)` 全仓无生产/测试调用（只有 `itemsForExecution` 在 `delivery-operations.ts:281,284` 被用），可删或一并 raw 化；本文直接删除 `items`。
   - `turns.addTurn` **被 `tests/integration/local-storage.test.mjs` 直接使用**（测试未开始 turn 的外键与输入行），**保留不删**。
8. **`toolDecisions` 并发与规则位置**：`tool-approval.ts` 的 6 处 `tx.toolDecisions.save` 调用全部在 `BEGIN IMMEDIATE` 事务内先 `get` 再 `save`，不存在跨连接读旧写新竞态。KISS 处理：**保持 `save` 的 upsert 持久化签名不变**，只把 `saveOutcome`、`resolveOutcome`、`handleWorkerResult` 中的记录合并/改写规则抽到纯函数 `tool-decision-outcome.ts`。不要给 SQL upsert 加未经推导的 `setWhere` 条件，以免误杀合法的 `allow -> deny`（`tool-approval.ts:328`）。

## 1. 全局执行纪律与技术约束

### 1.1 环境与命令（已从根 `package.json` 核实）

测试文件通过包名子路径（如 `@mofang/platform-core/execution/state-machine`）导入模块，这些 `exports` 指向 `packages/*/dist/*.js`。**修改源码后必须先构建再跑 `node --test`，且 `pnpm test:unit`/`pnpm test:integration` 脚本本身不执行 build。**

| 用途 | 命令（均在仓库根目录执行） |
|---|---|
| 完整构建（改任何 `platform-core`/`storage`/`contracts` 后、跑定向测试前执行） | `pnpm build` |
| 跑单个/多个单测文件（依赖 SQLite 的纯逻辑不走这里） | `pnpm build && node --test tests/unit/<file>.test.mjs` |
| 跑单个/多个集成测试文件 | `pnpm build && node --test tests/integration/<file>.test.mjs` |
| 边界与防环检查（含文件级全类型 SCC、`tasks`→`execution` 禁令、`storage` type-only） | `pnpm check:boundaries` |
| 类型检查 | `pnpm typecheck` |
| 全量门禁（engines、lint、boundaries、typecheck、build、unit、contracts、integration） | `pnpm check` |
| 契约/HTTP 无变化验证 | `pnpm api:export && git diff --exit-code -- tests/fixtures/contracts/v1.json` |
| 桌面冒烟（最终交付门禁；环境受限时如实记录） | `pnpm test:e2e:desktop` |

### 1.2 包导出与子路径规则

`packages/platform-core/package.json` 的 `exports` 是**显式白名单**（无 `"./*"` 通配）。新增纯领域文件若要在 `tests/unit/*.test.mjs` 中通过 `@mofang/platform-core/...` 导入，需按既有格式在 `exports` 中新增两项映射（`types: "./dist/...d.ts"`, `import: "./dist/...js"`）。

- 对未要求加入包导出的内部模块，测试也可直接导入构建产物相对路径（如 `../../packages/platform-core/dist/...js`），但本任务文档统一采用「在 `package.json` 的 `exports` 追加子路径」方式与既有单测保持一致。
- **并行开发冲突提示**：多个 Task 会同时向 `packages/platform-core/package.json` 的 `exports` 和 `packages/platform-core/src/dependencies.ts` 的 `export type { ... }` 列表追加内容。两者都是简单的键合并冲突，按字母序合并即可；若多人并行，建议由集成人统一处理这两处。

### 1.3 防环与边界规则（违反即 `pnpm check:boundaries` 失败）

1. **Plan / Patch / 查询返回行类型放在对应 `*-repo.ts`**，且 `*-repo.ts` 只能是纯类型/接口文件（可有常量，如 `lease-repo.ts` 的 `DIRECTORY_EXCLUSIVE_SLOT_NO`），**绝不 import policy/transition/factory 模块**。
2. `policy.ts` / `transition.ts` 可以 `import type { ... } from './xxx-repo.js'`；反向禁止。如需对外暴露类型，在 `transition.ts` 或原模块做 `export type { ... } from './xxx-repo.js'`。
3. 新增类型若需让 `packages/storage` 通过 `@mofang/platform-core/dependencies` 引用，必须同步加入 `packages/platform-core/src/dependencies.ts` 的对应 `export type { ... } from '<repo 文件>'` 块。storage 中保持 `import type`。
4. 不要在 `tasks/*` 中 import `execution/*`（value/type 都禁）。需要 Execution 状态类型时从 `@mofang/contracts/public` 导入。`delivery/delivery-policy.ts` 也**不 import `tasks/*`**（通过参数接收已算好的 `baseResult` 字符串）。
5. **防止新文件级类型环**：
   - `task-repo.ts` 当前零相对 import，而 `event-repo.ts` 反向依赖 `task-repo.ts` 的 `TaskRecord`。因此 `task-repo.ts` **不能 import `event-repo.ts` 的 `NewEventRecord`**；`InitialTaskPlan.event` 在 `task-repo.ts` 内用内联结构类型声明（见 TASK-14）。
   - `command-phase.ts` 不 import 任何本地模块（只引 contracts 或零导入），保证所有 `*-repo.ts` / `transition.ts` 都能安全引用它。
6. 所有新 TS 文件第一行写功能注释（`// ...`），只解释职责与意图。

### 1.4 行为不变性铁律（随机数、时钟、事务、顺序）

1. **不得改变 `newId()` 的调用次数与顺序**。特别是 `submit-task.ts`（见 TASK-14）和 `delivery-operations.ts` 中按 item 循环条件创建 attempt 的分支。
2. **不得随意增减 `clock()` 调用位置**。`decideApproval` 第一处 `now = clock()`（`approvals.ts:136`）、`acceptCommand` 内部 `acceptedAt = clock()`、`apply` 回调内 `decidedAt` 的 `clock()`（`approvals.ts:187`）都按原位置保留，使用序列时钟的测试不会因调用位移而偏移。
3. **事务回调保持同步**：`transaction(tx => ...)` 内禁止 `await`（`index.ts` 会抛错）。外部 I/O（`peer.send`、`stage`、`publish`、`probe`）保持在事务外。
4. **公开契约零改动**：不改 `packages/contracts`、不改公开 DTO 字段/状态码/`PlatformError` code、`revision` 递增规则、幂等键与 `requestHash` 算法。
5. **零数据库迁移**：不增删表列、不改索引或 CHECK，不运行 `db:generate`。
6. **C 类冻结项**：不改 `state-machine.ts` 的 `transitionOrigins`；不改 Approval 非 `decide` 路径 `revision` 不变及 `expire` vs `expireOne` 的 `decidedAt/decisionReason` 差异；不合并 `allowed_actions` 与实际重试资格两套公式；不改 `Unknown -> Cancelled` 的 `startCommand` 生成规则。

### 1.5 提交粒度与单 Task 工作法

- 建议在当前集成分支（或从当前 HEAD 拉 `refactor/repository-domain-rules` 分支）按 Task 顺序提交；每个 Task 一次提交，提交信息使用仓库现有英文 Conventional Commits 风格（各 Task 已给出建议值）。
- 每个 Task 的执行顺序固定为：**写/改测试 → 写纯函数或改端口 → 改仓储实现 → 改调用点 → 定向构建与测试 → `pnpm check`（或阶段门禁）→ `git diff` 审阅后提交**。
- 若某项基线测试失败，先检查是否违反了 §1.4 的顺序约束或误改了冻结语义；**禁止为了让测试变绿而直接修改公开行为断言**。只有 TASK 明确说明需同步类型/签名（断言期望不变）时才改测试调用代码。

## 2. Task 依赖图与并行分组

### 2.1 总览表

| Task | 名称 | 前置依赖 | 可与哪些 Task 并行 | 主要改动面 |
|---|---|---|---|---|
| TASK-00 | 基线核对与全量检查 | 无 | 无（最先做） | 无代码改动 |
| TASK-01 | 公开与仓储行为特征测试冻结 | TASK-00 | 无 | 4 个集成测试文件（仅加测试） |
| TASK-02 | Command 阶段纯模块与 `transition.ts` 接入 | TASK-01 | TASK-06、TASK-07、TASK-09 | `execution/command-phase.ts` 等 |
| TASK-03 | `planExecutionTransition` 纯单测与 turn 条件显式化 | TASK-02 | TASK-07、TASK-09 | `execution-repo.ts`、`executions-repo.ts`、单测 |
| TASK-04 | 证据 → 迁移纯函数抽取（`applyRun` 解耦 I/O） | TASK-02 | TASK-07、TASK-09 | `evidence-transition.ts`、`evidence-ingestion.ts` |
| TASK-05 | `markCommand` 强类型、返回 `boolean` 与发送前命中检查 | TASK-03、TASK-04 | TASK-07、TASK-09、TASK-06 | `executions-repo.ts`、`reconciliation.ts`、`evidence-ingestion.ts` |
| TASK-06 | Lease 纯策略与续/释放条件更新收口 | TASK-01 | TASK-02～05、TASK-07、TASK-09 | `lease-policy.ts`、`lease.ts`、`leases-repo.ts` |
| TASK-07 | Approval 预检/提交守卫纯函数（保留两事务） | TASK-01 | TASK-02～06、TASK-09 | `governance/approval-policy.ts`、`approvals.ts` |
| TASK-08 | Approval 写端口 Plan 化与 `transitionPending` | TASK-07 | TASK-05、TASK-06、TASK-09、TASK-10 | `approval-repo.ts`、`approvals-repo.ts`、`tool-approval.ts` |
| TASK-09 | Delivery 基础纯策略与重试资格抽取 | TASK-01 | TASK-02～08 | `delivery-policy.ts`、`delivery-operations.ts` |
| TASK-10 | Delivery 摘要 `projectDeliverySummary` 与 raw 读模型 | TASK-09 | TASK-06、TASK-07、TASK-08 | `deliveries-repo.ts`（storage/core）、`delivery-policy.ts` |
| TASK-11 | Delivery 来源候选查询与 `selectDeliverySource` | TASK-09 | TASK-08、TASK-12 准备 | `deliveries-repo.ts`（storage/core）、`delivery-operations.ts` |
| TASK-12 | Delivery 写端口条件化、`turnPatch` 与验证计划 | TASK-10、TASK-11 | 无（同文件收口） | `deliveries-repo.ts`（storage/core）、`delivery-transition.ts`、`delivery-operations.ts` |
| TASK-13 | `planFinalizingTurn` 逐项判定纯函数化 | TASK-12 | 无 | `delivery-policy.ts`、`delivery-operations.ts` |
| TASK-14 | 初始 Task 聚合 `InitialTaskPlan` 移出仓储 | TASK-01（建议 Phase 3 后做） | TASK-16 | `task-repo.ts`、`turn-transition.ts`、`tasks-repo.ts`、`submit-task.ts` |
| TASK-15 | Retry 快照选择 `selectRetrySnapshots` 上移 | TASK-01 | TASK-14、TASK-16 | `task-policy.ts`、`executions-repo.ts`、`retry-task.ts` |
| TASK-16 | Tool Decision 合并规则纯函数化 | TASK-01 | TASK-14、TASK-15（若 TASK-08 已完成） | `tool-decision-outcome.ts`、`tool-approval.ts` |
| TASK-17 | 仓储纯度防回归守护与架构文档同步 | TASK-03～16 全部完成 | 无 | 新增守护单测、04/05 架构文档 |
| TASK-18 | 全量回归、契约核对与交付验收 | TASK-17 | 无 | 无代码改动（或修漏） |

> 上表「可并行」按源码文件交集计算。若单人串行执行，直接按编号 `TASK-00 → … → TASK-18` 顺序推进即可（编号本身已按依赖拓扑排序，除 TASK-14～16 依赖任务列外均无环）。

### 2.2 阶段门禁

- **Gate A（完成 TASK-01）**：基线特征测试全绿，生产代码 `git diff` 为空。
- **Gate B（完成 TASK-05）**：`pnpm check` 通过；Execution/Command 纯单测全绿；无文件环。
- **Gate C（完成 TASK-08）**：`pnpm check` 通过；Approval/Tool 执行集成测试全绿；仓储无审批原因字面量。
- **Gate D（完成 TASK-13）**：`pnpm check` 通过；Delivery 公开快照与重试测试全绿；仓储无交付推导逻辑。
- **Gate E（完成 TASK-18）**：`pnpm check` 全绿；[§4 冻结项最终核对表](#4-交付前冻结项最终核对表c-类与契约不变量) 全部打勾；公开契约样本零 diff。

---

## 3. Task 执行计划文件索引

详细 Task 正文已拆分为独立文件，统一存放在 [tasks/ 目录索引](./tasks/README.md)。下方按阶段列出全部任务文件；每个文件包含该 Task 的完整元信息、步骤、代码骨架、测试、验证命令与验收标准，并在页首链接回本文档 §0～§2 共享规则与相邻 Task。

### Phase 0：基线与特征测试冻结

- [TASK-00 基线核对与全量检查](./tasks/TASK-00-baseline-check.md) — 前置依赖：无；可并行：无（最先做）
- [TASK-01 行为特征测试冻结（只加测试，不改生产代码）](./tasks/TASK-01-behavior-baseline-tests.md) — 前置依赖：TASK-00；可并行：无

### Phase 1：Execution 与 Runtime Command

- [TASK-02 Command 阶段纯模块与 `transition.ts` 接入](./tasks/TASK-02-command-phase-module.md) — 前置依赖：TASK-01；可并行：TASK-06、TASK-07、TASK-09
- [TASK-03 `planExecutionTransition` 纯单测与 turn 条件显式入 Plan](./tasks/TASK-03-execution-transition-plan-tests.md) — 前置依赖：TASK-02；可并行：TASK-07、TASK-09
- [TASK-04 证据 → 迁移纯映射抽取（`applyRun` 解耦 I/O）](./tasks/TASK-04-evidence-transition-extraction.md) — 前置依赖：TASK-02；可并行：TASK-07、TASK-09
- [TASK-05 `markCommand` 强类型、`boolean` 返回与发送前命中检查](./tasks/TASK-05-mark-command-cas.md) — 前置依赖：TASK-03、TASK-04；可并行：TASK-07、TASK-09、TASK-06

### Phase 2：Lease 续租与释放规则

- [TASK-06 Lease 纯策略与续/释放条件更新收口](./tasks/TASK-06-lease-policy-and-fencing.md) — 前置依赖：TASK-01；可并行：TASK-02～05、TASK-07、TASK-09

### Phase 3：Approval 通过条件与终态写入

- [TASK-07 Approval 预检/提交守卫纯函数（保留两事务）](./tasks/TASK-07-approval-policy-pure-rules.md) — 前置依赖：TASK-01；可并行：TASK-02～06、TASK-09
- [TASK-08 Approval 写端口 Plan 化与 `transitionPending`](./tasks/TASK-08-approval-write-plans.md) — 前置依赖：TASK-07；可并行：TASK-05、TASK-06、TASK-09、TASK-10

### Phase 4：Delivery 交付规则与读写分离

- [TASK-09 Delivery 基础纯策略与重试资格抽取](./tasks/TASK-09-delivery-policy-helpers.md) — 前置依赖：TASK-01；可并行：TASK-02～08
- [TASK-10 Delivery 摘要 `projectDeliverySummary` 与 raw 读模型](./tasks/TASK-10-delivery-summary-projection.md) — 前置依赖：TASK-09；可并行：TASK-06、TASK-07、TASK-08
- [TASK-11 结果来源候选查询与 `selectDeliverySource` 纯函数](./tasks/TASK-11-delivery-source-selection.md) — 前置依赖：TASK-09；可并行：TASK-08、TASK-12 准备
- [TASK-12 Delivery 写端口条件化、`turnPatch` 与验证计划](./tasks/TASK-12-delivery-write-ports.md) — 前置依赖：TASK-10、TASK-11；可并行：无（同文件收口）
- [TASK-13 `planFinalizingTurn` 逐项判定纯函数化](./tasks/TASK-13-finalizing-turn-planning.md) — 前置依赖：TASK-12；可并行：无

### Phase 5：初始聚合、重试快照与 Tool Decision

- [TASK-14 初始 Task 聚合 `InitialTaskPlan` 移出仓储](./tasks/TASK-14-initial-task-plan.md) — 前置依赖：TASK-01（建议 Phase 3 后做）；可并行：TASK-16
- [TASK-15 Retry 快照选择规则 `selectRetrySnapshots` 上移](./tasks/TASK-15-retry-snapshot-selection.md) — 前置依赖：TASK-01；可并行：TASK-14、TASK-16
- [TASK-16 Tool Decision 合并规则纯函数化（保持 `save` upsert）](./tasks/TASK-16-tool-decision-rules.md) — 前置依赖：TASK-01；可并行：TASK-14、TASK-15（若 TASK-08 已完成）

### Phase 6：防回归守护、文档同步与最终验收

- [TASK-17 仓储纯度防回归守护与架构文档同步](./tasks/TASK-17-storage-purity-guard.md) — 前置依赖：TASK-03～16 全部完成；可并行：无
- [TASK-18 全量回归、契约核对与交付验收](./tasks/TASK-18-final-verification.md) — 前置依赖：TASK-17；可并行：无

---

## 4. 交付前冻结项最终核对表（C 类与契约不变量）

在 TASK-18 中逐项用命令或代码审阅打勾：

| 核对项 | 核对方式 | 通过标准 |
|---|---|---|
| `transitionOrigins` 迁移表未变 | `git diff 645cb0b -- packages/platform-core/src/execution/state-machine.ts` | 无差异（或仅注释/导入类型，表内容 0 差异） |
| 公开契约与 DTO 未变 | `git diff 645cb0b -- packages/contracts tests/fixtures/contracts/v1.json` | 0 差异 |
| Approval `revision` 只在 `decide` 自增 | 代码审阅 `approvals-repo.ts` + 跑 `TASK-01` 特征测试 | `transitionPending` 不动 `revision`；`decide` 仍 `+1` |
| Approval 过期两路径字段差异保留 | `approval-policy.test.mjs` 与 `local-storage.test.mjs` 断言 | `expire_bulk` 的 `decidedAt/decisionReason` 为 null；单条 expire 为 `now`/`'approval_timed_out'` |
| Approval 失效/过期错误先提交再抛出 | `approvals.ts` 代码审阅 + `approvals.test.mjs` | 两事务结构与事务外 `throw check.error` 保留 |
| `decide` 审计与 `claim` 语义未变 | `approvals.test.mjs` | receipt `consumption` 为 `Claimed`（approve）/`Invalidated`（reject），`claim` 冲突返回 `APPROVAL_INVALIDATED` |
| Delivery `allowed_actions` 公式未变 | `projectDeliverySummary` 纯单测 + 快照测试 | 有 available artifact 仍优先 `['preview', 'save_as']` |
| Delivery 实际重试资格与展示差异未强行合并 | `delivery-policy.test.mjs` | `isRetryableFailedDelivery` 与 `projectDeliverySummary` 各自独立符合原公式 |
| 手动交付重试不改写历史 Execution `state` | `result-delivery.test.mjs` + `markDeliveryDelivered` 审阅 | `markDeliveryDelivered` 无 Finalizing 前置限制；手动重试后历史 execution `state` 仍为 `Failed` |
| `Unknown -> Cancelled` 命令 patch 未暗改 | `execution-transition-plan.test.mjs` 与 `TASK-01` 特征测试 | `planExecutionTransition` 生成的 `startCommand` 字段与基线一致 |
| 命令错误消息未变 | Grep `executions-repo.ts` | 仍含 `'Stale dispatch command'` 和 `'Stale task transition'` |
| 交付完成错误消息未变 | Grep `deliveries-repo.ts` | 仍含 `'Stale delivery turn'` 和 `'Stale delivery completion'` |

## 5. 执行回报模板（每个 Task 完成或专项交付时填写）

```markdown
### TASK-XX 执行回报
- 提交：<hash> <英文提交标题>
- 实际改动文件：<列表>
- 与设计/文档偏差：<无 / 说明原因与源码依据>
- 已运行检查及结果：
  - `pnpm build && node --test ...`：通过（X 个用例）
  - `pnpm check` / `pnpm check:boundaries`：通过
- 未验证项与风险：<例如桌面 e2e 受环境限制未跑>
```

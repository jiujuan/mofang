# TASK-03 `planExecutionTransition` 纯单测与 turn 条件显式入 Plan

> 所属专项：[Repository 状态机与业务规则修复](../README.md) · 所属阶段：Phase 1 Execution 与 Runtime Command · 状态：**待执行**

> 开始前请阅读共享规则：[§0 源码复核校准说明](../03-Repository-State-Rules-Task-Execution.md#0-源码复核校准说明执行前必读) · [§1 全局执行纪律与技术约束](../03-Repository-State-Rules-Task-Execution.md#1-全局执行纪律与技术约束) · [§2 依赖图与阶段门禁](../03-Repository-State-Rules-Task-Execution.md#2-task-依赖图与并行分组)

---

**元信息**
- 依赖：TASK-02｜提交：`refactor(platform-core): make execution turn guard explicit in plan`

**目标**
1. 补齐不依赖 SQLite 的 `planExecutionTransition` 全迁移矩阵单测。
2. 将 `executions-repo.ts:39-41` 硬编码的 `max(attempt_no)` 业务前提改为由 Plan 字段显式声明（SQL 子查询机制本身留在仓储，因为只有仓储知道 `executions` 表结构）。

**修改文件与步骤**
1. 修改 `packages/platform-core/src/execution/execution-repo.ts` 的 `ExecutionTransitionPlan`：在 `turnStatus` 上方/旁边增加 `turnOnlyLatestAttempt: boolean` 字段（注释：仅当计划声明更新最新 attempt 投影时才应用 max-attempt 条件）。
2. 修改 `packages/platform-core/src/execution/transition.ts`：返回对象中 `turnStatus: result` 旁加 `turnOnlyLatestAttempt: true`。
3. 修改 `packages/storage/src/sqlite/executions-repo.ts:38-41`：
   - `db.update(turns).set({ status: plan.turnStatus }).where(and(eq(turns.id, plan.turnId), plan.turnOnlyLatestAttempt ? sql\`${plan.attemptNo} = (select max(attempt_history.attempt_no) from executions attempt_history where attempt_history.turn_id = ${plan.turnId})\` : undefined)).run()`（Drizzle `and(...)` 会忽略 `undefined`）。
4. `packages/platform-core/package.json` 增加 `./execution/transition` 子路径导出。

**新增测试**：`tests/unit/execution-transition-plan.test.mjs`（零 SQLite）
- 构造符合 `TaskRecord` 全部字段（`task-repo.ts:26-66`）的工厂 `makeRecord(overrides)`，默认 `task.revision = 2`、`session.lastSequence = 5`、`execution.revision = 4`、`attemptNo = 1`、`turnId = 'turn-1'`、`start.phase` 可注入。
- 遍历 `executionStates`（来自 `@mofang/contracts/public` 或 `state-machine.js` 导出，当前长度 15）作为当前 `execution.state`，再遍历一组覆盖全部 `TaskTransition` 分支的 change 样本（`Preparing`、`Starting`（含 generation/timeoutMs）、`Queued`（含/不含 snapshot）、`Cancelled`、`Running`、`Interrupting`（3 种 reason）、`Unknown`、`Interrupted`、`TimedOut`、`Finalizing`（带 evidence）、`Succeeded`、`Failed`（分别带/不带 phase））。
- 对每个 `(from, change)`：
  - 若 `canTransitionExecution(from, change.state)` 为 `false`，断言 `planExecutionTransition` 抛 `'Invalid execution transition'`。
  - 若为 `true`，断言：`revision = task.revision + 1`、`session.lastSequence + 1`、`executionRevision = execution.revision + 1`、`turnOnlyLatestAttempt === true`、`turnStatus === taskResultForExecution(...)`、`releaseLease === !holdsSlots(state)`、`failurePhase` 默认值（`Failed` 未传 phase 时为 `'preparation'`）、`startCommand` 出现条件及 `phase/generation/sentAt` 公式、`environmentSnapshot` 仅在 `Queued` 带 snapshot 时出现、事件 `payloadJson` 三种分支一致。

**验证命令**
```bash
pnpm build && node --test tests/unit/execution-transition-plan.test.mjs tests/unit/state-machine.test.mjs
pnpm check:boundaries && pnpm typecheck
```

---

**导航**：[任务索引](./README.md) · [上一任务 TASK-02](./TASK-02-command-phase-module.md) · [下一任务 TASK-04](./TASK-04-evidence-transition-extraction.md) · [总览与全局规则](../03-Repository-State-Rules-Task-Execution.md)

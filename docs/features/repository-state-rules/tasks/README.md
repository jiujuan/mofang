# Repository 状态机与业务规则 Task 任务执行计划 · tasks

> 2026-12-25 · 基线提交 `645cb0b` · 状态：**全部待执行** · 来源：[03 Task 任务执行文档](../03-Repository-State-Rules-Task-Execution.md) 按序号拆分

本目录是 [03 Repository 状态机与业务规则 Task 任务执行文档](../03-Repository-State-Rules-Task-Execution.md) 的 Task 正文拆分结果：`TASK-00`～`TASK-18` 每个 Task 一个独立文件，包含完整的元信息、步骤、代码骨架、测试、验证命令与验收标准，可直接派发给开发者或执行 Agent。

## 1. 使用方式

1. **开始前必读**：先阅读 03 文档的共享规则——[§0 源码复核校准说明](../03-Repository-State-Rules-Task-Execution.md#0-源码复核校准说明执行前必读)、[§1 全局执行纪律与技术约束](../03-Repository-State-Rules-Task-Execution.md#1-全局执行纪律与技术约束)、[§2 依赖图与并行分组](../03-Repository-State-Rules-Task-Execution.md#2-task-依赖图与并行分组)。
2. **按序执行**：单人串行按 `TASK-00 → … → TASK-18` 推进即可（编号已按依赖拓扑排序）；多人并行按「可与哪些 Task 并行」列分组，注意 `packages/platform-core/package.json` 与 `src/dependencies.ts` 的追加型合并冲突。
3. **单 Task 工作法**：每个 Task 固定按「写/改测试 → 纯函数或端口 → 仓储实现 → 调用点 → 定向构建与测试 → `pnpm check`（或阶段门禁）→ `git diff` 审阅 → 提交」执行；每个 Task 一次英文 Conventional Commits 提交（提交信息见各 Task 元信息）。
4. **行为不变**：不得改变 `newId()`/`clock()` 调用顺序、事务同步性（事务回调内禁止 `await`）、公开契约/DTO/错误码与 `revision` 语义；冻结项见 [03 文档 §4 冻结项最终核对表](../03-Repository-State-Rules-Task-Execution.md#4-交付前冻结项最终核对表c-类与契约不变量)。
5. **测试命令**：测试解析构建产物 `dist`，改源码后先 `pnpm build` 再 `node --test tests/unit/<file>.test.mjs` 或 `node --test tests/integration/<file>.test.mjs`；全量门禁 `pnpm check`；最终核对 `pnpm api:export` 契约零 diff 与 `pnpm test:e2e:desktop`。
6. **完成回报**：使用 [03 文档 §5 执行回报模板](../03-Repository-State-Rules-Task-Execution.md#5-执行回报模板每个-task-完成或专项交付时填写) 记录提交号、改动文件、偏差、已运行检查与未验证风险。

## 2. Task 文件索引

| Task | 文件 | 所属阶段 | 前置依赖 | 可与哪些 Task 并行 | 主要改动面 |
|---|---|---|---|---|---|
| **TASK-00** 基线核对与全量检查 | [TASK-00-baseline-check.md](./TASK-00-baseline-check.md) | Phase 0 | 无 | 无（最先做） | 无代码改动 |
| **TASK-01** 行为特征测试冻结（只加测试，不改生产代码） | [TASK-01-behavior-baseline-tests.md](./TASK-01-behavior-baseline-tests.md) | Phase 0 | TASK-00 | 无 | 4 个集成测试文件（仅加测试） |
| **TASK-02** Command 阶段纯模块与 `transition.ts` 接入 | [TASK-02-command-phase-module.md](./TASK-02-command-phase-module.md) | Phase 1 | TASK-01 | TASK-06、TASK-07、TASK-09 | `execution/command-phase.ts` 等 |
| **TASK-03** `planExecutionTransition` 纯单测与 turn 条件显式入 Plan | [TASK-03-execution-transition-plan-tests.md](./TASK-03-execution-transition-plan-tests.md) | Phase 1 | TASK-02 | TASK-07、TASK-09 | `execution-repo.ts`、`executions-repo.ts`、单测 |
| **TASK-04** 证据 → 迁移纯映射抽取（`applyRun` 解耦 I/O） | [TASK-04-evidence-transition-extraction.md](./TASK-04-evidence-transition-extraction.md) | Phase 1 | TASK-02 | TASK-07、TASK-09 | `evidence-transition.ts`、`evidence-ingestion.ts` |
| **TASK-05** `markCommand` 强类型、`boolean` 返回与发送前命中检查 | [TASK-05-mark-command-cas.md](./TASK-05-mark-command-cas.md) | Phase 1 | TASK-03、TASK-04 | TASK-07、TASK-09、TASK-06 | `executions-repo.ts`、`reconciliation.ts`、`evidence-ingestion.ts` |
| **TASK-06** Lease 纯策略与续/释放条件更新收口 | [TASK-06-lease-policy-and-fencing.md](./TASK-06-lease-policy-and-fencing.md) | Phase 2 | TASK-01 | TASK-02～05、TASK-07、TASK-09 | `lease-policy.ts`、`lease.ts`、`leases-repo.ts` |
| **TASK-07** Approval 预检/提交守卫纯函数（保留两事务） | [TASK-07-approval-policy-pure-rules.md](./TASK-07-approval-policy-pure-rules.md) | Phase 3 | TASK-01 | TASK-02～06、TASK-09 | `governance/approval-policy.ts`、`approvals.ts` |
| **TASK-08** Approval 写端口 Plan 化与 `transitionPending` | [TASK-08-approval-write-plans.md](./TASK-08-approval-write-plans.md) | Phase 3 | TASK-07 | TASK-05、TASK-06、TASK-09、TASK-10 | `approval-repo.ts`、`approvals-repo.ts`、`tool-approval.ts` |
| **TASK-09** Delivery 基础纯策略与重试资格抽取 | [TASK-09-delivery-policy-helpers.md](./TASK-09-delivery-policy-helpers.md) | Phase 4 | TASK-01 | TASK-02～08 | `delivery-policy.ts`、`delivery-operations.ts` |
| **TASK-10** Delivery 摘要 `projectDeliverySummary` 与 raw 读模型 | [TASK-10-delivery-summary-projection.md](./TASK-10-delivery-summary-projection.md) | Phase 4 | TASK-09 | TASK-06、TASK-07、TASK-08 | `deliveries-repo.ts`（storage/core）、`delivery-policy.ts` |
| **TASK-11** 结果来源候选查询与 `selectDeliverySource` 纯函数 | [TASK-11-delivery-source-selection.md](./TASK-11-delivery-source-selection.md) | Phase 4 | TASK-09 | TASK-08、TASK-12 准备 | `deliveries-repo.ts`（storage/core）、`delivery-operations.ts` |
| **TASK-12** Delivery 写端口条件化、`turnPatch` 与验证计划 | [TASK-12-delivery-write-ports.md](./TASK-12-delivery-write-ports.md) | Phase 4 | TASK-10、TASK-11 | 无（同文件收口） | `deliveries-repo.ts`（storage/core）、`delivery-transition.ts`、`delivery-operations.ts` |
| **TASK-13** `planFinalizingTurn` 逐项判定纯函数化 | [TASK-13-finalizing-turn-planning.md](./TASK-13-finalizing-turn-planning.md) | Phase 4 | TASK-12 | 无 | `delivery-policy.ts`、`delivery-operations.ts` |
| **TASK-14** 初始 Task 聚合 `InitialTaskPlan` 移出仓储 | [TASK-14-initial-task-plan.md](./TASK-14-initial-task-plan.md) | Phase 5 | TASK-01（建议 Phase 3 后做） | TASK-16 | `task-repo.ts`、`turn-transition.ts`、`tasks-repo.ts`、`submit-task.ts` |
| **TASK-15** Retry 快照选择规则 `selectRetrySnapshots` 上移 | [TASK-15-retry-snapshot-selection.md](./TASK-15-retry-snapshot-selection.md) | Phase 5 | TASK-01 | TASK-14、TASK-16 | `task-policy.ts`、`executions-repo.ts`、`retry-task.ts` |
| **TASK-16** Tool Decision 合并规则纯函数化（保持 `save` upsert） | [TASK-16-tool-decision-rules.md](./TASK-16-tool-decision-rules.md) | Phase 5 | TASK-01 | TASK-14、TASK-15（若 TASK-08 已完成） | `tool-decision-outcome.ts`、`tool-approval.ts` |
| **TASK-17** 仓储纯度防回归守护与架构文档同步 | [TASK-17-storage-purity-guard.md](./TASK-17-storage-purity-guard.md) | Phase 6 | TASK-03～16 全部完成 | 无 | 新增守护单测、04/05 架构文档 |
| **TASK-18** 全量回归、契约核对与交付验收 | [TASK-18-final-verification.md](./TASK-18-final-verification.md) | Phase 6 | TASK-17 | 无 | 无代码改动（或修漏） |

## 3. 阶段门禁

- **Gate A（完成 TASK-01）**：基线特征测试全绿，生产代码 `git diff` 为空。
- **Gate B（完成 TASK-05）**：`pnpm check` 通过；Execution/Command 纯单测全绿；无文件环。
- **Gate C（完成 TASK-08）**：`pnpm check` 通过；Approval/Tool 执行集成测试全绿；仓储无审批原因字面量。
- **Gate D（完成 TASK-13）**：`pnpm check` 通过；Delivery 公开快照与重试测试全绿；仓储无交付推导逻辑。
- **Gate E（完成 TASK-18）**：`pnpm check` 全绿；[03 文档 §4 冻结项核对表](../03-Repository-State-Rules-Task-Execution.md#4-交付前冻结项最终核对表c-类与契约不变量) 全部打勾；契约样本零 diff。

## 4. 相关文档

- [专项总览 README](../README.md)
- [01 审计报告](../01-Repository-State-Rules-Audit.md)
- [02 修复方案](../02-Repository-State-Rules-Fix-Plan.md)
- [03 Task 任务执行文档（总览、共享规则、依赖图、冻结项、回报模板）](../03-Repository-State-Rules-Task-Execution.md)

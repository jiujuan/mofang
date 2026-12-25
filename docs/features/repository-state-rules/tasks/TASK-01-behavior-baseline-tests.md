# TASK-01 行为特征测试冻结（只加测试，不改生产代码）

> 所属专项：[Repository 状态机与业务规则修复](../README.md) · 所属阶段：Phase 0 基线与特征测试冻结 · 状态：**待执行**

> 开始前请阅读共享规则：[§0 源码复核校准说明](../03-Repository-State-Rules-Task-Execution.md#0-源码复核校准说明执行前必读) · [§1 全局执行纪律与技术约束](../03-Repository-State-Rules-Task-Execution.md#1-全局执行纪律与技术约束) · [§2 依赖图与阶段门禁](../03-Repository-State-Rules-Task-Execution.md#2-task-依赖图与并行分组)

---

**元信息**
- 依赖：TASK-00｜提交：`test: pin baseline behavior for repository rule refactor`

**目标与文件**
1. `tests/integration/local-storage.test.mjs`（文件内已有 `profile(t)` 夹具与 `storage.transaction` 用法）：
   - 新增用例 `approval lifecycle methods preserve current revision and field semantics`：通过既有 `submit`/种子数据或直接 SQL 插入 `Pending` 审批行（参考该文件已有 seed 方式），在事务内调用：
     - `tx.approvals.expire(now)`：断言返回数组含该行，`status === 'Expired'`、`revision` 不变、`decidedAt === null`、`decisionReason === null`。
     - `tx.approvals.expireOne(id, now)`：断言 `status === 'Expired'`、`decidedAt === now`、`decisionReason === 'approval_timed_out'`、`revision` 不变；重复调用返回 `undefined`。
     - `tx.approvals.cancelForExecution(execId, now)`：断言 `status === 'Cancelled'`、`decisionReason === 'execution_stopped'`、`decidedAt === now`、`revision` 不变。
     - `tx.approvals.invalidate(id, now, reason)`：断言返回行或 undefined，字段为 `Invalidated` + 传入 reason。
     - `tx.approvals.claim(...)`：首次返回 `'claimed'`，同 `approvalId` 第二次返回 `'unavailable'`。
   - 新增 `deliveries summary baseline` 用例：复用文件内种子 execution/turn/task/delivery item 的方法，覆盖 `item.status = 'pending'` 且 `execution.failurePhase = 'delivery'` 时 `errorCode` 分别为 `'candidate_persistence_failed'`、`'publish_failed'`、`'other_code'` 的 `tx.deliveries.itemsForExecution(executionId)` 输出快照（`status`、`reason_code`、`allowed_actions`），并覆盖「存在 available artifact 时 `allowed_actions` 为 `['preview', 'save_as']` 而非 `retry_delivery`」。
2. `tests/integration/approvals.test.mjs`：
   - 补公开路径断言：`approvals.decide` 哈希不匹配触发 `APPROVAL_INVALIDATED` 时，审批行变为 `Invalidated`、`revision` 仍为 `1`、审计存在 `outcome === 'Invalidated'` 且 `reason_code === 'approval_invalidated'`（可在测试后通过事务内 `tx.approvals.get(id)` 核对行状态）。
3. `tests/integration/execution-recovery.test.mjs`：
   - 在已有 `unknownTask('未开始即失联', { beforeRunning: true })` + `review('not_sent')` 附近补命令行快照断言（通过事务读取 `executions`/`commands` 或仓储 `diagnosticEvidence`）：先运行一次打印/查看当前真实 `phase/generation/sentAt` 值，再把该**当前真实值**写为断言（注释注明「锁定等价重构基线；C 类疑似缺陷见文档 01 EX-3，本测试不代表最终产品策略」）。
4. 不修改任何 `packages/` 文件。

**验证命令**
```bash
pnpm build && node --test tests/integration/local-storage.test.mjs tests/integration/approvals.test.mjs tests/integration/execution-recovery.test.mjs
```

**验收标准**
- 新测试在未改生产代码的情况下全部通过，精确刻画当前行为。

---

**导航**：[任务索引](./README.md) · [上一任务 TASK-00](./TASK-00-baseline-check.md) · [下一任务 TASK-02](./TASK-02-command-phase-module.md) · [总览与全局规则](../03-Repository-State-Rules-Task-Execution.md)

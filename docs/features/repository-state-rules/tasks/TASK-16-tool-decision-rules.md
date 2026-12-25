# TASK-16 Tool Decision 合并规则纯函数化（保持 `save` upsert）

> 所属专项：[Repository 状态机与业务规则修复](../README.md) · 所属阶段：Phase 5 初始聚合、重试快照与 Tool Decision · 状态：**待执行**

> 开始前请阅读共享规则：[§0 源码复核校准说明](../03-Repository-State-Rules-Task-Execution.md#0-源码复核校准说明执行前必读) · [§1 全局执行纪律与技术约束](../03-Repository-State-Rules-Task-Execution.md#1-全局执行纪律与技术约束) · [§2 依赖图与阶段门禁](../03-Repository-State-Rules-Task-Execution.md#2-task-依赖图与并行分组)

---

**元信息**
- 依赖：TASK-01（建议在 TASK-08 后执行，避免同改 `tool-approval.ts` 冲突）｜提交：`refactor(platform-core): extract tool decision record merge rules`

**源码场景核对（不可把不同场景合并成同一公式）**
1. `saveOutcome`（`tool-approval.ts:72-89`）：
   - `existing` 存在：`{ ...existing, decision: outcome.decision, reasonCode: outcome.reasonCode, approvalId: approval.id, updatedAt: now }`，保留 `existing.revision` 并返回该 revision。
   - `existing` 不存在：需要 `revision` 参数非 undefined 才插入；`createdAt: approval.requestedAt`；`approvalId: approval.id`。
2. `resolveOutcome`（`:121-128`）：`record.decision === 'pending_approval' && approval && approval.status !== 'Pending'` 时用 `outcomeFromApproval(approval)` 覆盖 `decision/reasonCode`、`approvalId: approval.id`、`updatedAt: now`，返回 `record.revision`。
3. `handleWorkerResult`（`:327-340`）：
   - `record` 存在：`{ ...record, decision: 'deny', reasonCode: result.reason_code, updatedAt: now }`——**不改写 `approvalId`**（保持 record 原值）！
   - `record` 不存在且有 `approval`：新建完整记录，`approvalId: approval.id`。

**修改文件**：`packages/platform-core/src/execution/tool-decision-outcome.ts`（已存在纯模块，无需新建文件或改 `package.json`）

在该文件中新增 **3 个职责明确的纯函数**（KISS，避免可选参数地狱；顶部 `import type { ToolDecisionRecord }` 从 `./execution-repo.js` 直接引，避免不必要的根 `dependencies.js` 类型边，原有导出签名不变）：
   - `updateToolDecisionOutcome(existing: ToolDecisionRecord, outcome: ToolRequestOutcome, approvalId: string, now: number): ToolDecisionRecord`（覆盖场景 1 existing 与场景 2）。
   - `buildToolDecisionRecord(base: { executionId: string; requestId: string; generation: string; commandId: string; revision: number; createdAt: number; approvalId: string | null }, outcome: ToolRequestOutcome, now: number): ToolDecisionRecord`（返回 `{ ...base, decision: outcome.decision, reasonCode: outcome.reasonCode, updatedAt: now }`；场景 1 新建传 `createdAt: approval.requestedAt`，`handleToolDenial` 传 `approvalId: null, createdAt: occurredAt`）。
   - `denyExistingToolDecision(existing: ToolDecisionRecord, reasonCode: ToolPolicyReasonCode, now: number): ToolDecisionRecord`（精确对应场景 3 `record` 分支：只改 `decision: 'deny', reasonCode, updatedAt`，保留原 `approvalId`）。

仓储侧：`toolDecisions.save` 的实现和端口签名**完全不改**（upsert 落库属于持久化职责，规则已由上面纯函数算好）。

**调用点替换（`tool-approval.ts`）**
- `saveOutcome`：existing 分支用 `updateToolDecisionOutcome`，新建分支（`revision !== undefined`）用 `buildToolDecisionRecord`。
- `resolveOutcome`：`record.decision === 'pending_approval'` 分支用 `updateToolDecisionOutcome`；`:138` 新建分支用 `buildToolDecisionRecord`。
- `handleWorkerResult`：`:328` 分支用 `denyExistingToolDecision`；`:332` 新建分支用 `buildToolDecisionRecord`。
- `handleToolDenial` 与 `handleToolRequest` 的新建 `save` 可用 `buildToolDecisionRecord` 收敛（确认 `createdAt/updatedAt/approvalId` 原值一致）。

**测试**
- 新建或复用现有 `tests/unit/` 中针对 `tool-decision-outcome` 的测试文件（先 Glob 查 `tests/unit/*tool*`；若无则新建 `tests/unit/tool-decision-outcome.test.mjs`，直接导入 `../../packages/platform-core/dist/execution/tool-decision-outcome.js` 或复用已导出的 `./execution/tool-decision-outcome` 子路径——`package.json` 第 35 行已有该导出）。
- 重点断言：`denyExistingToolDecision` **保留原 `approvalId`**，而 `updateToolDecisionOutcome` **更新 `approvalId` 为新传入值**；`revision` 均保持原行值不变。
- 跑 `tests/integration/tool-execution.test.mjs`、`approvals.test.mjs`、`pi-controlled-tools.test.mjs`（本机可跑时）。

---

**导航**：[任务索引](./README.md) · [上一任务 TASK-15](./TASK-15-retry-snapshot-selection.md) · [下一任务 TASK-17](./TASK-17-storage-purity-guard.md) · [总览与全局规则](../03-Repository-State-Rules-Task-Execution.md)

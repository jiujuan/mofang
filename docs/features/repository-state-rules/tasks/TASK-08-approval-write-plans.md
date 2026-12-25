# TASK-08 Approval 写端口 Plan 化与 `transitionPending`

> 所属专项：[Repository 状态机与业务规则修复](../README.md) · 所属阶段：Phase 3 Approval 通过条件与终态写入 · 状态：**待执行**

> 开始前请阅读共享规则：[§0 源码复核校准说明](../03-Repository-State-Rules-Task-Execution.md#0-源码复核校准说明执行前必读) · [§1 全局执行纪律与技术约束](../03-Repository-State-Rules-Task-Execution.md#1-全局执行纪律与技术约束) · [§2 依赖图与阶段门禁](../03-Repository-State-Rules-Task-Execution.md#2-task-依赖图与并行分组)

---

**元信息**
- 依赖：TASK-07｜提交：`refactor(storage): execute explicit approval transition plans`

**目标**：移除 `approvals-repo.ts` 中硬编码的 `'Expired'`、`'Cancelled'`、`'Invalidated'`、`'approval_timed_out'`、`'execution_stopped'` 赋值组合，把目标值和过滤条件集中到 Domain 计划生成函数中；同时给 `decide` SQL 补原子 `expiresAt` 条件。

**修改端口**：`packages/platform-core/src/governance/approval-repo.ts`

新增并导出两个接口（纯类型）：
```ts
export interface ApprovalDecisionWrite {
  readonly approvalId: string
  readonly expectedRevision: number
  readonly notExpiredAfter: number // SQL 断言 expiresAt > notExpiredAfter
  readonly patch: {
    readonly status: Extract<ApprovalStatus, 'Approved' | 'Rejected'>
    readonly decidedAt: number
    readonly decidedBy: string
    readonly decisionReason: string | null
  }
}

export type PendingApprovalFilter =
  | { readonly scope: 'expired_before'; readonly now: number }
  | { readonly scope: 'approval'; readonly approvalId: string }
  | { readonly scope: 'execution'; readonly executionId: string }

export interface PendingApprovalTransition {
  readonly filter: PendingApprovalFilter
  readonly patch: {
    readonly status: Extract<ApprovalStatus, 'Expired' | 'Cancelled' | 'Invalidated'>
    readonly decidedAt: number | null
    readonly decisionReason: string | null
  }
}
```
修改 `ApprovalRepo`：
- `decide(input: ApprovalDecisionWrite): ApprovalRecord | undefined`
- 用 `transitionPending(input: PendingApprovalTransition): ApprovalRecord[]` 替换原 `expire`、`expireOne`、`cancelForExecution`、`invalidate` 四个方法。
- `claim` **保持不变**（理由见 [03 文档 §0 第 3 条](../03-Repository-State-Rules-Task-Execution.md#0-源码复核校准说明执行前必读)）。

**在 `governance/approval-policy.ts` 追加 4 个纯计划工厂**
1. `planBulkApprovalExpiry(now: number): PendingApprovalTransition`
   - `{ filter: { scope: 'expired_before', now }, patch: { status: 'Expired', decidedAt: null, decisionReason: null } }`（精确复刻原 `expire`）。
2. `planSingleApprovalExpiry(approvalId: string, now: number): PendingApprovalTransition`
   - `{ filter: { scope: 'approval', approvalId }, patch: { status: 'Expired', decidedAt: now, decisionReason: 'approval_timed_out' } }`（精确复刻原 `expireOne`）。
3. `planApprovalCancellation(executionId: string, now: number): PendingApprovalTransition`
   - `{ filter: { scope: 'execution', executionId }, patch: { status: 'Cancelled', decidedAt: now, decisionReason: 'execution_stopped' } }`（精确复刻原 `cancelForExecution`，含 `decidedAt: now`）。
4. `planApprovalInvalidation(approvalId: string, now: number, reason: string): PendingApprovalTransition`
   - `{ filter: { scope: 'approval', approvalId }, patch: { status: 'Invalidated', decidedAt: now, decisionReason: reason } }`。

**修改 `dependencies.ts`**
- 在 `approval-repo.js` 对应的 `export type { ... }` 块中按字母序加入 `ApprovalDecisionWrite`、`PendingApprovalTransition`（先 Read 该文件找到现有块，不要改 `ApprovalRepo` 的导出）。

**修改 SQLite 实现**：`packages/storage/src/sqlite/approvals-repo.ts`
1. 顶部从 `drizzle-orm` 增加 `gt` 导入。
2. `decide(input)`：
   ```ts
   const row = database().update(approvals).set({
     status: input.patch.status, revision: sql`${approvals.revision} + 1`,
     decidedAt: input.patch.decidedAt, decidedBy: input.patch.decidedBy, decisionReason: input.patch.decisionReason,
   }).where(and(
     eq(approvals.id, input.approvalId), eq(approvals.revision, input.expectedRevision),
     eq(approvals.status, 'Pending'), gt(approvals.expiresAt, input.notExpiredAfter),
   )).returning().get()
   return row ? toApproval(row) : undefined
   ```
   注：`notExpiredAfter` 传第一事务预检通过的 `now`（当时已验证 `expiresAt > now`），因此正常路径 SQL 条件恒成立，不会把刚通过预检但第二事务执行时墙钟过期的审批误拒；同时 SQL 自身具备了对快照过期前提的原子复核。
3. `transitionPending(input)`：
   - 构造 `scopeCondition`：`expired_before` → `lte(approvals.expiresAt, input.filter.now)`；`approval` → `eq(approvals.id, input.filter.approvalId)`；`execution` → `eq(approvals.executionId, input.filter.executionId)`。
   - `db.update(approvals).set(input.patch).where(and(eq(approvals.status, 'Pending'), scopeCondition)).returning().all().map(toApproval)`。**不递增 `revision`**，不写任何默认 reason。

**更新全部生产调用点**
1. `packages/platform-core/src/application/approvals.ts`：
   - `Ready` 类型扩展带 `now: number`（TASK-07 已放入），`decide` 调用改为 `tx.approvals.decide({ approvalId: current.id, expectedRevision: input.expected_revision, notExpiredAfter: check.ready.now, patch: { status: ..., decidedAt: now, decidedBy: actor.actorId, decisionReason: decisionCode } })`（`reason` 字段映射为 `patch.decisionReason`）。
   - tx1 过期分支：`tx.approvals.transitionPending(planBulkApprovalExpiry(now))`（保留批量过期与审计）。
   - `invalidate` helper：用 `tx.approvals.transitionPending(planApprovalInvalidation(approvalId, clock(), reasonCode))[0]` 替代原 `tx.approvals.invalidate`，仅在拿到行时写审计。
2. `packages/platform-core/src/execution/tool-approval.ts`（导入 4 个 plan 工厂）：
   - `:295` → `tx.approvals.transitionPending(planSingleApprovalExpiry(approval.id, now))`
   - `:296` → `tx.approvals.transitionPending(planApprovalCancellation(approval.executionId, now))`
   - `:297` → `tx.approvals.transitionPending(planApprovalInvalidation(approval.id, now, result.reason_code))`
   - `:415`（`expireApprovals`）→ `select: (tx, now) => tx.approvals.transitionPending(planBulkApprovalExpiry(now))`
   - `:423`（`denyPendingApprovalsFor`）→ `select: (tx, now) => tx.approvals.transitionPending(planApprovalCancellation(executionId, now))`
   - `:434`（`invalidatePendingOnDisconnect`）→ `const record = tx.approvals.transitionPending(planApprovalInvalidation(approval.id, now, 'worker_disconnected'))[0]`（后续 `if (record) invalidated.push(record)` 原样保留）。
3. 全仓 Grep `approvals\.(expire|expireOne|cancelForExecution|invalidate)\(`，确认 `packages` 下 0 残留（`tests` 若引用旧端口，见下方测试同步）。

**测试同步**
- 将 `TASK-01` 在 `tests/integration/local-storage.test.mjs` 加的审批端口测试改为调用 `transitionPending`（4 个 planner 或内联等价 filter/patch），**断言返回数组、行状态、`decidedAt/decisionReason` 和 `revision` 不变的期望值一行不改**。这直接证明端口替换前后持久化结果一致。
- 跑 `approvals.test.mjs`、`tool-execution.test.mjs`、`local-storage.test.mjs`、并发/超时相关集成测试。

**验证命令**
```bash
pnpm build && node --test tests/unit/approval-domain-policy.test.mjs tests/integration/local-storage.test.mjs tests/integration/approvals.test.mjs tests/integration/tool-execution.test.mjs
pnpm check
```
通过后提交，完成 **Gate C**。

---

**导航**：[任务索引](./README.md) · [上一任务 TASK-07](./TASK-07-approval-policy-pure-rules.md) · [下一任务 TASK-09](./TASK-09-delivery-policy-helpers.md) · [总览与全局规则](../03-Repository-State-Rules-Task-Execution.md)

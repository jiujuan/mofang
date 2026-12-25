# TASK-07 Approval 预检/提交守卫纯函数（保留两事务）

> 所属专项：[Repository 状态机与业务规则修复](../README.md) · 所属阶段：Phase 3 Approval 通过条件与终态写入 · 状态：**待执行**

> 开始前请阅读共享规则：[§0 源码复核校准说明](../03-Repository-State-Rules-Task-Execution.md#0-源码复核校准说明执行前必读) · [§1 全局执行纪律与技术约束](../03-Repository-State-Rules-Task-Execution.md#1-全局执行纪律与技术约束) · [§2 依赖图与阶段门禁](../03-Repository-State-Rules-Task-Execution.md#2-task-依赖图与并行分组)

---

**元信息**
- 依赖：TASK-01｜提交：`refactor(platform-core): extract pure approval decision rules`

**新增文件**：`packages/platform-core/src/governance/approval-policy.ts`

允许的纯导入（无 DB、无 `dependencies.ts` 值引用）：
- `import { isLiveExecutionState } from '@mofang/contracts/public'`、`import type { ApprovalRisk } from '@mofang/contracts/public'`、`import type { ToolPolicySnapshot } from '@mofang/contracts/internal'`
- `import { PlatformError } from '../kernel/errors.js'`
- `import { authorizeApprovalDecision } from '../identity/approval-policy.js'`
- `import type { LocalActor } from '../identity/local-identity.js'`（若类型检查出现环，改用结构类型 `{ actorId: string; activeRole: LocalRole }` 替代 `LocalActor`，`authorizeApprovalDecision` 参数按结构传入）
- `import type { ApprovalRecord } from './approval-repo.js'`

**精确导出签名与返回契约**
1. `approvalBindingMatches(approval: Pick<ApprovalRecord, 'commandId' | 'generation'>, row: { start: { id: string; generation: string | null }; execution: { state: string } } | undefined): boolean`
   - 精确对应原 `:158-159` 的 `row.start.id/generation/isLiveExecutionState` 判断（不含 policy risk），供第一事务和第二事务共用。
2. `approvalRiskMatches(approval: Pick<ApprovalRecord, 'toolName' | 'riskLevel'>, policy: ToolPolicySnapshot | undefined): boolean`
   - `const binding = policy?.tools.find(t => t.tool_id === approval.toolName); return Boolean(binding && binding.risk_level === approval.riskLevel)`。
3. 将 actor 权限检查拆为前置纯函数 `authorizeApprovalPrecheckActor(input: { approval: ApprovalRecord; actor: LocalActor; review: boolean; decision: 'approve' | 'reject' }): PlatformError | undefined`（返回 `undefined` 表示通过；找不到行/非本人非 review 返回 `APPROVAL_NOT_ALLOWED`；捕获 `authorizeApprovalDecision` 抛出的 `PlatformError` 返回；不调用 `clock()`）。这样 application 可在它返回 `undefined` 后才按原 `:136` 位置执行 `const now = clock()`，权限失败时不消耗 `clock()`，与原代码完全一致。
4. `evaluateApprovalPrecheck(input: { approval: ApprovalRecord; actor: LocalActor; input: { decision: 'approve' | 'reject'; expectedRevision: number; argumentsHash: string }; now: number; row: Parameters<typeof approvalBindingMatches>[1]; policy: ToolPolicySnapshot | undefined }): ApprovalPrecheckResult`（调用前提：`authorizeApprovalPrecheckActor` 已通过；内部先判断 `!approval` 仅为防御性保留 `APPROVAL_NOT_ALLOWED`）。
   ```ts
   export type ApprovalPrecheckResult =
     | { kind: 'ready' }
     | { kind: 'throw'; error: PlatformError }
     | {
         kind: 'commit_and_reject'
         write:
           | { type: 'expire_bulk'; now: number } // 保留原 tx.approvals.expire(now) 批量过期行为！
           | { type: 'invalidate_one'; approvalId: string; now: number; reason: string } // reason = 'approval_invalidated'
         audit: { outcome: 'Expired' | 'Invalidated'; reasonCode: string }
         error: PlatformError
         settle: { id: string; decision: 'reject'; reason: 'approval_timed_out' | 'approval_invalidated' }
       }
   ```
   **判定顺序说明**：步骤 1～3（`!approval` → `APPROVAL_NOT_ALLOWED`；`requesterId`/`review` → `APPROVAL_NOT_ALLOWED`；`authorizeApprovalDecision` 抛出的 `PlatformError`）全部由上面的 `authorizeApprovalPrecheckActor` 负责，调用方在它返回 `undefined` 后才取 `clock()`。`evaluateApprovalPrecheck` 内部从步骤 4 继续，顺序必须与 `approvals.ts:137-165` 完全一致（不得调整先后）：
   4. `approval.status !== 'Pending'` → `throw` `APPROVAL_ALREADY_DECIDED`。
   5. `approval.expiresAt <= now` → `commit_and_reject`：`write: { type: 'expire_bulk', now }`、`audit: { outcome: 'Expired', reasonCode: 'approval_timed_out' }`、`error: new PlatformError('APPROVAL_EXPIRED')`、`settle.reason = 'approval_timed_out'`。
   6. `approval.argumentsHash !== input.argumentsHash` → `commit_and_reject`：`write: { type: 'invalidate_one', approvalId: approval.id, now, reason: 'approval_invalidated' }`、`audit: { outcome: 'Invalidated', reasonCode: 'approval_invalidated' }`、`error: new PlatformError('APPROVAL_INVALIDATED', [{ field: 'arguments_hash', code: 'changed' }])`、`settle.reason = 'approval_invalidated'`。
   7. `approval.revision !== input.expectedRevision` → `throw` `new PlatformError('REVISION_CONFLICT', [{ field: 'expected_revision', code: 'stale' }])`（**注意在 hash 之后**）。
   8. `!approvalBindingMatches(approval, row) || !approvalRiskMatches(approval, policy)` → `commit_and_reject` 同 6 的 invalidate，但 `error` 为不带 details 的 `new PlatformError('APPROVAL_INVALIDATED')`（与原 `:162` 区分！原 hash 分支 error 带 details，binding 分支不带 details）。
   9. 全部通过 → `{ kind: 'ready' }`。
5. `approvalCommitGuardPasses(current, input, row): boolean`（供第二事务 `acceptCommand` 回调内使用）：
   - 精确等于原 `:180-184`：`current && current.status === 'Pending' && current.revision === input.expectedRevision && current.argumentsHash === input.argumentsHash && approvalBindingMatches(current, row)`。失败时调用方仍抛原 `new PlatformError('APPROVAL_INVALIDATED')`（无 details）。
6. `planApprovalDecision(input: { decision: 'approve' | 'reject'; actorId: string; now: number; expectedRevision: number; approvalId: string })`：
   - 返回 `{ approvalId, expectedRevision, status: input.decision === 'approve' ? 'Approved' as const : 'Rejected' as const, decidedAt: input.now, decidedBy: input.actorId, reason: input.decision === 'approve' ? 'approval_granted' : 'approval_rejected', decisionCode: ... }`（其中 `decisionCode` 供审计与 receipt 复用，保证原字符串 `'approval_granted'/'approval_rejected'`）。

**修改 `application/approvals.ts`**
1. `invalidate` 辅助函数（`:63-66`）改为：`const updated = tx.approvals.invalidate(approvalId, clock(), reasonCode); if (updated) audit(...)`（本任务先保留 `invalidate` 方法名，`TASK-08` 再统一换端口）。正常 tx1 路径 `updated` 必有值，审计内容不变。
2. `check` 事务（`:126-166`）：
   - 保留事务与 `tx.identity.account()` 取 `actor`、`review` 计算、读取 `approval`、`tx.tasks.execution` 和 `loadToolPolicySnapshot` 的查询（`loadToolPolicySnapshot` 原位置在读行后调用；纯函数只接收算好的 `policy`）。
   - 按 §TASK-07 拆好的 actor 授权纯函数 → 原位置 `clock()` → `evaluateApprovalPrecheck` 调用执行；`kind: 'throw'` 时 `throw result.error`（在事务内 throw，无写入回滚无差别）；`kind: 'commit_and_reject'` 时在事务内执行对应 `expire`/`invalidate` 与 `audit`（invalidate 用原 helper 或等价条件审计），返回 `{ error: result.error, settle: { ...result.settle, actor } }`；`ready` 返回 `{ ready: { actor, approval, now } }`（多带一个 `now` 供 TASK-08 使用）。
   - 事务外 `if ('error' in check) { ... }` 块**一字不改**。
3. `result` 事务（`:173-207`）：
   - 保留外层 `transaction(tx => acceptCommand(tx.requests, ...))` 结构与全部参数。
   - 回调内把 `:180-184` 换成 `if (!approvalCommitGuardPasses(current, input, row)) throw new PlatformError('APPROVAL_INVALIDATED')`（注意 `current` 为 undefined 时原代码也在该分支抛 `APPROVAL_INVALIDATED`，纯函数参数类型用 `ApprovalRecord | undefined`）。
   - 保留 `:186-206` 的 `decisionCode`/`now`/`decide`/`claim`/`audit`/`receipt` 逻辑，可改用 `planApprovalDecision` 生成值，但 `clock()` 调用次数与位置不变。

**导出与测试**
- `package.json` 增加 `./governance/approval-policy`。
- 新增 `tests/unit/approval-domain-policy.test.mjs`：覆盖上述 9 步顺序的交叉优先级用例（例如「同时 hash 不同 + revision 不同 → 返回 hash 的 `APPROVAL_INVALIDATED` 失效计划」「同时 status 非 Pending + expiresAt 已过期 → `APPROVAL_ALREADY_DECIDED` 且不触发过期写入」「权限不足 + 已过期 → `APPROVAL_NOT_ALLOWED` 且 `clock` 未被调用」），以及 commit guard 与 patch 字段。

**验证命令**
```bash
pnpm build && node --test tests/unit/approval-domain-policy.test.mjs tests/integration/approvals.test.mjs tests/integration/tool-execution.test.mjs
pnpm check:boundaries && pnpm typecheck
```

---

**导航**：[任务索引](./README.md) · [上一任务 TASK-06](./TASK-06-lease-policy-and-fencing.md) · [下一任务 TASK-08](./TASK-08-approval-write-plans.md) · [总览与全局规则](../03-Repository-State-Rules-Task-Execution.md)

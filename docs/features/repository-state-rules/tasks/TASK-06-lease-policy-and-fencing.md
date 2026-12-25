# TASK-06 Lease 纯策略与续/释放条件更新收口

> 所属专项：[Repository 状态机与业务规则修复](../README.md) · 所属阶段：Phase 2 Lease 续租与释放规则 · 状态：**待执行**

> 开始前请阅读共享规则：[§0 源码复核校准说明](../03-Repository-State-Rules-Task-Execution.md#0-源码复核校准说明执行前必读) · [§1 全局执行纪律与技术约束](../03-Repository-State-Rules-Task-Execution.md#1-全局执行纪律与技术约束) · [§2 依赖图与阶段门禁](../03-Repository-State-Rules-Task-Execution.md#2-task-依赖图与并行分组)

---

**元信息**
- 依赖：TASK-01｜提交：`refactor(platform-core): centralize lease release and renewal policy`

**边界说明（不扩大改动面）**
- `LeasesRepo.acquire` 内部的 `freeSlot` 编号分配与唯一索引冲突回滚属于物理槽位分配算法（`leases-repo.ts:31-40,85-93`），且 `directory-admission.ts` 已经调用领域 `directorySlotBusy(tx.leases.directorySlots(...), ...)` 做前置准入。本任务**不重写 `acquire` 的事务内分配流程**，也不改 `activeDirectorySlots` 与 `acquireDirectoryHold` 的既有查询口径（后者差异已列为 C 类后续议题）。专注续租/释放资格规则与原子条件写。

**新增纯模块**：`packages/platform-core/src/execution/lease-policy.ts`
```ts
// Lease lifecycle eligibility rules shared by domain lease services (pure, no SQL).

import type { LeaseRecord } from './lease-repo.js'

// Expired-but-unreleased runtime leases remain renewable while the execution still holds slots;
// expiry-based slot release stays forbidden (see lease.ts reclaimOrphanedSlots comment).
export function canRenewLease(lease: LeaseRecord | undefined): lease is LeaseRecord {
  return lease !== undefined && lease.releasedAt === null
}

export function canReleaseLease(lease: LeaseRecord | undefined): lease is LeaseRecord {
  return lease !== undefined && lease.releasedAt === null
}
```

**端口调整**：`packages/platform-core/src/execution/lease-repo.ts`
- 保持可选参数以兼容 `tests/` 中现有的直接调用（如 `tx.leases.release(executionId, now)`）：
  - `renew(executionId: string, now: number, expiresAt: number, expectedEpoch?: number): boolean`
  - `release(executionId: string, now: number, expectedEpoch?: number): boolean`

**SQLite 实现修改**：`packages/storage/src/sqlite/leases-repo.ts`
1. `renew`：保留现有 `not like workspace-apply:%` 的存储类型映射，改为单条带条件 UPDATE（去掉先查 `live` 再按 `live.id` 更新）：
   - `WHERE execution_id = executionId AND released_at IS NULL AND (expectedEpoch === undefined ? true : epoch = expectedEpoch) AND workerId NOT LIKE 'workspace-apply:%'`，`.set({ heartbeatAt: now, expiresAt })`，返回 `.run().changes === 1`。
   - 使用 Drizzle `and(..., expectedEpoch === undefined ? undefined : eq(leases.epoch, expectedEpoch), ...)`。
2. `release`：
   - 改为单条 UPDATE 并 `.returning({ id: leases.id }).get()`：`WHERE execution_id = ? AND released_at IS NULL` + 可选 `epoch = expectedEpoch` + 非 apply 前缀，`set({ releasedAt: now })`。
   - 未拿到行立即 `return false`（不更新 `slotHolds`、不触发 `markDispatchWake`）。
   - 拿到行后按原逻辑更新 `slotHolds`（`leaseId = returned.id AND releasedAt IS NULL`）并调用 `markDispatchWake?.()`，返回 `true`。
3. `releaseDirectoryHold`：
   - 去掉前置 SELECT，改为 `UPDATE leases SET releasedAt = now WHERE id = ? AND released_at IS NULL RETURNING id`；无行返回 `false`；有行再更新对应 `slotHolds` 并 `markDispatchWake?.()`，返回 `true`。正常首次释放返回值与后续 `slotHolds` 状态与原来完全一致。

**修改领域入口**：`packages/platform-core/src/execution/lease.ts`
- 为支持窄化 `tx` 同时保持现有调用方兼容（`LocalTransaction` 结构兼容 `{ leases: LeasesRepo }`），将 `releaseSlots`/`renewSlots` 参数类型改为 `{ leases: LeasesRepo }`（本地 `import type { LeasesRepo } from './lease-repo.js'`，已有 re-export 处保留）。
- `renewSlots`：先 `const lease = tx.leases.current(executionId); if (!canRenewLease(lease)) return false`，再调 `tx.leases.renew(executionId, now, expiresAt, lease.epoch)`。同一事务 `BEGIN IMMEDIATE` 内刚读到的 `lease.epoch` 传入 UPDATE 条件，正常路径必命中且拒绝陈旧快照。
- `releaseSlots`：同理先 `tx.leases.current(executionId)` + `canReleaseLease`，再 `tx.leases.release(executionId, now, lease.epoch)`。
- `reclaimOrphanedSlots`：第 63 行改为 `tx.leases.release(lease.executionId, now, lease.epoch)`（遍历 `tx.leases.live()` 时手里已有精确 `lease.epoch`，直接做 epoch fencing，不额外 SELECT）。

**测试**
1. `package.json` 导出 `./execution/lease-policy`；新增 `tests/unit/lease-policy.test.mjs`：覆盖 `undefined`、`releasedAt !== null`、正常未释放租约，以及「已过期但 `releasedAt === null` 的租约 `canRenewLease` 仍为 true」的现状锁定。
2. 集成测试验证：
   - `tests/integration/dispatch-wakeup.test.mjs`、`execution-recovery.test.mjs`、`workspace-changes-apply.test.mjs`（覆盖 `application/workspace-changes.ts` 调用的 `releaseDirectoryHold`）全绿。
   - 在 `local-storage.test.mjs` 或 `dispatch-wakeup.test.mjs` 补一条：用旧 `epoch` 调 `tx.leases.release(executionId, now, staleEpoch)` 返回 `false` 且租约未释放；传正确 `epoch` 返回 `true`。

**验证命令**
```bash
pnpm build && node --test tests/unit/lease-policy.test.mjs tests/integration/dispatch-wakeup.test.mjs tests/integration/execution-recovery.test.mjs tests/integration/workspace-changes-apply.test.mjs
pnpm check:boundaries && pnpm typecheck
```

---

**导航**：[任务索引](./README.md) · [上一任务 TASK-05](./TASK-05-mark-command-cas.md) · [下一任务 TASK-07](./TASK-07-approval-policy-pure-rules.md) · [总览与全局规则](../03-Repository-State-Rules-Task-Execution.md)

# TASK-15 Retry 快照选择规则 `selectRetrySnapshots` 上移

> 所属专项：[Repository 状态机与业务规则修复](../README.md) · 所属阶段：Phase 5 初始聚合、重试快照与 Tool Decision · 状态：**待执行**

> 开始前请阅读共享规则：[§0 源码复核校准说明](../03-Repository-State-Rules-Task-Execution.md#0-源码复核校准说明执行前必读) · [§1 全局执行纪律与技术约束](../03-Repository-State-Rules-Task-Execution.md#1-全局执行纪律与技术约束) · [§2 依赖图与阶段门禁](../03-Repository-State-Rules-Task-Execution.md#2-task-依赖图与并行分组)

---

**元信息**
- 依赖：TASK-01｜提交：`refactor(tasks): move retry snapshot selection into domain policy`

**原行为公式（`executions-repo.ts:76-79`）**
仓储查询 `fixed` 已按 `kind asc, sequence asc` 排序；随后 `environment = 最后一个 environment 行`，保留条件为 `kind === 'environment' ? snapshot === environment : snapshot.sequence === 1`。返回数组顺序保持 `fixed` 中的相对顺序。

**修改步骤**
1. `packages/platform-core/src/tasks/task-policy.ts`（该文件已被 `package.json` 导出 `./tasks/task-policy`）新增纯函数（泛型不依赖仓储类型，零新 import）：
   ```ts
   export function selectRetrySnapshots<T extends { kind: string; sequence: number }>(snapshots: readonly T[]): T[] {
     const list = [...snapshots] // 若输入非 sort 由调用方保证；仓储已按 (kind, sequence) 排序
     const environment = list.filter(snapshot => snapshot.kind === 'environment').at(-1)
     return list.filter(snapshot =>
       snapshot.kind === 'environment' ? snapshot === environment : snapshot.sequence === 1)
   }
   ```
2. `packages/storage/src/sqlite/executions-repo.ts` 的 `retrySources`：删除 `environment`/`picked` 计算，`snapshots` 改为返回 `fixed.map(...)` 的**全部候选快照**（保持 `orderBy(asc(snapshots.kind), asc(snapshots.sequence))` 不变），`deliveries` 查询不变。端口签名 `{ snapshots: RetrySnapshotSource[]; deliveries: RetryDeliverySource[] }` 不变（返回项变多是原始读取语义，唯一调用方为 `retry-task.ts:91`）。
3. `packages/platform-core/src/application/retry-task.ts:91-93,125`：
   - `const sources = tx.executions.retrySources(row.execution.id)` 下一行加 `const retrySnapshots = selectRetrySnapshots(sources.snapshots)`。
   - `:92` 的 `kinds` 改为从 `retrySnapshots` 计算（缺失必需快照仍抛 `INTERNAL_ERROR`）。
   - `:125` `snapshots: retrySnapshots.map(...)`（`map` 里的 `id: newId()` 数量与顺序与原 `picked.map` 完全一致）。
   - `:105` `deliveries` 的 `newId()` 位置不动。

**测试**
- 在 `tests/unit/task-domain.test.mjs` 增加 `selectRetrySnapshots` 用例：多个 environment（sequence 1、2、5）只取 sequence 5 那一项（含对象引用相等断言）；spec/context/policy 只取 sequence 1；返回顺序与输入过滤顺序一致；缺某 kind 时返回子集由上层报缺失。
- 跑 `node --test tests/unit/task-domain.test.mjs` 与 `tests/integration/task-acceptance.test.mjs`（任务重试集成用例）及全量 retry 相关测试（Grep `retryTask` 或 `retry-task` 找到对应测试文件一并跑）。

---

**导航**：[任务索引](./README.md) · [上一任务 TASK-14](./TASK-14-initial-task-plan.md) · [下一任务 TASK-16](./TASK-16-tool-decision-rules.md) · [总览与全局规则](../03-Repository-State-Rules-Task-Execution.md)

# TASK-05 `markCommand` 强类型、`boolean` 返回与发送前命中检查

> 所属专项：[Repository 状态机与业务规则修复](../README.md) · 所属阶段：Phase 1 Execution 与 Runtime Command · 状态：**待执行**

> 开始前请阅读共享规则：[§0 源码复核校准说明](../03-Repository-State-Rules-Task-Execution.md#0-源码复核校准说明执行前必读) · [§1 全局执行纪律与技术约束](../03-Repository-State-Rules-Task-Execution.md#1-全局执行纪律与技术约束) · [§2 依赖图与阶段门禁](../03-Repository-State-Rules-Task-Execution.md#2-task-依赖图与并行分组)

---

**元信息**
- 依赖：TASK-03、TASK-04｜提交：`fix(platform-core): surface runtime command compare-and-swap conflicts`

**修改端口**：`packages/platform-core/src/execution/execution-repo.ts`
- 顶部 `import type { CommandPhase } from './command-phase.js'`（`command-phase.ts` 无本地 import，不成环）。
- 签名改为：
  `markCommand(id: string, phase: CommandPhase, previous: CommandPhase, sent?: { generation: string; now: number }): boolean`

**修改仓储实现**：`packages/storage/src/sqlite/executions-repo.ts:59-63`
```ts
markCommand(id, phase, previous, sent) {
  return database().update(commands).set({
    phase, ...(sent ? { generation: sent.generation, sentAt: sent.now } : {}),
  }).where(and(eq(commands.id, id), eq(commands.phase, previous))).run().changes === 1
}
```
（`set` 内容、`WHERE` 条件与字段值完全不变，只把结果改为返回命中布尔值。）

**修改全部 4 处生产调用点（已用 Grep 核实无其它生产调用点）**
1. `packages/platform-core/src/execution/evidence-ingestion.ts` 命令回复分支（原 `:211-222`）：
   - `findSource` 在前一个事务完成，写命令在下一个事务；若中间命令 phase 已变，`markCommand` 现在返回 `false`。
   - 将 `transaction` 回调返回 `marked` 布尔值：`const marked = transaction(({ executions }) => { executions.recordReceipt(...); return executions.markCommand(command.id, response.ok ? 'accepted' : 'rejected', 'sending') })`（`recordReceipt` 原样保留）。
   - 原 `if (!response.ok && command.phase === 'sending')` 改为 `if (!response.ok && command.phase === 'sending' && marked)`，避免命令已不在 `sending` 时还按旧快照报 `uncertain`。正常回复路径 `marked` 为 `true`，行为与原来完全一致。
2. `evidence-ingestion.ts` run finished 分支（原 `:334-336`）：传入 phase 处用 `parseCommandPhase(current.start.phase)`、`parseCommandPhase(interrupt.phase)` 包一下（值来自带 CHECK 的 `commands.phase` 列，不会抛错），显式赋值给局部变量或断言返回 `true`（同语句块前面刚在同一事务内读到 phase，必命中；建议 `if (!executions.markCommand(...)) throw new Error('Stale runtime command')` 以防御未来跨事务调用，正常路径不触发）。从 `./command-phase.js` 导入 `parseCommandPhase`。
3. `packages/platform-core/src/execution/reconciliation.ts:159`：
   ```ts
   const marked = tx.executions.markCommand(stop.id, 'sending', 'pending', { generation: peer.generation, now })
   if (!marked) continue
   planned.push({ ... }) // 原有 push 内容不动
   ```
   这样只有数据库真正置为 `sending` 的命令才会在事务后进入 `peer.send`。

**测试**
- 在 `tests/integration/local-storage.test.mjs` 或 `execution-recovery.test.mjs` 增加端口行为断言：
  - 对已知 `pending` interrupt 命令执行 `markCommand(id, 'sending', 'pending', { generation: 'g-1', now: 100 })` 返回 `true`，且行 `phase === 'sending'`、`generation === 'g-1'`、`sentAt === 100`。
  - 紧接着用旧 `previous: 'pending'` 再调一次返回 `false`，行仍为 `'sending'`，不触发错误抛出。
- 跑 `reconciliation` 相关集成测试（`execution-recovery.test.mjs`、`dispatch-wakeup.test.mjs`）确认正常 interrupt 下发链路不变。

**验证命令**
```bash
pnpm build && node --test tests/integration/local-storage.test.mjs tests/integration/execution-recovery.test.mjs tests/integration/dispatch-wakeup.test.mjs
pnpm check
```
通过后提交，完成 **Gate B**。

---

**导航**：[任务索引](./README.md) · [上一任务 TASK-04](./TASK-04-evidence-transition-extraction.md) · [下一任务 TASK-06](./TASK-06-lease-policy-and-fencing.md) · [总览与全局规则](../03-Repository-State-Rules-Task-Execution.md)

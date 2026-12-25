# TASK-02 Command 阶段纯模块与 `transition.ts` 接入

> 所属专项：[Repository 状态机与业务规则修复](../README.md) · 所属阶段：Phase 1 Execution 与 Runtime Command · 状态：**待执行**

> 开始前请阅读共享规则：[§0 源码复核校准说明](../03-Repository-State-Rules-Task-Execution.md#0-源码复核校准说明执行前必读) · [§1 全局执行纪律与技术约束](../03-Repository-State-Rules-Task-Execution.md#1-全局执行纪律与技术约束) · [§2 依赖图与阶段门禁](../03-Repository-State-Rules-Task-Execution.md#2-task-依赖图与并行分组)

---

**元信息**
- 依赖：TASK-01｜可并行：TASK-06、TASK-07、TASK-09｜提交：`refactor(platform-core): extract command phase taxonomy`

**新增文件**：`packages/platform-core/src/execution/command-phase.ts`

**文件内容规范（纯类型与常量，不 import 任何本地模块）**
```ts
// Command phase taxonomy and execution-to-start-command phase mapping shared by domain plans and ports.

export const commandPhases = [
  'pending', 'claimed', 'sending', 'accepted', 'uncertain', 'voided', 'rejected', 'settled',
] as const

export type CommandPhase = typeof commandPhases[number]

export function isCommandPhase(value: string): value is CommandPhase {
  return (commandPhases as readonly string[]).includes(value)
}

export function parseCommandPhase(value: string): CommandPhase {
  if (!isCommandPhase(value)) throw new Error('Unknown command phase')
  return value
}

// Mirrors the exact mapping previously local to execution/transition.ts.
export const executionStartCommandPhase = {
  Queued: 'pending', Preparing: 'claimed', Starting: 'sending', Cancelled: 'voided',
} as const
```
> 注意：本任务**不设计限制性的 `canTransitionCommandPhase` 门禁**。因为现有 `evidence-ingestion.ts:334-336` 在 run finished 时直接以 `current.start.phase` 调 `markCommand(..., 'settled', current.start.phase)`，相位来源取决于运行时读到的状态；本专项保持既有迁移兼容，不新增相位拦截规则。阶段合法性体现在 `expectedPhase` CAS 与领域计划上。

**修改文件**
1. `packages/platform-core/src/execution/transition.ts`：
   - 第 23 行 `const commandPhase = ...` 删除，改为 `import { executionStartCommandPhase } from './command-phase.js'`，第 50 行 `commandPhase[state as keyof typeof commandPhase]` 改为 `executionStartCommandPhase[state as keyof typeof executionStartCommandPhase]`。
2. `packages/platform-core/package.json`：`exports` 增加 `"./execution/command-phase"`（`types: "./dist/execution/command-phase.d.ts"`, `import: "./dist/execution/command-phase.js"`）。

**测试**：新增 `tests/unit/command-phase.test.mjs`
- 断言 `commandPhases` 与 `schema` CHECK 的 8 个值完全一致且长度 8。
- 断言 4 个 Execution 状态映射值与旧常量一致，其余键不存在。
- 断言 `parseCommandPhase` 对 8 个合法值原样返回，对 `'bogus'`、`''` 抛错；`isCommandPhase` 类型守卫正确。

**验证命令**
```bash
pnpm build && node --test tests/unit/command-phase.test.mjs tests/unit/state-machine.test.mjs
pnpm check:boundaries
```

---

**导航**：[任务索引](./README.md) · [上一任务 TASK-01](./TASK-01-behavior-baseline-tests.md) · [下一任务 TASK-03](./TASK-03-execution-transition-plan-tests.md) · [总览与全局规则](../03-Repository-State-Rules-Task-Execution.md)

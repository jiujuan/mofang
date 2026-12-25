# TASK-14 初始 Task 聚合 `InitialTaskPlan` 移出仓储

> 所属专项：[Repository 状态机与业务规则修复](../README.md) · 所属阶段：Phase 5 初始聚合、重试快照与 Tool Decision · 状态：**待执行**

> 开始前请阅读共享规则：[§0 源码复核校准说明](../03-Repository-State-Rules-Task-Execution.md#0-源码复核校准说明执行前必读) · [§1 全局执行纪律与技术约束](../03-Repository-State-Rules-Task-Execution.md#1-全局执行纪律与技术约束) · [§2 依赖图与阶段门禁](../03-Repository-State-Rules-Task-Execution.md#2-task-依赖图与并行分组)

---

**元信息**
- 依赖：TASK-01（建议排在 Phase 3/4 后串行执行）｜提交：`refactor(tasks): build initial task aggregate outside repository`

**防环硬约束（见 [03 文档 §1.3 第 5 条](../03-Repository-State-Rules-Task-Execution.md#13-防环与边界规则违反即-pnpm-checkboundaries-失败)）**
- `task-repo.ts` 当前**没有任何相对 import**，而 `event-repo.ts` 导入 `task-repo.ts` 的 `TaskRecord`。
- 所以 `InitialTaskPlan` 放在 `packages/platform-core/src/tasks/task-repo.ts`，其中 `event` 字段用**内联结构类型**声明（字段为 `id, sessionId, executionId, turnId, attemptNo, sequence, taskRevision, eventVersion, eventType, source, sourceKey, payloadJson, occurredAt, receivedAt`，全部与原 `NewEventRecord` 对应），**绝不 import `event-repo.ts`**。

**`InitialTaskPlan` 字段规范（精确对应 `tasks-repo.ts:116-149` 插入各表的实际列）**
在 `tasks/task-repo.ts` 定义并导出：
- `task`：`{ id, requestId, ownerId, workspaceId, agentVersionId, goal, instructions: string | null, diagnosticId, acceptedAt, updatedAt }`（可写成 `Pick<AcceptedTask, 'id'|'requestId'|'ownerId'|'workspaceId'|'agentVersionId'|'goal'|'instructions'|'diagnosticId'|'acceptedAt'> & { updatedAt: number }`）。
- `session`：`{ id: string; taskId: string; lastSequence: number; createdAt: number }`。
- `turn`：`{ id: string; taskId: string; sessionId: string; turnNo: number; requestId: string; status: 'pending'; createdAt: number }`。
- `message`：`{ id: string; sessionId: string; turnId: string; role: 'user'; sequence: number; createdAt: number; content: string }`（与原 insert 列集合一致，不写 `kind` 列让 schema 默认值生效）。
- `inputs`：`{ taskId: string; workspaceId: string; inputId: string; position: number; nameKey: string; sha256: string; turnId: string }[]`。
- `execution`：`{ id: string; taskId: string; sessionId: string; turnId: string; createdAt: number }`。
- `snapshots`：`{ id: string; kind: 'spec' | 'context' | 'policy' | 'environment'; schemaVersion: number; contentJson: string; digest: string; executionId: string; sequence: number; capturedAt: number }[]`。
- `deliveries`：`{ id: string; itemKey: string; required: boolean; ruleJson: string; taskId: string; executionId: string; minCount: number; maxCount: number }[]`。
- `event`：上述内联结构类型。
- `command`：`{ id: string; executionId: string; kind: 'start'; dedupeKey: 'initial'; payloadJson: string; createdAt: number }`。

修改 `TasksRepo`：
- `add(plan: InitialTaskPlan): void`（保留 `AcceptedTask` 接口不动，因为 `turn-repo.ts:74` 仍在用 `AcceptedTask['snapshots']`）。
- `dependencies.ts` 的 `task-repo.js` 导出列表加入 `InitialTaskPlan`（`task-repo.ts` 顶部已有 `import type { TaskFilterStatus, TaskView } ...`，新增 `import type { NewEventRecord }` 不需要——Plan 已内联；工厂函数文件可 import `NewEventRecord` 但返回给 `InitialTaskPlan` 时结构兼容）。

**Domain 纯函数放在现有 `packages/platform-core/src/tasks/turn-transition.ts`（不新建文件）**
- 新增纯函数 `initialUserMessageContent(goal: string, instructions: string | null): string`：`return instructions ? `${goal}\n${instructions}` : goal`。
- 新增 `planInitialTaskPlan(input: AcceptedTask): InitialTaskPlan`：
  - 从 `input` 取 `acceptedAt` 作为 `now`，按原仓储常量映射全部字段（`lastSequence: 1`、`turnNo: 1`、`status: 'pending'`、`role: 'user'`、`sequence: 1`、`content: initialUserMessageContent(input.goal, input.instructions)`、snapshot `schemaVersion ?? 1`/`sequence: 1`/`capturedAt: now`、delivery `minCount: 1, maxCount: 1`、事件 `attemptNo: 1, sequence: 1, taskRevision: 1, eventVersion: 1, eventType: 'task.accepted', source: 'platform', sourceKey: eventId, payloadJson: JSON.stringify({ execution_state: 'Queued' })`、command `kind: 'start', dedupeKey: 'initial', payloadJson: '{}'`）。
  - 纯函数内**不调用 `newId` 或 `clock`**。

**SQLite 实现替换**：`packages/storage/src/sqlite/tasks-repo.ts:116-149`
- 改为纯 insert 计划行：
  - `db.insert(tasks).values(plan.task).run()`
  - `db.insert(sessions).values(plan.session).run()`
  - `db.insert(turns).values(plan.turn).run()`
  - `db.insert(messages).values(plan.message).run()`
  - `if (plan.inputs.length) db.insert(turnInputs).values(plan.inputs).run()`
  - `db.insert(executions).values(plan.execution).run()`
  - `if (plan.snapshots.length) db.insert(snapshots).values(plan.snapshots).run()`（原代码无 length 判断直接 insert 空数组在 drizzle 是否有问题？原代码直接 `.values(fixedSnapshots.map(...)).run()`，调用方传 4 个快照恒非空；为与原行为完全一致可保持无条件 `.values(plan.snapshots).run()`）
  - `db.insert(deliveryItems).values(plan.deliveries).run()`
  - `db.insert(events).values(plan.event).run()`
  - `db.insert(commands).values(plan.command).run()`
  - 末尾保留 `markSessionEvent?.(plan.session.id)` 和 `markDispatchWake?.()`。
  - 确认 `tasks-repo.ts` 里 `snapshotsFor` 等无关函数未受影响，仓储文件不再出现 `'task.accepted'` 或 `` `${task.goal}` ``。

**调用方修改**：`packages/platform-core/src/application/submit-task.ts`（原 `:106-135`）

**极其关键的 `newId()` 顺序**：原 `tx.tasks.add({ ... commandId: newId(), snapshots: snapshotsFor(content), deliveries: deliveries.map(item => ({ id: newId(), ... })) })` 在 JS 对象字面量中按从左到右求值：`commandId` 1 次 `newId` → `snapshotsFor` 内 4 次 `newId`（spec、context、policy、environment 顺序，`task-acceptance.ts` 已核实内部调用 `newId()`）→ deliveries 每项 `newId`。拆成变量时必须严格按此顺序：
```ts
const message = {
  id: messageId, role: 'user' as const, sequence: 1, createdAt: now,
  content: initialUserMessageContent(input.goal, input.instructions ?? null),
}
// ... context / inputs / content 计算保持不动 ...
tx.requests.add({ ...原样不动... })

const commandId = newId()                                   // 顺序 1：对应原 commandId: newId()
const initialSnapshots = snapshotsFor(content)              // 顺序 2：内部 4 次 newId 顺序不变
const initialDeliveries = deliveries.map(item => ({         // 顺序 3：每项 newId
  id: newId(), itemKey: item.key, required: item.required, ruleJson: JSON.stringify(item),
}))
tx.tasks.add(planInitialTaskPlan({
  id: taskId, requestId, ownerId: actorId, workspaceId: input.workspace_id, agentVersionId: resolved.agent_version_id,
  goal: input.goal, instructions: input.instructions ?? null, diagnosticId, acceptedAt: now,
  sessionId, turnId, messageId, executionId, commandId, eventId,
  snapshots: initialSnapshots, deliveries: initialDeliveries, inputs,
}))
```
（`input.instructions` 在原 `tasks.add` 处传的是 `input.instructions ?? null`，与这里一致；`contextFor` 使用的 `message.content` 和插入 `messages` 表的 `content` 现在来自同一个 `initialUserMessageContent` 公式，字符串结果与原来完全相同。）

**测试**
1. 纯单测：在 `tests/unit/task-domain.test.mjs` 或新建 `tests/unit/task-initial-plan.test.mjs`（若引 `turn-transition` 可在 package.json 加导出，或直接测 `initialUserMessageContent`）断言 `instructions` 为 null、空串、多行文本时的 message 内容与快照/事件/command 字段。
2. 跑 `task-acceptance.test.mjs`、`task-context.test.mjs`、`local-storage.test.mjs`、`context.test.mjs`，确认依赖固定 ID 序列的断言全部原样通过。

**验证命令**
```bash
pnpm build && node --test tests/integration/task-acceptance.test.mjs tests/integration/task-context.test.mjs tests/integration/context.test.mjs tests/integration/local-storage.test.mjs
pnpm check
```

---

**导航**：[任务索引](./README.md) · [上一任务 TASK-13](./TASK-13-finalizing-turn-planning.md) · [下一任务 TASK-15](./TASK-15-retry-snapshot-selection.md) · [总览与全局规则](../03-Repository-State-Rules-Task-Execution.md)

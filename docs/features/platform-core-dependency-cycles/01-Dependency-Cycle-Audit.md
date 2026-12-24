# Platform Core 依赖环审计报告

> 2026-12-25 · 基线提交 `418ff9f` · 范围 `packages/platform-core/src`（108 个 `.ts` 文件） · 只读审计

本文是 [README](./README.md) 的审计正文，完整列出检查方法、全部文件级环（35 个）、领域级环和根因证据。修复步骤见 [02 拆环修复方案](./02-Cycle-Fix-Plan.md)。

## 1. 审计方法与口径

### 1.1 解析方式

- 用 TypeScript Compiler API（`ts.createSourceFile`）逐文件解析 AST，覆盖三类依赖边：
  - `import ... from '...'`：根据 `importClause.isTypeOnly` 与 `ImportSpecifier.isTypeOnly` 区分 `value` 与 `type`（混合命名导入只要有一个非 type 绑定即记为 value，符合 TS 擦除语义）。
  - `export ... from '...'`：区分 `export type` / 全 type 具名导出与含值的重导出。
  - 动态 `import()` 单独扫描（`platform-core/src` 内未发现影响环判定的动态导入）。
- 相对路径解析同时支持 `.js` → `.ts` 映射、`目录/index.ts` 映射；所有解析出的导入目标全部命中本地文件（0 个未解析的相对导入、0 个自环 import）。
- 文件级强连通分量（SCC）用 Tarjan 算法；简单环（elementary cycles）在 SCC 子图上穷举 DFS 并按旋转规范化去重，**未设数量截断**，35 条为精确全集。
- 领域级图把每个文件映射到 `src/` 下一级目录（`src/` 根文件归入 `(root)`），同样跑 SCC 与简单环统计。
- 额外扫描了已构建产物 `packages/platform-core/dist/` 下的 `.js` 文件 import/re-export 图，核对运行时产物是否存在环（注：`dist/` 有 112 个 `.js`，比 `src` 的 108 个 `.ts` 多，包含历史构建残留文件）。

### 1.2 为什么运行时无环、类型层有环

`tsconfig.base.json` 开启了 `"verbatimModuleSyntax": true` 与 `"isolatedModules": true`：

- 所有 `import type` / `export type` 在编译产物中被完全擦除，不会生成运行时的 `import` 语句。
- 因此本次发现的 35 个文件级环几乎全部（或关键环节）由 `import type` 构成，**不会在今天的 Electron / Node 运行时造成模块初始化顺序异常或 TDZ 报错**。
- 风险在于三点：
  1. **领域 value 图已成环（`execution ↔ tasks`）**：运行时模块图靠「边落在不同文件」勉强维持 DAG，任何一次顺手补一个 import 就可能闭合出真实的值依赖环。
  2. **重构脆弱性**：一旦开发者把某个 `import type` 误改为值导入（例如想在文件里直接调一个同模块的运行时校验函数），原有类型环会立刻升级为运行时环，且 `tsc` 不会报错（ESM 允许循环 import，只在访问未初始化绑定时报错）。
  3. **架构腐化信号**：类型层面的循环引用说明数据所有权和依赖方向已经混乱，IDE 跳转、`tsc` 类型实例化与后续拆包都会受影响；且直接违反 [05 目录架构设计](../../architecture/05-Platform-Core-Structure.md) §3.3、§4.2 的单向约定。

### 1.3 现有工具为什么没拦住

`tooling/boundaries/check.mjs` 当前对 `platform-core` 只检查 3 条规则：

- `platform-core-third-party`：只允许相对导入与 `@mofang` 包。
- `platform-core/domain-to-application`：领域目录不得导入 `application/`（当前 0 违规，`baseline.json` 已无此项）。
- `platform-core/kernel-boundary`：`kernel/` 不得导入领域或应用层（当前 0 违规）。

`checkBoundaries()` 逐文件调用 `inspect()`，不构建跨文件依赖图，因此不做任何 SCC / 环检测（`docs/architecture/04-Project-Structure.md` 已明确注明「未覆盖……依赖环」）。

## 2. 文件级：1 个 19 文件 SCC 与全部 35 个环

### 2.1 SCC 成员（19 个文件）

路径相对 `packages/platform-core/src/`：

```text
application/member-access.ts
application/upload-input.ts
context/context-repo.ts
delivery/deliveries-repo.ts
delivery/delivery-transition.ts
delivery/result-file-store.ts
dependencies.ts
events/event-repo.ts
execution/execution-repo.ts
execution/transition.ts
execution/workspace-change-files.ts
execution/workspace-provider.ts
governance/tool-catalog.ts
identity/local-identity.ts
tasks/task-overview.ts
tasks/task-policy.ts
tasks/task-repo.ts
tasks/task.ts
tasks/turn-repo.ts
```

### 2.2 SCC 内部全部依赖边（含行号与符号）

下表列出上述 19 个文件之间（且仅在它们之间）的全部 import / re-export 边。`type` 为纯类型边，编译后擦除；`value` 为运行时值导入边。

| 源文件（行号） | 目标文件 | 类型 | 导入符号 |
|---|---|---|---|
| `application/member-access.ts:2` | `dependencies.ts` | type | `LocalTransaction, ServiceDependencies` |
| `application/member-access.ts:5` | `identity/local-identity.ts` | value | `requireLocalActor`（另有 `type LocalSession`） |
| `application/member-access.ts:7` | `tasks/task-repo.ts` | type | `TaskRecord` |
| `application/upload-input.ts:6` | `dependencies.ts` | type | `ServiceDependencies` |
| `application/upload-input.ts:7` | `identity/local-identity.ts` | type | `LocalSession` |
| `application/upload-input.ts:14` | `application/member-access.ts` | value | `createMemberAccess` |
| `context/context-repo.ts:2` | `dependencies.ts` | type | `LocalTransaction` |
| `context/context-repo.ts:3` | `identity/local-identity.ts` | type | `LocalSession` |
| `context/context-repo.ts:4` | `tasks/turn-repo.ts` | type | `MessageRecord` |
| `delivery/deliveries-repo.ts:3` | `tasks/task-repo.ts` | type | `TaskRecord` |
| `delivery/deliveries-repo.ts:4` | `delivery/delivery-transition.ts` | type | `DeliveryCompletionPlan` |
| `delivery/delivery-transition.ts:3` | `dependencies.ts` | type | `LocalTransaction` |
| `delivery/delivery-transition.ts:4` | `events/event-repo.ts` | type | `NewEventRecord` |
| `delivery/delivery-transition.ts:5` | `delivery/deliveries-repo.ts` | type | `DeliveryCompletionSource` |
| `delivery/result-file-store.ts:3` | `delivery/deliveries-repo.ts` | type | `RegisteredResult, ResultFailure, ResultSource` |
| `dependencies.ts:11,65` | `governance/tool-catalog.ts` | type | `ToolCatalogRepo`（及 `ToolCatalogRecord, ToolStatus`） |
| `dependencies.ts:13,17,89` | `execution/execution-repo.ts` | type | `ToolDecisionsRepo, ExecutionsRepo`（及关联记录类型） |
| `dependencies.ts:15,81` | `tasks/task-repo.ts` | type | `TasksRepo`（及 `TaskRecord` 等） |
| `dependencies.ts:16,84` | `tasks/turn-repo.ts` | type | `TurnsRepo`（及 `AcceptedTurnInput` 等） |
| `dependencies.ts:18,96` | `events/event-repo.ts` | type | `EventRepo`（及 `NewEventRecord` 等） |
| `dependencies.ts:19,100` | `delivery/deliveries-repo.ts` | type | `DeliveriesRepo`（及关联类型） |
| `dependencies.ts:21,73,80` | `context/context-repo.ts` | type | `ContextRepo`（及关联类型） |
| `dependencies.ts:38` | `execution/workspace-provider.ts` | type | `ExecutionWorkspaceProvider` 等 20 个端口类型 |
| `dependencies.ts:53` | `execution/workspace-change-files.ts` | type | `WorkspaceChangeManifest` 等 12 个类型 |
| `dependencies.ts:93` | `execution/transition.ts` | type | `ExecutionTransitionPlan, TaskTransition` |
| `dependencies.ts:105` | `delivery/delivery-transition.ts` | type | `DeliveryCompletionInput, DeliveryCompletionPlan` |
| `dependencies.ts:108` | `delivery/result-file-store.ts` | type | `ResultFileSource, ResultFileStore, ResultPublishOutcome` |
| `dependencies.ts:112` | `application/upload-input.ts` | type | `InputObjectStore`（根层反向依赖 `application/`） |
| `events/event-repo.ts:2` | `tasks/task-repo.ts` | type | `TaskRecord` |
| `execution/execution-repo.ts:3` | `execution/transition.ts` | type | `ExecutionTransitionPlan` |
| `execution/transition.ts:4` | `dependencies.ts` | type | `LocalTransaction` |
| `execution/transition.ts:5` | `events/event-repo.ts` | type | `NewEventRecord` |
| `execution/transition.ts:6` | `tasks/task-repo.ts` | type | `TaskRecord` |
| `execution/transition.ts:7` | `tasks/task.ts` | **value** | `runtimeOutcomeForExecution, taskResultForExecution` |
| `execution/workspace-change-files.ts:3` | `execution/workspace-provider.ts` | type | `WorkspaceChangeSummary` |
| `execution/workspace-provider.ts:3` | `dependencies.ts` | type | `LocalTransaction` |
| `governance/tool-catalog.ts:3` | `dependencies.ts` | type | `LocalTransaction, ServiceDependencies` |
| `identity/local-identity.ts:2` | `dependencies.ts` | type | `LocalTransaction, ServiceDependencies` |
| `tasks/task-overview.ts:6` | `tasks/task-repo.ts` | type | `TaskQueryFilter` |
| `tasks/task-policy.ts:2` | `tasks/task-repo.ts` | type | `TaskRecord` |
| `tasks/task-repo.ts:3` | `execution/execution-repo.ts` | type | `ExecutionCommandRecord` |
| `tasks/task-repo.ts:4` | `tasks/task-overview.ts` | type | `TaskOverviewFilterTab` |
| `tasks/task-repo.ts:5` | `tasks/turn-repo.ts` | type | `AcceptedTurnInput` |
| `tasks/task.ts:2` | `tasks/task-repo.ts` | type | `TaskRecord` |
| `tasks/task.ts:3` | `tasks/task-policy.ts` | **value** | `allowedTaskActions` 等 11 个策略函数与 3 个类型 |
| `tasks/turn-repo.ts:2` | `events/event-repo.ts` | type | `NewEventRecord` |
| `tasks/turn-repo.ts:3` | `tasks/task-repo.ts` | type | `AcceptedTask` |

### 2.3 全部 35 个简单环（完整闭环清单）

下面每条路径的最后一个节点都有一条上表中的边指回链首节点（已闭合写全）。相对 `packages/platform-core/src/`。

```text
01. application/upload-input.ts → dependencies.ts → application/upload-input.ts
02. context/context-repo.ts → dependencies.ts → context/context-repo.ts
03. delivery/deliveries-repo.ts → delivery/delivery-transition.ts → delivery/deliveries-repo.ts
04. delivery/delivery-transition.ts → dependencies.ts → delivery/delivery-transition.ts
05. dependencies.ts → execution/transition.ts → dependencies.ts
06. dependencies.ts → execution/workspace-provider.ts → dependencies.ts
07. dependencies.ts → governance/tool-catalog.ts → dependencies.ts
08. tasks/task-overview.ts → tasks/task-repo.ts → tasks/task-overview.ts
09. tasks/task-repo.ts → tasks/turn-repo.ts → tasks/task-repo.ts
10. application/member-access.ts → dependencies.ts → application/upload-input.ts → application/member-access.ts
11. application/upload-input.ts → identity/local-identity.ts → dependencies.ts → application/upload-input.ts
12. context/context-repo.ts → identity/local-identity.ts → dependencies.ts → context/context-repo.ts
13. delivery/deliveries-repo.ts → delivery/delivery-transition.ts → dependencies.ts → delivery/deliveries-repo.ts
14. dependencies.ts → execution/execution-repo.ts → execution/transition.ts → dependencies.ts
15. dependencies.ts → execution/workspace-change-files.ts → execution/workspace-provider.ts → dependencies.ts
16. events/event-repo.ts → tasks/task-repo.ts → tasks/turn-repo.ts → events/event-repo.ts
17. execution/execution-repo.ts → execution/transition.ts → tasks/task-repo.ts → execution/execution-repo.ts
18. application/member-access.ts → identity/local-identity.ts → dependencies.ts → application/upload-input.ts → application/member-access.ts
19. delivery/deliveries-repo.ts → delivery/delivery-transition.ts → dependencies.ts → delivery/result-file-store.ts → delivery/deliveries-repo.ts
20. dependencies.ts → tasks/task-repo.ts → execution/execution-repo.ts → execution/transition.ts → dependencies.ts
21. events/event-repo.ts → tasks/task-repo.ts → execution/execution-repo.ts → execution/transition.ts → events/event-repo.ts
22. execution/execution-repo.ts → execution/transition.ts → tasks/task.ts → tasks/task-repo.ts → execution/execution-repo.ts
23. delivery/deliveries-repo.ts → tasks/task-repo.ts → execution/execution-repo.ts → execution/transition.ts → dependencies.ts → delivery/deliveries-repo.ts
24. dependencies.ts → events/event-repo.ts → tasks/task-repo.ts → execution/execution-repo.ts → execution/transition.ts → dependencies.ts
25. dependencies.ts → tasks/turn-repo.ts → tasks/task-repo.ts → execution/execution-repo.ts → execution/transition.ts → dependencies.ts
26. execution/execution-repo.ts → execution/transition.ts → tasks/task.ts → tasks/task-policy.ts → tasks/task-repo.ts → execution/execution-repo.ts
27. application/member-access.ts → tasks/task-repo.ts → execution/execution-repo.ts → execution/transition.ts → dependencies.ts → application/upload-input.ts → application/member-access.ts
28. context/context-repo.ts → tasks/turn-repo.ts → tasks/task-repo.ts → execution/execution-repo.ts → execution/transition.ts → dependencies.ts → context/context-repo.ts
29. delivery/deliveries-repo.ts → tasks/task-repo.ts → execution/execution-repo.ts → execution/transition.ts → dependencies.ts → delivery/delivery-transition.ts → delivery/deliveries-repo.ts
30. delivery/deliveries-repo.ts → tasks/task-repo.ts → execution/execution-repo.ts → execution/transition.ts → dependencies.ts → delivery/result-file-store.ts → delivery/deliveries-repo.ts
31. delivery/delivery-transition.ts → events/event-repo.ts → tasks/task-repo.ts → execution/execution-repo.ts → execution/transition.ts → dependencies.ts → delivery/delivery-transition.ts
32. dependencies.ts → tasks/turn-repo.ts → events/event-repo.ts → tasks/task-repo.ts → execution/execution-repo.ts → execution/transition.ts → dependencies.ts
33. context/context-repo.ts → tasks/turn-repo.ts → events/event-repo.ts → tasks/task-repo.ts → execution/execution-repo.ts → execution/transition.ts → dependencies.ts → context/context-repo.ts
34. delivery/deliveries-repo.ts → delivery/delivery-transition.ts → events/event-repo.ts → tasks/task-repo.ts → execution/execution-repo.ts → execution/transition.ts → dependencies.ts → delivery/deliveries-repo.ts
35. delivery/deliveries-repo.ts → delivery/delivery-transition.ts → events/event-repo.ts → tasks/task-repo.ts → execution/execution-repo.ts → execution/transition.ts → dependencies.ts → delivery/result-file-store.ts → delivery/deliveries-repo.ts
```

### 2.4 环的结构分解

- **不经过 `dependencies.ts` 的独立环：8 个** —— 编号 **03、08、09、16、17、21、22、26**。
  - 2 环（3 个）：03、08、09，全部是「Repo 接口文件导入了上层计划/过滤器/输入类型，而对方又导入 Repo 的记录类型」。
  - 3 环及以上（5 个）：16、17、21、22、26，核心是 `task-repo.ts` 与 `execution-repo.ts` 互导，以及 `transition.ts` 值导入 `tasks/task.ts` 后串到 `task-repo.ts` / `task-policy.ts`。
- **经过 `dependencies.ts` 的环：27 个** —— 其余全部。`dependencies.ts` 是超级枢纽：既向领域/应用文件提供 `LocalTransaction` / `ServiceDependencies` 和再导出类型，又反向导入这些领域模块的 Repo 类型和 `application/upload-input.ts` 的 `InputObjectStore`。

## 3. 领域（目录）级依赖环

### 3.1 纯 value 依赖：唯一环 `execution ↔ tasks`

目录级 value 图只有一个非平凡 SCC：`["execution", "tasks"]`，简单环也只有 1 个（二元环）。

**`execution → tasks`（3 条 value 导入边）：**

| 源文件（行号） | 目标文件 | value 导入符号 |
|---|---|---|
| `execution/scheduler.ts:11` | `tasks/task-view.ts` | `activeQueueWait`（在 `scheduler.ts:116` 排队循环中使用） |
| `execution/transition.ts:7` | `tasks/task.ts` | `taskResultForExecution`、`runtimeOutcomeForExecution`（`transition.ts:93-94`） |
| `execution/evidence-ingestion.ts:11` | `tasks/turn-transition.ts` | `recordAssistantMessage`（`evidence-ingestion.ts:322,327`） |

**`tasks → execution`（2 条 value 导入边）：**

| 源文件（行号） | 目标文件 | value 导入符号与用途 |
|---|---|---|
| `tasks/task-policy.ts:3-11` | `execution/state-machine.ts` | `isPendingConfirmationState, isRetryableExecutionState, isTerminalExecutionState, isUnsettledExecutionState` 及 `unsettledExecutionStates, pendingConfirmationStates, terminalExecutionStates, retryableExecutionStates`（判断与转导出） |
| `tasks/task-view.ts:8` | `execution/directory-admission.ts` | `directoryAdmissionBlocked, taskDirectoryAdmission`（仅在 `taskQueueWait` 中使用，`task-view.ts:46-48`） |

关键事实：

- `execution/state-machine.ts` 第 3～14 行的状态数组与谓词**全部是从 `@mofang/contracts/public` 再导出的**（本文件自己只新增了 `occupiedExecutionStates`、`transitionOrigins`、`canTransitionExecution`、`executionTransitionEvent`）。因此 `task-policy.ts` 直接依赖 contracts 即可拿到完全相同的符号。
- `taskQueueWait` 的所有调用方都在应用层：`application/submit-task.ts:160,190,212,234` 和 `application/workbench-overview.ts:29`。根入口 `index.ts` 并未导出 `taskQueueWait`。

### 3.2 含类型依赖：12 个目录组成 1 个大 SCC（191 个简单环）

非平凡 SCC 成员共 12 个目录：

```text
application, (root), agents, context, delivery, events,
execution, governance, identity, requests, tasks, workspaces
```

该 SCC 内共有 **191 个简单环**。分布是枢纽型扇出而非 191 个独立设计缺陷：根目录 `dependencies.ts` 引用几乎所有领域的 Repo 类型，25 个领域文件反向引用 `dependencies.ts`，再叠加 `application` 与 `dependencies.ts` 之间的 `InputObjectStore` 引用，形成大量路径组合。因此在方案里按「文件级 0 环 + 领域 value 单向」收敛后，这个 191 环的大 SCC 会随之消失，无需单独枚举处理。

### 3.3 跨领域直接导入私有文件的现状（背景问题）

文档 [05 §3.3](../../architecture/05-Platform-Core-Structure.md) 写的是「跨领域由应用层通过各领域的 `index.ts` 协调」，但目前除 `events/index.ts` 和 `kernel/index.ts` 外，各领域没有 `index.ts`。

按「非 `application/`、非 `kernel/`、非根目录的不同一级目录之间」的口径统计，直接 import 声明共 **46 处，分布在 29 个领域文件中**（含 value 与 type）：

```text
agents → governance (2)        agents → identity (2)         context → identity (2)
context → tasks (2)            delivery → events (1)         delivery → tasks (1)
events → tasks (4)             execution → context (6)       execution → events (2)
execution → governance (2)     execution → identity (4)      execution → tasks (10)
execution → workspaces (1)     governance → context (1)      governance → identity (1)
requests → identity (1)        tasks → events (1)            tasks → execution (4)
workspaces → context (1)
```

本次修复聚焦「消除环」，不为消灭所有跨领域私有导入而新建 10 套 `index.ts`（遵循 KISS，避免范围膨胀）。但第 3 步会把 `tasks → execution` 从 4 处降为 0。

## 4. 根因分析

### R1 · `dependencies.ts` 既是类型汇总入口又是基础类型定义文件，被领域层反向导入

- `dependencies.ts` 第 122～145 行定义 `LocalTransaction`（聚合 22 个领域 Repo 属性），第 147～155 行定义 `RunTransaction` 与 `ServiceDependencies`。
- 结果：**25 个领域文件**直接从它导入类型（违反 [05 §4.2](../../architecture/05-Platform-Core-Structure.md)「领域内部直接引用本领域的 Repo 类型，不经过汇总入口反向导入」）。其中不少只是用 `Pick<LocalTransaction, 'tools'>` 或只用 `tx` 的 1～3 个字段，却被迫引入整张 22-Repo 类型图。
- 同时第 112 行 `export type { InputObjectStore } from './application/upload-input.js'` 让根层依赖入口反向引用 `application/`；而 `upload-input.ts` 自己又导入 `dependencies.ts` 的 `ServiceDependencies`（2-环 #01）。`packages/storage/src/files/inputs.ts:7` 是 `InputObjectStore` 在 `/dependencies` 入口的唯一外部类型消费者。
- 简单把 `LocalTransaction` 搬到另一个文件**不能**解决问题（已用模拟验证）：只要定义 `LocalTransaction` 的模块仍需导入 `context-repo.ts`（为 `ContextRepo`）和 `tool-catalog.ts`（为 `ToolCatalogRepo`），而它们又反向导入 `LocalTransaction`，就会形成 `transaction.ts ⇄ context-repo.ts`、`transaction.ts ⇄ tool-catalog.ts` 新 2-环。**必须从消费端收窄 `tx` 参数类型，斩断领域对聚合事务类型的依赖。**

### R2 · 写入计划/过滤器类型定义在错误的模块，造成 Repo 与逻辑文件互导

- `delivery/deliveries-repo.ts` 定义 `DeliveriesRepo`，却在第 4 行导入 `delivery-transition.ts` 的 `DeliveryCompletionPlan` 作为 `completeDelivery(plan)` 入参（第 130 行）；而 `delivery-transition.ts:5` 又导入 `deliveries-repo.ts` 的 `DeliveryCompletionSource`。`DeliveryCompletionPlan` 本质是仓储写入 DTO，应与 `DeliveriesRepo` 放在一起。
- `execution/execution-repo.ts` 同理：第 3 行从 `transition.ts` 导入 `ExecutionTransitionPlan` 给 `ExecutionsRepo.change(plan)` 用；而 `transition.ts` 又引用 `task-repo.ts`（`TaskRecord`）与 `dependencies.ts`（`LocalTransaction`），把 `task-repo.ts` 也拉进环。
- `tasks/task-repo.ts` 自身聚合任务写入与过滤入参，却分别引用了 `task-overview.ts` 的 `TaskOverviewFilterTab`（第 4 行，仅用于 `TaskQueryFilter.tab`，第 14 行）和 `turn-repo.ts` 的 `AcceptedTurnInput`（第 5 行，用于 `AcceptedTask.inputs`，第 79 行）；而这两个文件又反过来导入 `task-repo.ts` 的类型。

### R3 · `tasks` 领域承担了跨域读组装，状态谓词经 `execution` 转手

- `tasks/task-policy.ts` 只需要执行状态分类谓词，但它们已经在 `@mofang/contracts/public` 中定义，转经 `execution/state-machine.ts` 导入凭空增加了一条 `tasks → execution` 领域边。
- `tasks/task-view.ts` 中的 `taskQueueWait` 同时组合了任务环境快照冷却（tasks）与目录名额占用判断（execution），属于典型的跨域读模型组装，放在 `tasks` 领域文件里迫使 `tasks` 值导入 `execution/directory-admission.ts`。

## 5. 仍然健康、本次不应改坏的部分

- 领域目录导入 `application/` 的数量为 **0**（AR-T07 成果，须保持）。
- `kernel/errors.ts` 不导入任何模块，`kernel/index.ts` 只再导出 `errors.ts`（边界干净）。
- `storage` 包对 `@mofang/platform-core/dependencies` 只使用 `import type`（AR-T08 已清零边界基线）。因此拆环时不能把 `storage` 的引用改到根入口 `@mofang/platform-core`（会违反 `check.mjs` 的包间允许清单 `storage: ['contracts/public', 'platform-core/dependencies']`）。
- 纯值依赖图当前无环，重构时必须保持文件级 value SCC 为 0，不能为了拆类型环引入新的运行时循环 import。

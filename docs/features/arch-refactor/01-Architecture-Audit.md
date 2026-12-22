# 架构审核：腐化点与证据

> 2026-12-19 · 审核稿 R1 · 基线 `45f9552` 加当日工作区 · [总览](./README.md) · [代码批注](./02-Code-Annotations.md) · [重构计划](./03-Refactor-Plan.md)

本文按七类信号列出架构腐化的位置、证据与影响。每条证据带口径标记：**✅** 审核时亲自读代码、检索或用探针核实；**◐** 子代理取证后抽样复核；**○** 静态推断，未实测。行号对应基线提交，之后的改动可能使其偏移，定位时以符号名为准。

> 现状回写（2026-12-22）：§6.1「角色能力矩阵」与 §6.2「角色切换只清查询缓存」「缓存重置是白名单式的」三项角色债已由 AR-T14 解决——前端矩阵从契约 `roleCapabilities` 单一派生，缓存改为默认清空、仅保留 `identity`/`platform` 的封闭策略，工作台子树按 `account_id:revision` 重挂载且账户级会话置于其上；`tests/unit/admin-navigation.test.mjs` 已断言一致性。本文保留审核时的历史取证，不改写基线结论。

## 1. 分层倒置：platform-core 与 storage

### 1.1 文档规定

- [目录设计](../../architecture/04-Project-Structure.md) §5.1.2：“应用编排直接调用领域能力，领域不反向依赖应用”。
- 同文 §2 与 §5.1.4：`packages/storage` “只需用 `import type` 引入 `@mofang/platform-core/dependencies` 中的接口”，禁止混入“业务状态迁移、页面 DTO 拼装和审批判断”。
- [平台核心结构](../../architecture/05-Platform-Core-Structure.md) §3.3、§4：`kernel/` 存放稳定的共享概念，不反向依赖应用层或具体领域。◐

### 1.2 领域层反向依赖应用层

`kernel/` 没有建立。全核心共用的错误类型 `PlatformError` 放在 `application/platform-error.ts`，12 个领域文件共 14 处导入应用层产物。✅

| 文件 | 导入 | 种类 |
|---|---|---|
| `identity/local-identity.ts:1` | `PlatformError` | 值 |
| `identity/approval-policy.ts:2` | `PlatformError` | 值 |
| `agents/pi-preset.ts:4` | `PlatformError` | 值 |
| `agents/codex-preset.ts:5` | `PlatformError` | 值 |
| `agents/agent-release.ts:8` | `PlatformError`、`PlatformFieldError` | 值与类型 |
| `context/context-builder.ts:2`、`context/context-repo.ts:5`、`context/context-snapshot.ts:5` | `PlatformError` | 值 |
| `delivery/result-delivery.ts:8` | `PlatformError` | 值 |
| `events/event-service.ts:4` | `PlatformError` | 值 |
| `execution/scheduler.ts:6` | `ModelAccessError`、`PiCatalog` | 值与类型 |
| `execution/scheduler.ts:7` | `PlatformError` | 值 |
| `execution/scheduler.ts:8`、`execution/execution-control.ts:9` | `WorkspaceDependencies` | 类型 |

其中最重的一处是 [scheduler.ts](../../../packages/platform-core/src/execution/scheduler.ts)：调度器属于领域层，却依赖应用层用例 `pi-catalog` 的错误类，并用 `error instanceof ModelAccessError` 决定是否进入冷却等待（29 至 33 行）。

影响：应用层与领域的单向依赖变成双向环，两层的边界只剩约定，没有工具约束（见 §4.3）。

### 1.3 领域之间互相引用，且存在环

对 `packages/platform-core/src` 的检索结果（只统计 `../领域/` 形式的导入，不含 `application/`）：✅

| 方向 | 处数 |
|---|---|
| execution 到 context | 6 |
| execution 到 tasks | 2 |
| tasks 到 execution | 2 |
| context 到 tasks | 2 |
| delivery 到 tasks | 2 |
| execution 到 identity、context 到 identity、agents 到 identity | 各 2 |
| tasks 到 events、workspaces 到 context、governance 到 identity、governance 到 context、execution 到 governance、events 到 tasks、delivery 到 identity、agents 到 governance、requests 到 identity | 各 1 |

tasks 与 execution 互相引用，形成环。除 `events/index.ts` 外没有领域入口，应用层经领域 `index.ts` 的导入只有 2 处，其余都直接导入领域的私有文件。

### 1.4 基础依赖类型层层继承

`WorkspaceDependencies` 定义在应用层（`application/workspaces.ts`），却被 `TaskAcceptanceDeps`、`TaskOperationsDeps`、`ExecutionReviewDeps`、`SchedulerDeps`、`ExecutionDependencies` 逐层继承；`TaskAcceptanceDeps` 还引用 `PiCatalog` 用例的返回类型。✅

`RunTransaction` 的“禁止返回 Promise”条件类型在 `dependencies.ts`、`task-acceptance.ts` 的 `forMember`、`accept-command.ts` 重复出现，`acceptStagedCommand` 不得不以类型断言桥接（`accept-command.ts:79-81`）。✅

### 1.5 辅助模块被重复实例化

`createTaskAcceptance(deps)` 在 6 个用例文件里各建一份：`submit-task.ts:40`、`continue-task.ts:14`、`retry-task.ts:17`、`execution-review.ts:33`、`task-context.ts:14`、`runtime-diagnostics.ts:38`。它提供的 `forMember`、`ownedSpace`、`ownedTask` 实际是共享的领域服务，应在组合根创建一次。✅

### 1.6 storage 以值导入状态机

[storage/sqlite/tasks-repo.ts:7-10](../../../packages/storage/src/sqlite/tasks-repo.ts) 从 `@mofang/platform-core/dependencies` 以值导入 `canTransitionExecution`、`executionTransitionEvent`、`holdsSlots`、`runtimeOutcomeForExecution`、`taskResultForExecution`、`unsettledExecutionStates`。storage 的其余 7 个文件都是 `import type`。✅

边界检查脚本对这个入口不区分值导入与类型导入，所以没有报错（见 §4.3）。

### 1.7 状态迁移写在存储适配器

同文件的 `change()`（551 至 609 行）做了这些事：✅

- 用 `canTransitionExecution` 校验迁移是否合法。
- 推导失败阶段默认值（`preparation`）、任务结果与运行结局。
- 维护“执行状态到命令阶段”的映射（`commandPhase`，37 行）。
- 决定何时释放租约、何时写环境快照。
- 组装状态变更事件的载荷（`Finalizing` 写结局，`Succeeded` 写交付项与产物）。

同文件其他位置还有同类规则：`markDeliveryDelivered`（504 至 541 行）判断“最新轮次的最新尝试才把任务结果置为已交付”；`acceptTurn` 与 `acceptRetry`（148 至 234 行）用比较并交换保证续聊与重跑的单胜者；`nextQueued`（542 至 550 行）用 `json_extract` 判断冷却是否结束；`recordAssistantMessage`（365 至 376 行）规定“每轮一个助手槽位”。

这些都是领域规则，按文档应归属 platform-core。

### 1.8 仓储拼装页面 DTO

同文件的 `events()`（415 至 427 行）用 `sessionEventSchema.parse` 拼出会话事件，`deliveries()`（492 至 503 行）用 `deliverySummarySchema.parse`，`sessionMessages()` 与 `timelineTurns()` 也直接返回成型的视图结构。✅ 文档把“页面 DTO 拼装”列为 storage 的禁止项。

### 1.9 TasksRepo 成为万能网关

`TasksRepo` 接口（`platform-core/src/tasks/task-repo.ts`）有 33 个方法。它的 SQLite 实现读写 6 个 schema 文件约 20 张表：`agentVersions`、`artifacts`、`deliveryAttempts`、`deliveryItems`、`events`、`commands`、`executions`、`leases`、`messages`、`receipts`、`reviews`、`runtimeSessionBindings`、`sessions`、`slotHolds`、`snapshots`、`turnInputs`、`turns`、`tasks`、`inputRefs`。同一个文件里还定义了第二个仓储 `createContextRepo`（613 至 712 行）。✅

platform-core 里对 `tx.tasks.*` 的调用近百处，execution、delivery、context 与 application 四个方向都经它读写。✅ `LocalTransaction` 名义上有 12 个仓储，实际的数据边界并不按领域归属划分。

### 1.10 影响

每加一条领域规则都要在应用层、领域层与存储适配器三处之间协调，且没有工具指出哪一层该放什么。v0.2.1.1 的首个任务继续往 `TasksRepo`、`LocalTransaction` 与租约仓储接口上加方法，这个趋势还在继续。

## 2. 装配与传输层

### 2.1 组合根是一个闭包函数

[embedded.ts](../../../apps/platform-host/src/embedded.ts) 的 `start()`（31 至 182 行）在一个闭包里完成全部装配：✅

- 打开存储并注册提交后钩子（35 至 43 行）。
- 本地身份（45 至 47 行）、基础服务（52 至 55 行）、平台与目录（56 至 60 行）。
- 执行控制（62 至 74 行）、任务（75 行）、交付（76 行）、输入（77 至 81 行）、工具（82 行）、审批（83 至 85 行）、票据（86 行）、分发（87 至 88 行）。
- 250 毫秒定时器：交付补提交、过期输入清理、执行 tick、关停判定（94 至 109 行）。
- 本地挑战与证明（119 至 142 行）、内置预置初始化（129 至 133 行）。
- Worker 端口握手与生命周期（152 至 180 行）。

模块顶层直接调用 `start()`（184 至 189 行），读取 `process.argv[2]`（32 行），使用 `__dirname`（35 行），并为取得 `MessagePortMain` 类型写了一行 `import type {} from 'electron'`（1 行）。

目录设计 §3.2 规划的 `compose.ts`、`config/`、`lifecycle/`、`transports/desktop/`、`transports/worker/` 都没有建立。后果是没有测试能加载它，测试只能各自重写装配（见 §5.4）。

### 2.2 位置参数与可选依赖充当特性开关

| 函数 | 位置 | 问题 |
|---|---|---|
| `createDesktopDispatch(platform, authorize, newId, catalog?, tasks?, executionEnabled, artifacts?, inputs?, tools?, approvals?)` | `desktop-dispatch.ts:54-63` | 9 个位置参数；调用处第 6 个实参裸传 `true`（`embedded.ts:87`） |
| `createHttpApp(routes?, taskRetry?, taskContext?, runtimeDiagnostics?, identity?, tools?, approvals?)` | `transports/http/index.ts:29-31` | 7 个位置可选参数，每接入一个领域多一个 |

“某个可选依赖存在与否”同时决定了操作是否注册，等价于把特性开关藏在参数列表里。✅

### 2.3 新增一个操作的触点

以 v0.2.2 接入“审批决定”为例，需要同步修改的位置：✅

| 序号 | 位置 | 性质 |
|---|---|---|
| 1 | `packages/contracts/src/public/<领域>.ts` | 操作契约、HTTP 映射、请求头 Schema |
| 2 | `packages/contracts/src/public/index.ts` | 出口 |
| 3 | `packages/platform-core/src/application/<用例>.ts` | 用例 |
| 4 | `packages/platform-core/src/index.ts` | 出口（134 行的桶文件） |
| 5 | `apps/platform-host/src/embedded.ts` | 装配，新服务时必改 |
| 6 | `apps/platform-host/src/desktop-dispatch.ts` | 注册与位置参数 |
| 7 | `apps/platform-host/src/transports/http/<领域>.ts` | 手写路由，含错误映射与错误响应样板 |
| 8 | `apps/platform-host/src/transports/http/index.ts` | 位置参数与注册 |
| 9 | `packages/client/src/index.ts` | `PlatformClient` 接口 |
| 10 | `apps/desktop/src/bridge/public-api.ts` | `desktopOperations` 白名单 |
| 11 | `apps/desktop/src/preload/index.ts` | 一行转发 |
| 12 | `apps/desktop/src/renderer/desktop-client.ts` | 一行 `unwrap` |
| 13 | `tests/fixtures/contracts/v1.json` | 样本 |
| 14 | `apps/desktop/src/main/index.ts:359-363` | 不可信窗口冒烟里硬编码的操作清单 |

第 11、12 两处有类型约束兜底（`DesktopBridge` 是映射类型，漏一项会编译失败），其余全靠人记。

### 2.4 HTTP 路由样板有 6 份

[transports/http](../../../apps/platform-host/src/transports/http) 下每个路由文件各自维护一套辅助代码：✅

| 文件 | `httpStatusByCode` 条数 | `sendError` | `requestIdOf` | `errorResponse` |
|---|---|---|---|---|
| `task-retry.ts:21-42` | 20 | 有 | 内联 | 内联 |
| `task-context.ts:19-30` | 6 | 有 | 无 | 无 |
| `runtime-diagnostics.ts:16-25` | 6 | 有 | 无 | 无 |
| `tools.ts:15-24` | 6 | 有 | 无 | 无 |
| `approvals.ts:23-38` | 14 | 有 | 有 | 有 |
| `identity.ts:19-30` | 10 | 有 | 有 | 有 |

公共契约现有 51 个错误码，6 张表各覆盖 6 至 14 个，其余靠 `?? 500` 兜底。v0.2.1.1 新增的 6 个目录相关错误码（`DIRECTORY_UNTRUSTED` 等）不在任何一张表里。✅

各路由的校验顺序也不一致：`approvals.ts` 的读取路由先判能力再解析会话，决定路由先解析请求头；`task-retry.ts` 多一步“路径与正文标识必须一致”的检查。

### 2.5 桌面与 HTTP 接线方式不同

桌面分发有一个通用的 `register()`（`desktop-dispatch.ts:33-52`），统一完成输入解析、幂等键存在性检查与出口校验；HTTP 没有对应物，每个路由手写。✅

HTTP 应用没有被组合根挂载，只被 OpenAPI 导出脚本和 4 个集成测试使用。✅ ADR-0001 要求的“两条传输复用相同用例”目前只在测试里成立。

### 2.6 错误兜底有两份，注释误导原因

`asPlatformError`（`desktop-dispatch.ts:24-31`）与 `asRoutePlatformError`（`transports/http/platform-error.ts:5-12`）实现相同。前者上方的注释把原因写成“源码 TS 与构建 JS 并存”，实测并不是，见 §5.2。✅

### 2.7 死注册表

[capabilities.ts](../../../packages/platform-core/src/identity/capabilities.ts) 的 `operationCapabilities`（32 至 71 行）声明了每个操作所需的能力，注释写着“应用层在每个事务内复核它”。但生产代码没有任何消费者，只有一个集成测试断言了其中一项；真实的能力检查是各用例里手写的字符串字面量（`requireLocalActor(..., 'workbench.use')` 这类）。✅ 两份来源会静默漂移。

### 2.8 文件对象存储长在宿主应用里

输入对象、暂存候选、成果文件与票据的实现都在 `apps/platform-host/src/`（`input-objects.ts`、`stage-candidate.ts`、`result-files.ts`、`artifact-tickets.ts`）；`packages/storage/src` 没有任何文件系统引用，只覆盖 SQLite。✅ 目录设计 §5.2 规划的 `storage/files/` 没有建立。

后果是文件规则无法经包入口复用，测试只能直接导入宿主应用的源码（见 §5.3）。

### 2.9 进程与路径耦合

- [processes.ts](../../../apps/desktop/src/main/processes.ts) 用 `app.getAppPath()/..` 定位兄弟包的构建产物（12 至 16 行），冒烟时再换一个替身 Worker 路径（81 行）。这类跨包路径对边界检查不可见。✅
- 监督是惰性的：宿主或 Worker 异常退出后只把连接标记为断开（54 至 57 行），要等下一次 `invoke` 才重建整条连接，包括新的宿主进程、重新认证和新的 Worker（160 至 172 行）。✅
- 构建脚本按当前目录的目录名决定产出宿主版还是 Worker 版（`tooling/build/embedded.mjs:7-8`）；复制迁移与资源时不清理目标目录。◐

## 3. 巨型模块与闭包内存状态

### 3.1 超过 280 行的源文件

| 文件 | 行数 | 混合的职责 |
|---|---|---|
| `packages/storage/src/sqlite/tasks-repo.ts` | 712 | 任务、轮次、执行、命令、回执、事件、消息、交付项、核查、上下文两个仓储 ✅ |
| `packages/platform-core/src/execution/execution-control.ts` | 703 | 见 §3.2 ✅ |
| `packages/runtime/src/adapters/codex/codex-execution.ts` | 506 | 引擎协议、生命周期、进度缓冲、工具拦截 ◐ |
| `packages/react-app/src/app/app.tsx` | 477 | 路由、角色切换编排、失效回调、搜索、停止控件 ◐ |
| `packages/platform-core/src/delivery/result-delivery.ts` | 421 | 交付裁决、文件读写、重传、预览 ◐ |
| `packages/runtime/src/adapters/pi-rpc/pi-execution.ts` | 387 | 同 Codex 适配器 ◐ |
| `packages/react-app/src/layouts/workbench-layout.tsx` | 382 | 响应式布局、宽度预算、偏好持久化、焦点管理 ◐ |
| `packages/react-app/src/features/task-detail/task-conversation.tsx` | 374 | 取数、流式装配、合成轮次、六个私有子组件 ◐ |
| `packages/runtime/src/runner/runtime-worker.ts` | 337 | 见 §3.3 ◐ |
| `packages/platform-core/src/tasks/task-repo.ts` | 326 | 33 个方法的仓储接口 ✅ |
| `packages/react-app/src/features/deliveries/delivery-panel.tsx` | 286 | 取数、五个命令流程、错误分类、缓存失效、两套渲染 ◐ |

### 3.2 execution-control.ts

一个闭包同时承担：✅

- **证据接入。** `receive()`（507 至 557 行）对每条消息依次尝试最多 5 个 Schema（进度、工具请求、工具事件、报告、应答）。
- **工具裁决。** `handleToolRequest`（258 至 354 行）校验身份三元组、重算参数摘要、读取策略快照、调用策略函数、创建审批；`handleToolEvent`（356 至 386 行）写入生命周期事件。
- **审批生命周期。** `settlePendingApproval`、`expireToolApprovals`、`denyPendingApprovalsFor`、`resolveApproval`（168 至 256 行、656 至 667 行）。
- **状态应用与交付暂存。** `applyRun`（397 至 487 行）在两个事务之间调用 `stage()` 写文件。
- **对账循环。** `schedule`、`inspect`、`tick`、`disconnect`（559 至 694 行）。
- **审计写入。** 系统发起的过期、取消、断连审计一律写 `role: 'Member'`（192、227、250 行）。

待处理状态只在内存：`pending`、`closing`、`lastInspection`、`toolOutcomes`、`pendingApprovals` 都是闭包变量（111 至 115 行）。宿主重启后 `pendingApprovals` 清空，数据库里的待审批记录靠到期检查收尾；`toolOutcomes` 清空后，已放行请求的生命周期事件会被丢弃（359 至 361 行），重传的工具请求会重新裁决（262 至 270 行的缓存不再命中）。

它的依赖类型 `ExecutionDependencies` 继承应用层的 `WorkspaceDependencies`（28 至 34 行），见 §1.4。

### 3.3 Worker 与适配器

`runtime-worker.ts` 在一个闭包里承担 11 项职责：适配器注册、运行簿记、报告发布、进度转发、工具请求代理与超时、工具事件转发、启动门控、回执、中断、关停与退出确认、探针转发。◐ 其中 `runs`（273 行）与 `receipts`（326 行）只增不删，`started` 只在启动失败时删除（269 行），而 Worker 是长驻进程，每条运行记录保留最终证据（含最多 1 兆字节的候选文本）。✅ 内存随任务数增长。○

两个适配器各有一份引擎中立的生命周期代码。◐

| 代码块 | Codex 位置 | Pi 位置 | 逐行相同 |
|---|---|---|---|
| `takeUtf8` | 49 至 60 行 | 45 至 56 行 | 12 比 12 |
| `flushProgress` | 126 至 143 行 | 90 至 107 行 | 18 比 18 |
| `done` 尾部（错误映射、退出分类、清理、诊断） | 432 至 465 行 | 317 至 349 行 | 28 比 33 |
| `interrupt()` 与 `close()` | 467 至 490 行 | 351 至 370 行 | 18 比 24 |
| 适配器工厂 | 493 至 506 行 | 373 至 387 行 | 11 比 15 |

取消、超时与退出的每一次修复都要做两遍。同样的重复还出现在引擎模块里：JSONL 解码、RPC 客户端、环境变量清洗、可信路径检查在 `rpc-client.ts`、`codex-app-server.mjs`、`pi-probe-rpc.mjs` 之间各有一到两份，Pi 协议一共有三个 RPC 客户端实现。◐

## 4. 约束工具跟不上

### 4.1 仓库内没有 CI

`.github` 下只有一个本地扩展的残留目录，仓库里没有其他 CI 配置。✅ `pnpm check` 与 `pnpm test:e2e:desktop` 全靠人工执行，而 [AGENTS.md](../../../AGENTS.md) §4 的验证要求没有任何自动门禁。

实施 AR-T01 时的实测印证了这一点：`pnpm test:e2e:desktop` 在 `main` 上自 2026-12-17 起一直失败，原因是冒烟期望没有跟上界面与预置的改动（12 月 17 日侧栏加入任务搜索框，之后加入内置 Codex 预置、文档卡片与右栏查看），期间没有人发现。

### 4.2 ESLint 只有 18 行

[eslint.config.mjs](../../../eslint.config.mjs) 只启用了两套 recommended 配置加两条规则，未安装 `eslint-plugin-react-hooks`，6 千多行 React 代码的 hooks 规则不受检。✅ 架构约束全部压在一个 65 行的自定义脚本上。

### 4.3 边界检查的盲区

[check.mjs](../../../tooling/boundaries/check.mjs) 做对了包级方向、相对路径越界与契约分层，但有以下盲区：

- **只扫描 ts 与 tsx**（26 行）。`packages/runtime/src` 下 4 个 `.mjs` 共 839 行不在扫描范围内。✅
- **不检查包内结构。** 领域层反向依赖应用层、storage 值导入、前端 feature 之间的环，都看不到。✅
- **不区分值导入与类型导入。** ✅
- **只识别 `import`、`export ... from`、`import type` 与字面量 `import()`。** `require()`、`createRequire` 等不检查。◐
- **不检查别名与导出条件。** `@/` 别名无人使用却仍然配置着。◐
- **检查器自身没有测试。** ◐

### 4.4 未被类型检查的引擎代码

| 文件 | 行数 | 内容 |
|---|---|---|
| `packages/runtime/src/adapters/codex/codex-app-server.mjs` | 364 | Codex 进程启动、JSONL 协议、环境变量清洗 |
| `packages/runtime/src/adapters/pi-rpc/pi-probe-rpc.mjs` | 333 | Pi 进程启动、RPC 客户端、私有目录与配置写入 |
| `packages/runtime/src/adapters/pi-rpc/magpie-discovery.mjs` | 94 | 网关发现 |
| `packages/runtime/src/engines.generated.mjs` | 48 | 生成物 |

这些是风险最高的代码（启动进程、构造环境变量、判定可信路径），却既不被类型检查也不被边界扫描。runtime 的 `tsconfig.json` 开了 `allowJs` 而没有 `checkJs`。✅

### 4.5 任务图与编译选项

- `turbo.json` 只定义了构建类任务，测试、lint、类型检查没有任务依赖图与缓存；“测试前先构建”只靠根脚本里的命令串联。◐
- 各 `tsconfig` 没有启用 `noUnusedLocals`、`noUnusedParameters`、`erasableSyntaxOnly`。◐

## 5. 测试侵入生产

### 5.1 冒烟代码随正式包发布

`task-smoke.ts`（414 行）、`workbench-smoke.ts`（374 行）、`task-smoke-gateway.ts`（63 行）共 851 行位于 `apps/desktop/src/main/`，另在 `main/index.ts` 内有约 200 行冒烟逻辑（207 至 370 行的四个检查函数，以及 145 至 204 行的分支）。✅

| 开关 | 位置 | 是否以 `!app.isPackaged` 为前置 |
|---|---|---|
| `--mofang-smoke` | `main/index.ts:18` | 否 |
| `--mofang-smoke-profile=<绝对路径>`，重定向用户数据目录 | `main/index.ts:372-383`，`app.setPath` 在 381 行 | 否 |
| `--mofang-smoke-workbench`，附加调试器并注入输入 | `main/index.ts:56`、`148` | 否 |
| `--smoke-no-dispatch`，经 Main 传给宿主 | `processes.ts:31`、`embedded.ts:61` | 否 |
| `--mofang-smoke-tasks` 与 `-reopen` | `main/index.ts:19-20` | 是 |

`terminateHostForSmoke` 挂在生产的宿主服务对象上（`processes.ts:151`）。生产构建把冒烟替身 Worker（`smoke-worker.ts`）也作为产物之一。✅

目录设计 §8.1 称桌面端到端测试位于 `tests/e2e/desktop/`，该目录不存在；实际的驱动是 `apps/desktop/smoke.mjs`，且 `pnpm check` 不包含它。✅

### 5.2 模块双载与为它加的生产兜底

集成测试同时使用两条导入路线：按相对路径导入各包的 `dist/*.mjs`，以及直接导入应用的 `.ts` 源码（Node 的类型剥离）。探针结果：✅

| 启动时的工作目录写法 | 包说明符解析到 | 相对路径解析到 | 是否同一个模块 |
|---|---|---|---|
| `D:\codeproject\JS\mofang` | `file:///D:/codeproject/JS/mofang/packages/platform-core/dist/index.js` | 同左 | 是 |
| `D:\CODEPROJECT\js\MoFang` | `file:///D:/codeproject/JS/mofang/...` | `file:///D:/CODEPROJECT/js/MoFang/...` | 否 |

包说明符经过包管理器创建的目录联接，会被解析成磁盘上的规范路径；相对路径只是字符串拼接。在路径大小写与磁盘不一致的终端里（Windows 与默认的 macOS 都常见），同一份文件被加载两份，所有模块级的类与单例都出现两个副本，`instanceof` 随之失效。生产构建是单一模块图，不受影响。

`desktop-dispatch.ts:130` 与 `transports/http/platform-error.ts:1` 的按形状识别兜底就是为这个测试环境问题加进生产代码的，注释还把原因写错了。✅

### 5.3 测试直接导入应用源码

测试目录不是工作区包，没有包入口可用，于是：✅

| 被导入的应用源码 | 处数 |
|---|---|
| `apps/platform-host/src/desktop-dispatch.ts` | 12 |
| `apps/platform-host/src/stage-candidate.ts` | 5 |
| `apps/platform-host/src/input-objects.ts` | 3 |
| `apps/platform-host/src/artifact-tickets.ts` | 1 |
| `apps/desktop/src/` 下的渲染端适配器、`trusted-frame.ts`、`local-credential.ts`、`input-upload.ts`、`host-rpc.ts` | 各 1 |

这带来两个隐患：被导入的源文件不能有运行时的相对导入（类型剥离不重写 `.js` 说明符），也没有任何东西强制这一点；`embedded.ts` 因为在顶层调用 `start()`、依赖 `process.argv` 与 `__dirname`，没有任何测试能加载它。✅ 另有两个测试各自复制了一份 `registerHooks` 解析钩子来桥接 `.js` 到 `.ts`。◐

### 5.4 没有共享的测试夹具

15 个集成测试文件各自定义 `fixture(t)` 或 `setup(t)`，重写 `embedded.ts` 的装配，约 2,430 行位于各文件第一个 `test()` 之前，占集成测试代码的 23%。◐

| 重复出现的片段 | 文件数 | 次数 |
|---|---|---|
| `openStorage(` | 19 | 37 |
| `new Database(`，直接取 SQL 句柄 | 18 | 19 |
| `createLocalIdentity(` | 17 | 18 |
| `verify: () => true` | 17 | 17 |
| `publicKey: 'P'.repeat(60)` | 16 | 16 |
| 迁移目录的 URL | 16 | 16 |
| `createPlatform(` 与 `createTaskOperations(` | 12 | 12 |
| 假的 Worker 对端 | 8 | 13 |
| 可变的假时钟 | 9 | 9 |

复制件之间已经漂移。`tests/integration/approvals.test.mjs:50` 写的是 `isCurrent: () => peer === peer`，一个恒真式，过期连接的保护永远不触发；另外 5 份直接写 `isCurrent: () => true`。前者 ✅，后者 ◐。

其他：

- 迁移数量与表数量被硬编码在两个测试里，每加一条迁移都要改。◐
- 三个测试从 `apps/platform-host/dist/migrations` 取迁移，其余从源码目录取。◐
- `tests/fixtures/runtime/**` 是 406 行可执行的假引擎，而文档把这个目录描述为“脱敏样例”；其中的假网关还导入了生产的探针模块，并不是独立替身。◐

### 5.5 构建残留

复制步骤不清理目标目录，已经留下孤儿迁移文件：`apps/desktop/.resources/platform-host/migrations/0002_nervous_jack_murdock.sql` 与 `apps/platform-host/dist/migrations/0011_pink_rictor.sql` 都不在迁移日志里。✅ 迁移器只按日志执行，它们不会被应用，但容易在排查时误导。

## 6. 重复的真相源已开始漂移

这一组最值得重视，因为每一项都已经是事实上的不一致。

### 6.1 总表

| 规则 | 来源 A | 来源 B | 后果 | 口径 |
|---|---|---|---|---|
| 附件数量上限 | 公共契约 32（`tasks.ts:32,51`、`workspaces.ts:258,269,271`） | 宿主默认 4（`input-ref.ts:11`），组合根未下发（`embedded.ts:77-81`） | 界面放行到第 32 个，平台第 5 个就拒绝 | ✅ |
| 审批截止时间 | Worker 120 秒自判（`runtime-worker.ts:74,147`） | 宿主另一个 120 秒（`execution-control.ts:60`） | 协议没有共享字段，见 §6.3 | ✅ |
| 执行超时 | 发布配置允许到 24 小时（`agent-release.ts:10`） | 适配器固定 300 秒（`pi-execution.ts:68`、`codex-execution.ts:103`） | 超过 5 分钟的发布版落入 `Unknown` 而非 `TimedOut` | ✅ |
| 失败阶段标签 | `failurePhaseSchema` | 前端 4 个文件各一份 | 新增 `workspace` 阶段时手改 4 处 | ✅ |
| 角色能力矩阵 | `capabilities.ts:13-21` | 前端 `capability-matrix.ts:50-56`，测试里还有第三份 | `approval.review` 一行表述相反 | ✅ |
| 操作所需能力 | `operationCapabilities` | 各用例里的字面量 | 注册表无人消费 | ✅ |
| Markdown 判定 | 契约要求扩展名与媒体类型同时满足（`artifact-access.ts:36-40`） | 界面用“或”（`markdown-artifact.ts:13`） | 同名异类文件会进入文档卡片 | ✅ |
| 错误码到 HTTP 状态 | 6 张局部表 | 契约 51 个码 | 未覆盖的码落到 500 | ✅ |
| 策略快照解析 | 同一段 `JSON.parse(...) as { tool_policy?: unknown }` | `scheduler.ts:115`、`execution-control.ts:83`、`approvals.ts:41` 各一份 | 改一处漏两处 | ✅ |
| 执行状态字面量 | 契约已导出分类函数 | `['Starting', 'Running']` 在 `execution-control.ts` 3 处、`approvals.ts` 2 处手写 | 新增状态时静默漏判 | ✅ |
| 迁移命名 | 文档要求文件名含责任模块 | `0012` 至 `0014` 是 drizzle 随机名 | 约定失效 | ✅ |
| 引擎路由列表 | `tooling/config/engines.toml` 9 条 | Pi 预置 7 条、冒烟 7 条、替身 Worker 3 条 | 新增路由后各处不一致 | ◐ |

### 6.2 前端的重复

文档规划的 `react-app/src/state/` 没有建立。◐

- **查询键在 5 处定义**，另有 2 处用字符串字面量或位置匹配复述。
- **角色切换只清查询缓存。** 组件内的流式内容、选中任务、草稿、未决意图、命令状态都不清。
- **缓存重置是白名单式的。** `role-cache.ts:9-21` 逐个列出要清理的查询根，新增的查询根不在表里就会跨角色保留；表里的 `approvals`、`audit` 两项又没有任何查询在用。✅
- **“响应丢失先核对”的流程被手写了 5 遍**（提交、续聊、重跑、任务命令、空间编辑），各自维护在途标志与“发送中、结果未知、失败”状态；交付重传用的是另一种策略，直接换请求标识重发，不先核对。◐
- **界面重新推导服务端已经给出的结论。** 取消按钮文案按 `execution_state` 自行判断，文件操作资格按可用性与状态自行推导，而服务端已经返回 `allowed_actions` 与 `action_blockers`。◐
- **`PlatformClient` 的 33 个方法里有 8 个前端从未调用。** ◐
- **没有全局错误边界**，只有管理区有一个。◐

### 6.3 运行时协议上的重复

- **审批截止时间有两个独立时钟。** Worker 从发出请求时起计时，到期自行回 `deny`；宿主从收到请求时起计时。决策若落在两个到期点之间，宿主会记下“已批准、已领取”并审计 `approval_granted`，而引擎实际收到的是拒绝；`resolveApproval` 的返回值在三处调用点都被忽略。时钟与忽略返回值 ✅，窗口大小 ○。
- **Worker 侧的拒绝不进时间线与审计。** 超时、停止、参数非法与默认拒绝由 Worker 直接发出，只有宿主的裁决会写成 `tool.*` 事件。◐
- **镜像的超时常量。** 安装 15 秒、停止 5 秒加 1.5 秒、关停 6.5 秒对 8.5 秒、检查 2 秒等，在运行时与平台两侧各写一份，协议里不携带。◐
- **模型失败分类管线不可达。** 适配器只产生 3 种失败码，从不产出分类管线需要的 `gateway_http` 证据；`recordAccessFailure` 与 `recordVerifiedAccess`（`pi-catalog.ts:294,307`）没有调用方。限流冷却路径在生产中走不到。✅
- **起始计划携带 Worker 不读取的身份元数据。** `turnContextViewSchema` 的快照含 `actor_id`、`instance_id`、`workspace_id`、`auth_version`、`security_epoch` 与授权块（`task-snapshots.ts:64-72`、`87-98`），运行时只读消息与当前消息标识。Schema ✅，读取方 ◐。
- **租约不在通道校验内。** Worker 没有心跳，租约只由宿主自己的 tick 续期；通道身份是“持有端口加一个关联标签”，在 `execution-control.ts` 里约 10 处手工复核。续期 ✅，复核处数 ◐。
- **协议版本只有字面量。** 每个信封都带 `version: 1`，但没有任何代码读取它来做协商；所有对象都是严格对象，任何增量变更都会让两端同时失效。◐

## 7. 文档与实现脱节

- 架构文档 01 至 08 多处仍以最初的工作包为“现状”（只有 `getStatus`、一条迁移、只有健康检查）；实际已有 30 多个操作与 15 条迁移。◐
- WAL、忙等待与检查点：技术架构 §5.1 与技术选型 §5.2 把它们列为“建议验证、按实际负载验证”的事项，代码目前只设置并核实了 `foreign_keys`（`storage/sqlite/index.ts:30-45`）。这不是文档与实现矛盾，而是一项尚未执行的验证：读操作也走立即事务（同文件 79 行），流式增量每条都开一个同步写事务（`execution-control.ts:489-505`）。事务 ✅，性能影响 ○。
- API 架构称有 57 个目标操作，其表格实列 61 个。◐
- 同任务重跑：审核、平台与 API 三份文档写明首版不做，API 架构的操作表里又定义了 `tasks.retry`；实现已经落地，桌面分发注册了 `retryTaskOperation`。文档 ◐，实现 ✅。
- 本地 HTTP 在技术架构、API 架构、技术选型与 ADR-0001 里写明默认不开，架构文档 09 的 P5 又要在 platform-host 上开回环 HTTP。◐
- ADR-0004 停留在 R1，与架构文档 09 的 R2 在串行语义与 `workspace` 失败阶段上矛盾。◐
- `WaitingApproval`、`Recovering`、`NeedsAttention` 三个状态的迁移来源为空（`state-machine.ts:26,28,30`）。✅
- 死代码：模型失败分类的两个记录函数；前端的 8 个未用客户端方法；未使用的依赖 `class-variance-authority`；无人引用的 `@/` 别名。前一项 ✅，其余 ◐。

## 8. 语义与安全边界的补充观察

这一节超出结构问题，记录审核中看到的设计现状。除标注外均为 ◐。

- **Pi 已放开受控工具，Codex 仍无工具执行。** Pi 以 `--tools read,bash` 启动并注入前置闸门（`pi-probe-rpc.ts`、`pi-tool-guard-source.ts`），真实 Pi 1.10 用例验证宿主拒绝时工具未执行；Codex 仍以 `approvalPolicy: 'never'` 与只读沙箱启动（`codex-execution.ts:394`）。✅ 工具目录、策略与审批栈现由 Pi 原生工具真实驱动。
- **Pi 的拦截已前移到工具执行前。** 通过 `tool_call` 扩展 + RPC `extension_ui_request/response` 同步等待宿主裁决；`tool_execution_*` 仅承担已放行调用的生命周期上报。
- **Codex 中不触发审批请求的工具项不产生平台记录。** 在 `approvalPolicy: 'never'` 下真实 Codex 是否还会发出审批请求，以及审批请求的真实载荷形状，都没有仓库内的证据；适配器对载荷的解析只对着测试替身验证过。
- **符号链接事实由 Worker 自证。** 宿主的策略信任 Worker 报告的符号链接列表，宿主自己只检查控制字符，看不到执行根目录。
- **一次性只在审批记录上有保证。** 同一 `request_id` 重传会重放缓存的 `allow`，领取记录不在发送前复核；`tool_decision` 是发后不管的，没有回执。
- **沙箱只有环境变量与临时目录隔离。** 架构文档 09 自己也写明这不足以支撑目录可写。

## 9. 未验证项

- 所有运行时表现均未实测：300 秒上限、审批窗口大小、附件上限的实际提示、Markdown 判定的实际表现、流式写入的性能影响。
- Codex 在 `approvalPolicy: 'never'` 下的审批请求与真实载荷。
- 是否存在仓库之外的 CI。
- 模块双载在符号链接或 `--preserve-symlinks` 下的表现。
- 打包产物能否通过打包版冒烟：本地打包输出里只有 `app.asar`，而冒烟脚本要求的子进程资源不在其中。◐

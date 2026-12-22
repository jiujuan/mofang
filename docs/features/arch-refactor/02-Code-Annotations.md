# 代码批注

> 2026-12-19 · 审核稿 R1 · 基线 `45f9552` 加当日工作区 · [总览](./README.md) · [架构审核](./01-Architecture-Audit.md) · [重构计划](./03-Refactor-Plan.md)

本文把审核中定位到行的结论集中列出。§1 是 15 条需要优先处理的批注，§2 是其他行级问题索引。行号对应基线提交，之后的改动可能使其偏移，定位时以符号名为准。

> 现状回写（2026-12-22）：§3 中 `react-app/src/lib/role-cache.ts`（白名单式缓存重置）与 `features/admin/capability-matrix.ts`（`approval.review` 表述相反）两项已由 AR-T14 解决。缓存策略现位于 `react-app/src/state/role-cache.ts`（默认清空、仅保留 `identity`/`platform`），能力矩阵改为从契约 `roleCapabilities` 单一派生，并由 `tests/unit/admin-navigation.test.mjs` 断言与服务端能力表、单用户审批口径一致。

## 1. 批注索引

优先级：P1 为已造成不一致或正在被在途工作放大，建议本轮处理；P2 为结构性债务，下一两个迭代内偿还。

| 编号 | 优先级 | 位置 | 标题 | 对应任务 |
|---|---|---|---|---|
| A01 | P1 | `platform-core/execution/scheduler.ts:6-8` | 领域层反向依赖应用层 | AR-T07 |
| A02 | P1 | `storage/sqlite/tasks-repo.ts:7-10` | storage 以值导入状态机 | AR-T08 |
| A03 | P1 | `storage/sqlite/tasks-repo.ts:551-561` | 业务状态迁移写在存储适配器里 | AR-T08 |
| A04 | P1 | `platform-core/execution/execution-control.ts:114-115` | 待审批状态只存在内存 | AR-T12 |
| A05 | P1 | `runtime/runner/runtime-worker.ts:74` | 审批截止时间有两个独立时钟 | AR-T04 |
| A06 | P1 | `runtime/adapters/pi-rpc/pi-execution.ts:68` | 适配器自带 300 秒上限且未进协议 | AR-T04 |
| A07 | P1 | `platform-host/transports/http/task-retry.ts:21-42` | 错误码到 HTTP 状态的映射有 6 份且互不一致 | AR-T09 |
| A08 | P1 | `platform-host/desktop-dispatch.ts:130-131` | 为测试环境问题在生产代码里加兜底 | AR-T11 |
| A09 | P1 | `desktop/main/index.ts:14-18` | 冒烟代码静态进入生产入口 | AR-T05 |
| A10 | P1 | `tooling/boundaries/check.mjs:26` | 边界检查只扫描 ts 与 tsx | AR-T02 |
| A11 | P2 | `platform-core/identity/capabilities.ts:31-32` | 死注册表 | AR-T09 |
| A12 | P2 | `platform-host/embedded.ts:87-88` | 位置布尔参数与 9 个位置依赖 | AR-T09、AR-T10 |
| A13 | P2 | `platform-host/transports/http/index.ts:29-31` | 7 个位置可选参数 | AR-T09 |
| A14 | P2 | `react-app/features/task-detail/task-progress.ts:288` | 失败阶段标签有 4 份手抄 | AR-T04 |
| A15 | P2 | `eslint.config.mjs:12-16` | React 应用没有 hooks 规则 | AR-T03 |

路径均相对仓库根目录。

## 2. 批注详情

### A01 领域层反向依赖应用层

- **位置**：[scheduler.ts](../../../packages/platform-core/src/execution/scheduler.ts) 6 至 8 行。

```ts
import { ModelAccessError, type PiCatalog } from '../application/pi-catalog.js'
import { PlatformError } from '../application/platform-error.js'
import type { WorkspaceDependencies } from '../application/workspaces.js'
```

- **问题**：`execution/scheduler.ts` 属于领域层，却从 `application/` 导入 `ModelAccessError`、`PiCatalog` 与 `WorkspaceDependencies`，并用 `error instanceof ModelAccessError` 决定冷却。同类导入共 14 处，分布在 12 个领域文件，使文档规定的单向分层变成双向环。
- **方向**：把错误类型下沉到 `kernel/`；让调度器依赖一个绑定期望的端口接口，而不是 `PiCatalog` 用例本身；冷却判定改为基于端口返回的结果，而不是异常类型。

### A02 storage 以值导入状态机

- **位置**：[storage/sqlite/tasks-repo.ts](../../../packages/storage/src/sqlite/tasks-repo.ts) 7 至 10 行。

```ts
import {
  canTransitionExecution, executionTransitionEvent, holdsSlots, runtimeOutcomeForExecution,
  taskResultForExecution, unsettledExecutionStates, type LocalTransaction,
} from '@mofang/platform-core/dependencies'
```

- **问题**：目录设计要求 storage 对 `@mofang/platform-core/dependencies` 只用 `import type`，这里以值导入了 6 个状态机函数。边界检查脚本不区分值导入与类型导入，所以没有报错。结果是执行状态机在存储适配器内运行。
- **方向**：见 A03。迁移完成后在边界检查里加一条“该入口只允许类型导入”。

### A03 业务状态迁移写在存储适配器里

- **位置**：同上文件 551 至 561 行。

```ts
change(current, change) {
  const { task, execution, session, start } = current
  const { state, now, eventId } = change
  if (!canTransitionExecution(execution.state, state)) throw new Error('Invalid execution transition')
  // …
  const failurePhase = state === 'Failed' ? change.phase ?? 'preparation' : null
  const result = taskResultForExecution(state, failurePhase)
  const outcome = runtimeOutcomeForExecution(state, failurePhase)
```

- **问题**：`change()` 校验迁移合法性、推导失败阶段默认值、计算任务结果与运行结局，后面还维护“执行状态到命令阶段”的映射并组装事件载荷。这些都是领域规则。同文件的 `markDeliveryDelivered`、`acceptTurn`、`acceptRetry`、`nextQueued` 也各含投影或冷却规则。
- **方向**：仓储只负责把已裁决的迁移落库。推导逻辑回到 platform-core，由一个专门的模块算出“要写哪些表的哪些字段、写什么事件”，再交给仓储执行。

### A04 待审批状态只存在内存

- **位置**：[execution-control.ts](../../../packages/platform-core/src/execution/execution-control.ts) 114 至 115 行。

```ts
const toolOutcomes = new Map<string, ToolRequestOutcome>()
const pendingApprovals = new Map<string, PendingToolApproval>()
```

- **问题**：这两个 Map 是进程内状态，宿主重启后清空，而审批记录在数据库里。重启后已放行请求的生命周期事件会被丢弃，重传的工具请求会重新裁决。703 行的模块同时承担证据接入、工具策略、审批生命周期、对账循环与交付暂存。
- **方向**：拆成证据接入、工具审批、对账三个服务；待处理状态落库，重启后能取回原裁决。

### A05 审批截止时间有两个独立时钟

- **位置**：[runtime-worker.ts](../../../packages/runtime/src/runner/runtime-worker.ts) 74 行。

```ts
probe = probePiCatalog, execution, clock = Date.now, onProgress, toolDecisionTimeoutMs = 120_000,
```

- **问题**：Worker 用这里的 120 秒自行判超时并回 `deny`（147 行），宿主用 `execution-control.ts:60` 的另一个 120 秒计算审批过期，协议里没有共享字段。决策落在两个到期点之间时，宿主会记下“已批准、已领取”并审计 `approval_granted`，而引擎实际收到的是拒绝。
- **方向**：宿主是唯一的权威时钟，截止时间由宿主下发或随启动计划携带；Worker 只保留一个明显更长的保底计时；Worker 侧的拒绝要回报并进入时间线与审计。涉及协议变更，需评审。

### A06 适配器自带 300 秒上限且未进协议

- **位置**：[pi-execution.ts](../../../packages/runtime/src/adapters/pi-rpc/pi-execution.ts) 68 行，`codex-execution.ts:103` 同。

```ts
requestTool, reportToolEvent, setupMs = 15_000, executionMs = 300_000, stopMs = 5_000, exitGraceMs = 1500,
```

- **问题**：发布配置允许 `execution_timeout_ms` 到 24 小时（`agent-release.ts:10`），但适配器固定 300 秒先中止并返回 `unknown('timeout')`，宿主随后记为 `Unknown`（占名额、需核查）而不是 `TimedOut`。内置预设恰好是 300 秒，所以暂未暴露；任何超过 5 分钟的发布版都会触发。
- **方向**：`start` 命令的计划里带上超时时长，适配器以协议值为准，删除固定常量；补一个超时大于 5 分钟的假引擎测试。

### A07 错误码到 HTTP 状态的映射有 6 份且互不一致

- **位置**：`platform-host/transports/http/task-retry.ts` 21 至 42 行；`task-context.ts`、`runtime-diagnostics.ts`、`tools.ts`、`approvals.ts`、`identity.ts` 各有一份（这些路由文件已由 AR-T09 删除，错误码映射收敛到契约的 `operationHttpStatus`，此为历史批注）。

```ts
const httpStatusByCode: Partial<Record<OperationErrorCode, number>> = {
  MALFORMED_REQUEST: 400,
  // …
}
```

- **问题**：6 张表各覆盖契约 51 个错误码中的 6 至 14 个，其余落到 500；在途新增的 6 个目录相关错误码不在任何一张表里。`sendError`、`requestIdOf`、`errorResponse` 也是每个文件各一份。
- **方向**：映射放进 contracts 的单张表，类型上要求穷举所有错误码；桌面与 HTTP 共用同一个注册函数。

### A08 为测试环境问题在生产代码里加兜底

- **位置**：[desktop-dispatch.ts](../../../apps/platform-host/src/desktop-dispatch.ts) 130 至 131 行。

```ts
// Dual module graphs (source TS vs built JS) can produce distinct PlatformError classes; validate by shape.
const failure = asPlatformError(error)
```

- **问题**：注释把原因写错了。实测是同一份 `dist` 经包说明符与相对路径两条路线解析，在路径大小写与磁盘不一致的终端里被加载成两份模块。生产构建是单一模块图，这个按形状识别的兜底只为测试而存在。`transports/http/platform-error.ts` 还有一份相同的实现。
- **方向**：统一测试的导入方式，消除两条解析路线，然后删除兜底；若短期内保留，至少改正注释。

### A09 冒烟代码静态进入生产入口

- **位置**：[desktop/main/index.ts](../../../apps/desktop/src/main/index.ts) 14 至 18 行。

```ts
import { checkWorkbench, checkWorkbenchRestart, workbenchSmokeFixture } from './workbench-smoke.js'
import { checkTaskWorkbench, checkTaskWorkbenchRestart, taskSmokeFixture } from './task-smoke.js'
import { startTaskSmokeGateway } from './task-smoke-gateway.js'

const smoke = process.argv.includes('--mofang-smoke')
```

- **问题**：三个冒烟模块共 851 行随正式包发布，加上本文件内约 200 行冒烟逻辑。只有任务类冒烟检查了 `app.isPackaged`；`--mofang-smoke-profile` 在打包版仍可重定向用户数据目录，`--mofang-smoke-workbench` 会附加调试器。`processes.ts:31`、`81`、`151` 与 `embedded.ts:61` 也带有冒烟专用分支。
- **方向**：冒烟代码迁到独立入口，由冒烟驱动单独构建与启动；所有 `--mofang-smoke*` 判定以 `!app.isPackaged` 为前置；宿主服务去掉冒烟专用参数，改为可注入的测试缝。

### A10 边界检查只扫描 ts 与 tsx

- **位置**：[check.mjs](../../../tooling/boundaries/check.mjs) 26 行。

```js
const files = globSync(['apps/*/src/**/*.{ts,tsx}', 'packages/*/src/**/*.{ts,tsx}'])
```

- **问题**：`packages/runtime/src` 下 839 行引擎启动与 RPC 的 `.mjs` 不被扫描，也不被类型检查。脚本也不检查包内结构：领域层反向依赖应用层、存储层值导入、前端 feature 之间的环，它都看不到。
- **方向**：扩大扫描范围；增加包内规则，现有违例进入只减不增的基线清单；给检查器补单测。

### A11 死注册表

- **位置**：[capabilities.ts](../../../packages/platform-core/src/identity/capabilities.ts) 31 至 32 行。

```ts
// Every operation declares the capability it requires; the application layer rechecks it inside each transaction.
export const operationCapabilities = {
```

- **问题**：这张表声明了每个操作所需的能力，但生产代码没有任何消费者，只有一个测试断言了其中一项。真实检查是各用例里手写的字符串字面量，两份来源会静默漂移。
- **方向**：让注册函数接收能力参数并在分发器强制执行，使这张表成为唯一来源；否则删除。

### A12 位置布尔参数与 9 个位置依赖

- **位置**：[embedded.ts](../../../apps/platform-host/src/embedded.ts) 87 至 88 行。

```ts
const dispatch = createDesktopDispatch(platform, identity.authorize, randomUUID, catalog, tasks, true,
  { delivery, tickets }, inputs, tools, approvals)
```

- **问题**：第 6 个实参裸传 `true` 表示启用执行；可选依赖的存在与否同时充当特性开关。每加一个依赖就要改所有调用点和测试夹具。
- **方向**：改为具名选项对象，并把组合逻辑拆到可复用的 `compose.ts`。

### A13 7 个位置可选参数

- **位置**：[transports/http/index.ts](../../../apps/platform-host/src/transports/http/index.ts) 29 至 31 行。

```ts
export async function createHttpApp(routes?: FastifyPluginAsync, taskRetry?: TaskRetryRouteDeps,
  taskContext?: TaskContextRouteDeps, runtimeDiagnostics?: RuntimeDiagnosticsRouteDeps,
  identity?: IdentityRouteDeps, tools?: ToolRouteDeps, approvals?: ApprovalRouteDeps) {
```

- **问题**：每接入一个领域就多一个位置参数，顺序全靠约定。v0.2.1.1 的本地 Web 目录路由还要继续往里加。
- **方向**：与 A07、A12 一并改为具名注册表。

### A14 失败阶段标签有 4 份手抄

- **位置**：[task-progress.ts](../../../packages/react-app/src/features/task-detail/task-progress.ts) 288 行；`diagnostic-summary.tsx:11`（`phaseLabels`）、`delivery-panel.tsx:34`（`failurePhaseLabel`）、`task-details.tsx:121`（内联字面量）各一份。

```ts
const failurePhases = { preparation: '准备', execution: '执行', delivery: '交付', workspace: '工作区' } as const
```

- **问题**：同一张失败阶段中文映射在 4 个文件里各有一份。v0.2.1.1 新增 `workspace` 阶段时手工改了 4 处。
- **方向**：标签随 `failurePhaseSchema` 一起由 contracts 导出。

### A15 React 应用没有 hooks 规则

- **位置**：[eslint.config.mjs](../../../eslint.config.mjs) 12 至 16 行。

```js
extends: [js.configs.recommended, ...ts.configs.recommended],
rules: {
  '@typescript-eslint/consistent-type-imports': 'error',
  '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
},
```

- **问题**：整个仓库只启用了 recommended 加两条规则，未安装 `eslint-plugin-react-hooks`，6 千多行 React 代码里 hooks 规则不受检。架构约束全部压在 65 行的自定义脚本上。
- **方向**：安装并启用 hooks 规则；把 `.js` 与 `.cjs` 纳入 lint。

## 3. 其他行级问题索引

未单列为批注、但重构时会碰到的位置。口径标记同审核文档。

| 位置 | 问题 | 口径 | 对应任务 |
|---|---|---|---|
| `storage/sqlite/index.ts:30-45` | 只设置了 `foreign_keys`，没有 `journal_mode` 与 `busy_timeout`；读操作也走立即事务（79 行） | ✅ | AR-T12 |
| `platform-core/execution/execution-control.ts:192,227,250` | 系统发起的审计一律写 `role: 'Member'` | ✅ | AR-T12 |
| `platform-core/execution/execution-control.ts:285,365,498,698`、`application/approvals.ts:152,177` | 状态名字面量手写，契约已有分类函数 | ✅ | AR-T12 |
| `platform-core/execution/state-machine.ts:26,28,30` | `WaitingApproval`、`Recovering`、`NeedsAttention` 的迁移来源为空 | ✅ | AR-T15 |
| `platform-core/application/pi-catalog.ts:294,307` | 模型失败的记录函数没有调用方 | ✅ | AR-T13 |
| `platform-core/application/submit-task.ts:40`、`continue-task.ts:14`、`retry-task.ts:17`、`execution-review.ts:33`、`task-context.ts:14`、`runtime-diagnostics.ts:38` | `createTaskAcceptance(deps)` 被实例化 6 次 | ✅ | AR-T07 |
| `platform-core/application/accept-command.ts:79-81` | 用类型断言绕开事务回调的条件返回类型 | ✅ | AR-T07 |
| `contracts/src/public/errors.ts:7` | `ApiError.code` 只是无约束字符串，各处错误码比较没有编译期检查 | ✅ | AR-T09 |
| `contracts/src/internal/task-snapshots.ts:64-72,87-98` | 起始计划的快照携带 Worker 不读取的身份与授权元数据 | ✅ | AR-T13 |
| `desktop/main/processes.ts:12-16` | 用兄弟包的相对路径定位构建产物，对边界检查不可见 | ✅ | AR-T10 |
| `desktop/main/processes.ts:54-57,160-172` | 进程监督是惰性的，退出后要等下一次调用才重建 | ✅ | AR-T10 |
| `desktop/main/index.ts:359-363` | 不可信窗口冒烟里硬编码操作清单 | ✅ | AR-T05 |
| `platform-host/embedded.ts:1,32,35,184-189` | 仅为类型引入 electron，读取 `argv`，使用 `__dirname`，顶层即启动 | ✅ | AR-T10 |
| `runtime/runner/runtime-worker.ts:83-85` | 适配器硬编码在 Worker 里 | ✅ | AR-T13 |
| `runtime/runner/runtime-worker.ts:273,326` | `runs` 与 `receipts` 只增不删 | ✅ | AR-T13 |
| `runtime/tsconfig.json:6` | `allowJs` 开启而无 `checkJs` | ✅ | AR-T13 |
| `react-app/src/lib/role-cache.ts:9-21` | 角色切换的缓存重置是白名单式的，新增查询根会漏 | ✅ | AR-T14 |
| `react-app/src/features/task-create/task-intent.ts:71`、`input-attachments.ts:49` | 附件上限 32，与宿主默认的 4 不一致 | ✅ | AR-T04 |
| `platform-core/workspaces/input-ref.ts:11` | 宿主默认 `maxCount: 4`，组合根未下发 | ✅ | AR-T04 |
| `react-app/src/features/deliveries/markdown-artifact.ts:13` | 用“或”判定 Markdown，契约要求“且” | ✅ | AR-T04 |
| `react-app/src/features/admin/capability-matrix.ts:50-56` | `approval.review` 一行与服务端能力表表述相反 | ✅ | AR-T14 |
| `tests/integration/approvals.test.mjs:50` | 恒真式 `isCurrent: () => peer === peer` | ✅ | AR-T11 |
| `storage/sqlite/migrations/0012` 至 `0014` | drizzle 随机名，不符合“文件名含责任模块”的约定 | ✅ | AR-T06 |
| `apps/desktop/.resources/platform-host/migrations/0002_nervous_jack_murdock.sql`、`apps/platform-host/dist/migrations/0011_pink_rictor.sql` | 不在迁移日志里的孤儿文件 | ✅ | AR-T06 |
| `tooling/build/embedded.mjs:7-8` | 按当前目录的目录名决定产出模式 | ◐ | AR-T10 |

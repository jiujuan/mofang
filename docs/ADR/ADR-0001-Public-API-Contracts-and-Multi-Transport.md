# ADR-0001 公共 API 契约与多端传输架构

- 状态　已采用（Accepted）：现行架构决策，约束公共契约、桥接白名单与传输入口；偏离记录见 [ADR-0005](./ADR-0005-Landed-Design-Deviations.md)
- 日期　2026-12-14
- 范围　Desktop MVP W00 采用，真实业务与 Web 分阶段接入

> [技术架构](../architecture/03-Technical-Architecture.md) · [程序目录](../architecture/04-Project-Structure.md) · [API 语义与操作清单](../architecture/06-API-Architecture.md) · [Schema 设计](../architecture/08-Schema-and-Contracts-Architecture.md) · [验收方案](../product/05-Test-and-Acceptance.md)

> **记录时效**　本文记录 W00 的决策与当时状态，「当前」多指 2026-12-14 的 W00 范围。2026-12-20 现状：目标操作以 [06 §3](../architecture/06-API-Architecture.md) 表格实列的 61 项为准；桌面分发与 HTTP 路由同由静态处理器表生成；`tasks.retry` 已落地；本地 Web 的回环 HTTP 是 R2 另立设计、实现按 v0.2.1.1 P5 推进。详见 [ADR-0005](./ADR-0005-Landed-Design-Deviations.md)。

**决策**　沿用 TypeScript、Zod、Electron 受限 IPC 和 Fastify。公共业务操作用一个静态对象关联操作名、输入、成功结果、错误和幂等要求。Desktop 与 Web 分别适配传输，调用相同的应用操作。暂不引入 oRPC，也不自建通用 RPC 框架。

首个例子是 `tasks.submit`。用户提交两份 CSV 后，即使受理回执丢失，也应能在原平台上找回同一任务。传输格式可以不同，任务、会话、执行编号及实际启动次数必须一致。这条要求同时决定了契约归属、桥接权限和测试方式。

## 1. 为什么现在做这项决策

[API 设计 §3](../architecture/06-API-Architecture.md)列出 61 个目标操作（早期正文的「57」已作废）。W00 时只有桌面启动查询贯通；到 2026-12-20 已有 44 个操作契约、38 个桌面分发操作。先用一个真实查询和一个提交样本验证边界，避免在大量业务接口接入后反复修改签名和路由。

| 问题 | 仓库中的证据 | 处理方式 |
|---|---|---|
| DTO 已共享，操作关联仍靠手工维护 | 任务输入、回执和错误已有 Zod Schema。原隔离 HTTP 路由从测试请求中取得 `operationId`，难以独立发现操作名漂移 | `submitTaskOperation` 声明语义，IPC 信封和 `submitTaskHttp` 引用该对象，用独立 v1 样本验证 |
| 客户端和桌面桥接重复声明 | `PlatformClient` 和 `DesktopBridge` 原先分别声明 `getStatus()` | `PlatformClient` 定义方法，桥接按名称选取，Preload 显式实现允许的方法 |
| 两个入口容易出现不同行为 | 现有测试能比较输入、回执和错误结构。真实授权、事务和业务 IPC 尚未接入 | 两端适配器复用同一应用入口。接入业务时用同一组案例检查业务结果与数据库副作用 |

### 历史快照：W00 的实际范围（2026-12-14）

- **已运行**　[Renderer](../../apps/desktop/src/renderer/main.tsx) 将 `window.desktop` 注入 React。[Preload](../../apps/desktop/src/preload/index.ts) 通过固定 IPC 查询，Main 校验来源并用[父子进程消息](../../apps/desktop/src/main/processes.ts)访问 [Platform Host](../../apps/platform-host/src/embedded.ts)。Host 与 Worker 的专用端口用于内部握手。`getStatus()` 保留独立启动协议。
- **样本验证**　[任务契约](../../packages/contracts/src/public/tasks.ts)和[隔离集成测试](../../tests/integration/contracts.test.mjs)覆盖任务提交的 IPC 信封和 HTTP 映射。测试使用固定回执与错误，未调用真实任务受理事务。
- **默认启用**　W00 时 [HTTP 工厂](../../apps/platform-host/src/transports/http/index.ts)仅注册 `GET /health`，本机启动不开 HTTP 监听；`/health` 是 HTTP 探活，不能替代桌面数据库与 Worker 状态查询。现在桌面分发与 HTTP 路由同由处理器表生成。本地 Web 的回环 HTTP 是 R2 另立设计，实现按 v0.2.1.1 P5 推进（见 [ADR-0005](./ADR-0005-Landed-Design-Deviations.md)），与团队服务入口「默认不开监听」并不矛盾。
- **后续交付**　W00 时[核心入口](../../packages/platform-core/src/index.ts)只提供 `getStatus()`；到 2026-12-20 业务操作、处理器表、任务受理与事件流已按第 6 节接入。

## 2. 共享数据和操作，显式注册传输入口

### 2.1 三类定义各有一个维护位置

| 定义 | W00 维护位置 | 职责 |
|---|---|---|
| 数据契约 | [公共 Zod 入口](../../packages/contracts/src/public/index.ts) | 定义字段和校验规则，推导 DTO。写入拒绝未知字段，公开读取只保留允许的字段 |
| 操作契约 | [operation.ts](../../packages/contracts/src/public/operation.ts) 与 [tasks.ts](../../packages/contracts/src/public/tasks.ts) | 用 `Operation` 约束一次请求、一次结果的查询或命令，关联输入、输出、错误与幂等要求 |
| 传输映射 | `tasks.ts` 中的 `submitTaskHttp`、`submitTaskRequestSchema`、`submitTaskResponseSchema` | HTTP 定义方法、完整路径、请求头和成功状态。IPC 定义版本、关联标识和成功或失败信封 |

`submitTaskOperation` 直接引用已有 Schema。`satisfies Operation` 检查定义，同时保留每项具体类型。

```ts
export const submitTaskOperation = {
  name: 'tasks.submit',
  kind: 'command',
  idempotency: 'required',
  input: submitTaskSchema,
  output: taskReceiptSchema,
  error: apiErrorSchema,
} as const satisfies Operation
```

`OperationInput<T>` 取 `z.input`，表示调用方可发送的数据。`SubmitTask` 取输入 Schema 的 `z.output`，表示校验后的应用输入。`OperationOutput<T>` 取结果 Schema 的 `z.output`。继续导出 `SubmitTaskInput` 和 `TaskReceipt`，调用方无需为同一字段结构再写类型。后续加入默认值或转换时，单独验证线上 JSON 及 OpenAPI 描述。

### 2.2 同一个 `tasks.submit` 如何传输

| 业务含义 | Desktop IPC | HTTP |
|---|---|---|
| 版本和操作 | `schema_version = 1`，固定方法选择 `tasks.submit` | `POST /api/v1/tasks`，`operationId = tasks.submit` |
| 一次请求尝试 | `request_id` | `X-Request-Id` |
| 一次提交意图 | `idempotency_key` | `Idempotency-Key` |
| 提交内容 | 信封中的 `input` | 请求正文，复用 `submitTaskSchema` |
| 事务提交后 | `ok: true` 和 `data` | `202` 和 `TaskReceipt`，只表示已受理 |
| 已知版本冲突 | `ok: false` 和 `error` | `409` 和同一 `ApiError`，`code = VERSION_CHANGED` |
| 平台生成的追踪标识 | `trace_id` | 正式路由通过 `X-Trace-Id` 等响应元数据返回 |

`idempotency: 'required'` 声明调用约束。IPC 信封与 HTTP 请求头分别校验键是否存在，应用层负责实际去重。`successStatus: 202` 只描述提交操作。后续 `tasks.cancel` 需按业务结果区分已取消或已结束的 `200` 与仍待停止证据的 `202`。

**发布边界**　操作定义、测试注册和正式启用分开管理。`submitTaskHttp.path` 已含 `/api/v1`，注册时避免重复添加前缀。Fastify 显式注册获准路由并声明真实响应码。[导出脚本](../../apps/platform-host/src/export-api.ts)从默认工厂生成 OpenAPI 3.1.0。契约和测试路由都不能自动扩大生产 API 或桌面权限。

继续使用 `@mofang/contracts/public` 与 `@mofang/contracts/internal` 两个入口。先按领域放在单个文件中，操作增多后再拆分、静态组合并检查重名。内部命令、租约和 Worker 证据仅在可信进程间传输，遵循[依赖边界检查](../../tooling/boundaries/check.mjs)。

## 3. 客户端签名与桌面能力清单

[PlatformClient](../../packages/client/src/index.ts) 面向共享页面。[DesktopBridge](../../apps/desktop/src/bridge/public-api.ts) 只列出该窗口允许调用的方法。W00 的方法签名完全相同，可以直接复用。

```ts
import type { PlatformClient } from '@mofang/client'

export type DesktopBridge = Pick<PlatformClient, 'getStatus'>
```

[Main](../../apps/desktop/tsconfig.main.json)、[Preload](../../apps/desktop/tsconfig.preload.json) 与 [Renderer](../../apps/desktop/tsconfig.renderer.json) 的 TypeScript 项目均引用 `packages/client`。类型导入不向 Renderer 提供 Node 或 Electron 能力。

| 新增能力 | 决策 |
|---|---|
| 页面和桥接拥有相同签名 | 经评审后把方法名加入 `Pick`，在 Preload 逐项实现。新增 `PlatformClient` 方法不会自动扩大桥接范围 |
| 参数相同，桥接返回 IPC 信封 | 用 `Parameters<PlatformClient['submitTask']>` 复用参数。业务方法接入后由桌面客户端解析 `SubmitTaskResponse`，向页面返回 `TaskReceipt` 或受控错误 |
| 多个操作具有相同调用约定 | 在 `packages/client` 按领域组合接口。普通查询与必带幂等键的命令可分别复用类型，保留 `getTask(taskId)` 等便于页面使用的签名 |
| 订阅与文件 | `watchSession` 保留可以立即取消的句柄。`HostFiles` 独立处理选择、上传和保存，宿主路径不进入共享 DTO |

`Pick` 只约束编译期签名。[Main](../../apps/desktop/src/main/index.ts) 继续检查窗口、主框架和页面来源。Preload 只暴露固定方法并校验响应。禁止暴露 `ipcRenderer`、通用 `invoke(channel, args)` 或任意 `operation` 分发器。Host 从可信会话识别主体并复核访问范围。

## 4. 两个传输入口如何共享业务处理

下图展示业务接入后的目标路径。当前 W00 的启动查询、测试路由与内部握手保持独立。

```mermaid
flowchart TB
    UI[React 与 TanStack Query] --> Client[PlatformClient]
    Client --> Bridge[受限 Preload 与 Main]
    Bridge --> IPC[Host 桌面适配器]
    Client --> Web[Web 客户端]
    Web --> HTTP[Fastify HTTP 适配器]
    Bridge -.团队模式.-> HTTP
    IPC --> Shared[统一调用上下文与结果映射]
    HTTP --> Shared
    Contract[公共操作契约] -.-> IPC
    Contract -.-> HTTP
    Shared --> App[platform-core 应用操作]
    App --> Store[仓储与事务]
```

### 4.1 谁决定业务结果

| 位置 | 处理内容 | 不应承担的工作 |
|---|---|---|
| `apps/platform-host/src/transports/desktop/` | 解析 IPC 信封，核验会话代际和请求关联，编码响应，释放流句柄 | 自建任务状态机或直接访问业务表 |
| `apps/platform-host/src/transports/http/` | 身份会话、来源检查、限流、路由参数和请求头解析，HTTP 状态码及事件编码 | 用请求体中的身份授权，依据 HTTP 方法推断是否能自动重试 |
| `apps/platform-host/src/api/`，按需增加 | 两端共享的参数转换、公开字段裁剪和领域错误映射 | 重复实现权限检查和事务。无需转换的查询直接调用应用入口 |
| `packages/platform-core/src/application/` | 根据可信主体检查资源权限、幂等记录和版本，编排状态变化与事务 | 接收 Electron Event、Fastify Request、HTTP 状态码或数据库驱动 |

两个适配器先独立校验不可信输入。随后把可信 `actor`、本次 `requestId` 和平台生成的 `traceId` 交给应用。要求业务键的命令额外携带 `idempotencyKey`。共享 `RequestContext` 和 `CommandContext` 可在真实业务接入时定义，避免提前增加空目录或转发层。

### 4.2 回执丢失时怎样核对原结果

以下是 W04 及团队服务启用前的验收场景。两个入口连接**同一平台实例、同一数据集**，主体和授权范围相同。本机离线库与远端团队库各自独立，不能跨实例补交任务。

```mermaid
sequenceDiagram
    participant D as Desktop
    participant H as Platform Host
    participant DB as 业务库
    participant W as Web
    D->>H: tasks.submit，尝试 R1，意图 K1
    H->>DB: 复核权限并在事务中受理
    DB-->>H: 提交 T1、S1、E1 和首次启动命令
    H--xD: 受理回执丢失
    W->>H: 经确认核对原意图，尝试 R2，仍用 K1
    H->>DB: 复核权限，查找 K1 并比较输入摘要
    DB-->>H: 返回原资源标识
    H-->>W: 返回当前有权查看的 T1、S1、E1
```

1. 同一意图重送时更换 `request_id`，保留业务键与原输入。提交、审批、取消和重传关闭自动重试。已有任务编号时优先查询原任务。
2. 先核验当前身份与资源范围，再按 `(actor_id, operation, idempotency_key)` 查重。摘要包括规范化的目标资源、固定版本、有序附件等影响业务结果的输入，排除传输方式和单次请求标识。
3. 同键同义返回原资源编号及当前授权视图。同键异义返回 `KEY_CONFLICT`。只有新意图才执行首次受理的版本检查。已受理版本随后发生变化，不应产生第二个任务。
4. 首次受理事务失败时，不得留下可执行的启动命令。事务成功但回执不可确认时，保留待核查状态。一次请求的 `request_id` 与[数据库设计 §4](../data/01-Database-Schema.md)中的业务记录 `requests.id` 各自独立。

### 4.3 统一客户端错误与事件语义

| 情况 | 公共处理约定 |
|---|---|
| 可信业务拒绝 | Host 将领域错误映射成 [ApiError](../../packages/contracts/src/public/errors.ts)。IPC 返回失败信封，HTTP 返回相应状态和错误正文。两个客户端解析后可统一为 `PlatformError`，页面按 `code` 决定动作 |
| 请求结构非法 | 可安全关联的请求返回 `MALFORMED_REQUEST`。Host 不回显原始值、未知字段名或堆栈。无法关联的非法 IPC 消息直接拒绝 |
| 异常响应 | 服务端序列化失败返回受控 `INTERNAL_ERROR`。客户端收到无法校验的响应，按协议错误处理，保留诊断线索，禁止把未校验的结果交给页面 |
| 网络超时或进程中断 | 客户端按 `TransportError` 处理。对结果不明的写入，先核对原意图，不因断连改变任务终态 |
| 事件恢复 | IPC 订阅和 SSE 复用 `SessionFrame`。按会话校验游标、按事件 ID 去重、按序号回放。缺口带快照，未知事件不推进已确认游标。撤权后停止发送并清理缓存 |

HTTP 的状态码与 IPC 的 `ok` 只表达调用结果。审批决定与实际消费、停止请求与确认终止、引擎结束与文件交付需要分别记录。WebSocket 失效通知只触发重新查询。详细语义见 [API 设计 §4–7](../architecture/06-API-Architecture.md)。

## 5. 备选方案与代价

| 方案 | 选择理由与代价 |
|---|---|
| 仅共享 DTO | 改动最少，但无法直接检查操作名、输入、回执和 HTTP 映射的关联，容易让测试使用请求本身作为预期值 |
| **静态操作契约与显式适配，采用** | 保留现有工具和进程边界。调用签名可以推导，支持独立样本验证。代价是仍需编写各端编码、解码、注册和资源清理代码 |
| 让 `DesktopBridge` 等同或继承整个 `PlatformClient` | 省去方法清单，但客户端扩展会改变桥接类型要求。采用 `Pick` 可以独立审查每项能力，信封差异也有明确处理位置 |
| 引入 oRPC 或实现通用动态分发 | 当前只有一个真实查询，缺少足够的业务调用验证框架收益。继续保留 Fastify、Zod、Swagger 和固定 IPC，不增加代理、生成器或通用路由注册机制 |

当多个已交付领域反复维护请求分发、类型代理或流生命周期，并且一致性测试仍暴露相同问题时，再用真实的提交、取消和订阅操作评估框架。届时对照迁移前后的适配代码量、故障恢复、桥接权限、已发布 v1 兼容性及桌面打包结果。保留应用核心和 Worker 独立边界。

## 6. 实施顺序与验证（历史快照）

优先级对应本次架构改动，工作包沿用[研发实施计划](../product/04-Implementation-Plan.md)和 [Schema 设计 §18](../architecture/08-Schema-and-Contracts-Architecture.md)。下表是 W00 当时的分期计划；P0 已完成，P1–P2 的阶段划分已被后续重构取代，不作为当前排期依据。当前验收命令见本节末段与[验收方案](../product/05-Test-and-Acceptance.md)。

| 阶段 | 交付范围 | 可核验证据 |
|---|---|---|
| P0 · W00 已实现 | `Operation`、任务操作及 HTTP 映射、IPC 信封复用、`DesktopBridge` 选取签名 | [操作测试](../../tests/contracts/operations.test.mjs)核对独立的 [v1 样本](../../tests/fixtures/contracts/v1.json)。[隔离 HTTP 测试](../../tests/integration/contracts.test.mjs)覆盖 `202`、`409`、非法输入与非法响应。默认提交路径返回 `404` |
| P1 · W01–W04 计划 | 接入身份、Agent 版本、输入引用、任务受理与查询。按需提取公共 Handler 和客户端错误 | 对真实 IPC 和注入式 HTTP 适配器运行相同案例，用临时数据库检查受理事务、冲突、越权和回滚 |
| P2 · W05–W10 计划 | 接入执行、会话、停止、审批、文件交付与恢复 | 注入断线、迟到消息、权限撤销和重复决定，检查真实执行证据与交付次数 |
| P2 · W11 及团队服务启用前 | 核对启用清单、远端身份、REST、SSE 与 WebSocket。Web 入口按产品阶段交付 | 真实网络和客户端间重跑相同用例，核对 OpenAPI 变更和旧版样本，验证同一实例的跨入口恢复 |

### 后续跨传输一致性测试

为每个入口提供独立的客户端工厂，复用一组业务断言。单入口案例使用可重建的隔离数据库。跨入口恢复案例共享同一数据库。比较业务标识、可见字段、错误码及副作用，允许请求 ID、追踪 ID 和传输格式不同。

| 场景 | 两端必须满足的条件 | 验收依据 |
|---|---|---|
| 正常受理、重复点击、回执丢失、同键改内容 | 同一意图只产生一条业务请求、一项任务、一个会话、一个初始执行和一条首次启动命令。改内容报冲突，拒绝或回滚不残留启动命令 | T05 |
| 越权、账号切换、撤权 | 不泄露其他主体的资源。旧会话响应不能覆盖新视图，受限缓存和流及时清理 | T08 |
| 停止与重复审批 | 停止已受理不等于已终止。重复决定不会触发第二次消费或外部效果 | T06、T07 |
| 事件断线、乱序、缺口 | 恢复已提交事件，不重复展示，缺口有明确提示，断线不重跑 | T10 |
| 文件重传 | 复用原执行和原文件，不新增模型调用，不重复登记同一成果 | T09 |

在仓库根目录运行 `pnpm check` 验证源码与测试，`pnpm test:e2e:desktop` 验证桌面启动，`pnpm api:export` 核对正式启用的路由。单独运行契约或集成测试前先构建。W00 的固定样本只能证明数据与映射兼容，后续验收还需要真实事务、授权和进程往返的证据。

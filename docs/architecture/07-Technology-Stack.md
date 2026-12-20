# 技术栈选型 · Desktop MVP 与团队服务

> 2026-12-14 · R1 · 工程选型与验证记录
>
> [技术架构](./03-Technical-Architecture.md) · [程序目录](./04-Project-Structure.md) · [平台业务核心](./05-Platform-Core-Structure.md) · [API 契约](./06-API-Architecture.md) · [数据库表与字段](../data/01-Database-Schema.md) · [产品模块](../product/07-Product-Modules-and-Features.md) · [界面设计](../../DESIGN.md)

> **目标态与现状**　选型阶段列为「待验证」的 WAL、NORMAL 同步、忙等待与检查点已按 2026-12-20 实测结论回写（见 §5.2 与[技术架构 §5.1](./03-Technical-Architecture.md)）。早期「57 个业务操作」以 §3 表格实列的 61 项为准。已落地的偏离见 [ADR-0005](../ADR/ADR-0005-Landed-Design-Deviations.md)，核对清单见[架构审核 §7](../features/arch-refactor/01-Architecture-Audit.md)。

**一个 pnpm workspace 管理应用与共享包，Turborepo 编排任务。** Desktop 首发使用 Electron、React、受限 IPC 和 SQLite。团队服务由 Fastify 5 提供 REST、WebSocket 和 SSE，桌面远程模式与后续 Web 复用同一组业务操作。Zod 是跨边界数据契约的唯一来源。

[基础工程](../../DEVELOPMENT.md)已包含工作区、锁文件、桌面启动链路、SQLite 迁移和 HTTP 工厂。§7.1 的独立试验记录与仓库内可执行测试分开。契约覆盖范围和下一阶段见 [08 §18](./08-Schema-and-Contracts-Architecture.md)。

## 1. 选型与落点

| 技术领域 | 采用的技术 | 放在哪里 | 何时启用及选型依据 |
|---|---|---|---|
| 语言与类型 | TypeScript `strict`、项目引用 | 根配置及各包 `tsconfig` | 首期。共享类型，同时区分 DOM、Node.js、Preload 可用的全局能力 |
| 依赖与任务 | pnpm workspace、Turborepo | 根目录 | 首期。统一解析依赖、锁定版本，按包关系运行检查、构建与测试 |
| 桌面运行 | Electron、`utilityProcess`、MessagePort、Electron Forge | `apps/desktop` | 首期。Main 管窗口、文件和进程，平台与 Worker 可分别重启 |
| 业务核心 | TypeScript、轻量 DDD、显式依赖注入 | `packages/platform-core` | 首期。十个领域就近平铺，`application/` 协调跨领域流程，`kernel/` 只放共享基础类型 |
| 数据契约 | Zod 4、`z.input`、`z.output` | `packages/contracts` | 首期。公共操作、业务错误、事件、内部命令与回执都在进程边界校验 |
| 通用客户端 | `PlatformClient`、`HostFiles` | `packages/client` 与宿主入口 | 首期。相同方法可接本机或团队服务，页面无需选择通信协议 |
| 服务 API | Fastify 5、`fastify-type-provider-zod`、`@fastify/swagger` | `apps/platform-host/src/transports/http/` | 团队服务。路由复用 Zod，自动校验请求和响应，导出 OpenAPI 3.1 |
| 实时与文件 | `@fastify/websocket`、`@fastify/sse`、`@fastify/multipart` | 同一 HTTP 入口 | 团队服务。分别处理双向订阅控制、任务时间线和流式上传 |
| 身份与限流 | `@fastify/cookie`、`@fastify/rate-limit` | 同一 HTTP 入口 | 团队服务。处理会话载体和请求频率，资源权限与执行名额由业务核心维护 |
| 持久化 | Drizzle ORM、Drizzle Kit、SQLite、受控文件目录 | `packages/storage` | 首期。类型化查询与可审阅 SQL 迁移共存。建议用 `better-sqlite3` 做桌面驱动验证 |
| 执行端 | Node.js、独立 Worker、Codex App Server 与 Pi RPC 适配器 | `apps/worker`、`packages/runtime` | 首期。隔离原生协议、进程管理、受控工具与产物收集 |
| 共享界面 | React、React DOM、Vite、`@vitejs/plugin-react` | `packages/react-app`、Desktop Renderer、后续 `apps/web` | 首期。页面与交互复用，宿主分别提供导航、文件操作和启动入口 |
| 样式与组件 | Tailwind CSS 4、`@tailwindcss/vite`、shadcn/ui 的 Base UI 版本、`@base-ui/react` | `react-app/src/ui/`、`styles/` | 首期。样式变量统一，组件源码在仓库中维护，底层交互由 Base UI 提供 |
| 服务端状态与图标 | TanStack Query 5、`lucide-react` | `react-app/src/state/`、`features/`、`ui/` | 首期。按身份隔离异步查询，统一使用 Lucide 线性图标 |

沿用 [03 §1](./03-Technical-Architecture.md) 的部署边界。若试点需要跨设备操作或不同人员同时在线，团队服务随该轮试点启用。Web 入口可随后交付。本文为 [06](./06-API-Architecture.md) 补充 WebSocket 通知通道，保留 [06 §3](./06-API-Architecture.md) 的 61 个目标业务操作及其 HTTP 映射（早期正文的「57」已作废）。核心包的路径和导出采用 [05 §4](./05-Platform-Core-Structure.md)。

```mermaid
flowchart TB
    UI[React 页面与 TanStack Query] --> Client[PlatformClient 与 HostFiles]
    Client --> Main[Desktop 受限桥接与 Main]
    Client -. Web .-> Remote[团队服务 Fastify 5]
    Main -->|本机 IPC 与 MessagePort| Local[内置 Platform Host]
    Main -. 团队模式 HTTPS 与 WSS .-> Remote
    Local --> Core[同一套 platform-core 应用操作]
    Remote --> Core
    Core -->|Repo 与事务接口| Storage[Drizzle 与文件存储]
    Storage --> DB[(SQLite 或服务侧数据库)]
    Local <-->|私有通道| Worker[独立 Worker]
    Remote <-->|私有通道| Worker
    Worker --> Engine[Codex 或 Pi]
```

图中两条平台路径表示不同部署。一次登录只连接一个权威实例。团队服务断连时，客户端保留原实例标识、提交键与事件游标，在原实例恢复。禁止把同一任务自动转交本机执行。

## 2. 工作区、类型与构建

### 2.1 一个工作区，三个首期应用，六个共享包

```text
<repo>/
├── package.json                 private、packageManager、engines、根脚本
├── pnpm-workspace.yaml          packages 包含 apps/*、packages/*
├── pnpm-lock.yaml               工作区唯一依赖锁文件
├── turbo.json                   任务依赖、输入、输出和缓存规则
├── tsconfig.base.json           严格检查与共享选项
├── tsconfig.json                项目引用入口
├── apps/                        desktop、platform-host、worker，后续 web
├── packages/                    contracts、client、react-app、platform-core、storage、runtime
├── tests/                       契约样例、跨包集成、安装包端到端测试
└── tooling/                     依赖边界、构建校验、发布脚本
```

- **pnpm** 管理依赖图和安装。根 `packageManager` 写入实测的精确 pnpm 版本。内部依赖使用 `workspace:*`，包通过 `exports` 公开入口。CI 使用 `pnpm install --frozen-lockfile`。各包声明自己实际导入的依赖，根目录保留全局开发工具。
- **TypeScript** 在根配置启用 `strict`、`noUncheckedIndexedAccess`、`exactOptionalPropertyTypes`，并用 `erasableSyntaxOnly` 保证源码可被 Node 的类型擦除直接加载。项目引用由 `tsc -b` 统一检查。Node 入口用 `NodeNext`，Renderer 用 `ESNext` 与 `Bundler`，共享包分别验证被两种入口解析。Renderer 的 `types` 仅包含浏览器侧声明，Preload 单独构建。静态类型无法限制实际导入，另做包边界和产物检查。
- **共享版本** React 与 React DOM 对齐版本，由渲染入口提供同一运行实例。`react-app` 用 peer 约束配合本包开发依赖。公共契约和 Host 使用同一套 Zod 4 实例，避免类型、元数据注册表和生成结果分叉。
- **核心包** 宿主从 `@mofang/platform-core` 导入 `createPlatform`。存储实现从 `@mofang/platform-core/dependencies` 仅导入接口类型。`contracts/public` 供页面和业务端使用，`contracts/internal` 仅供可信进程使用。Fastify、Drizzle、Electron 保留在各自的适配层。

### 2.2 Turborepo 任务约定

| 任务 | 依赖及输出 | 缓存规则 |
|---|---|---|
| `dev` | 启动选中的开发服务及监听进程 | `persistent: true`、`cache: false` |
| `build` | `dependsOn: ["^build"]`，每个包输出 `dist/**` | 可缓存。声明影响输出的配置、目标平台、CPU 架构与公开环境变量 |
| `typecheck` | 根脚本单次 `tsc -b`，覆盖全部项目引用 | 独立检查，避免多个任务并发写同一份声明或 `.tsbuildinfo` |
| `lint`、`test:unit` | 各包独立执行。读取上游构建产物时依赖 `^build` | 只缓存不读取真实平台、用户文件或外部服务的可重复任务 |
| `api:export`、`test:contracts` | 从已注册路由导出规范，校验协议样例和差异 | 输入含契约、路由和样例。只缓存无凭证的生成文件 |
| `test:integration`、`test:e2e:desktop` | 使用隔离数据根、临时库、真实进程或安装产物 | `cache: false`，每次运行保留脱敏结果 |
| `make:desktop` | 显式等待 Desktop、Platform Host、Worker 及迁移清单，Forge 输出 `out/` | `cache: false`，签名、发布、迁移执行与备份恢复均不复用任务缓存 |

应用之间没有源码导入依赖，单独构建 Desktop 不会自动收齐两个子进程。根 `build:desktop` 应明确选中三个应用，例如 `pnpm exec turbo run build --filter=@mofang/desktop --filter=@mofang/platform-host --filter=@mofang/worker`。组装时按资源清单检查两个 `embedded` 入口、迁移、原生模块和校验值。Vite 负责渲染入口，Forge 负责安装包，首期可直接使用预构建产物。

## 3. Zod 契约与 Fastify 5

### 3.1 一次定义，多个边界复用

`packages/contracts/src/public/` 按业务操作定义 Zod Schema，包含参数、请求体、可见响应、业务错误和事件帧。`internal/` 另行定义握手、租约、命令与证据。TypeScript 类型从 Schema 推导，业务代码无需再写一份同名 DTO，自动生成的 OpenAPI 只读。

| 使用方 | 如何使用同一契约 | 仍由该层负责的事 |
|---|---|---|
| Desktop IPC | 从信封取出 `input` 与业务键，分别校验入参、出参和消息帧 | Main 核实窗口、来源和会话代际，Host 从可信上下文取得主体 |
| Fastify REST | `withTypeProvider<ZodTypeProvider>()` 推导处理器类型，两个编译器执行运行时校验和序列化 | HTTP 路径、状态码、认证、限流、错误映射和字段授权 |
| SSE、WebSocket、Worker | 发出前和接收后逐帧按版本解析。未知版本触发兼容提示或重新同步 | 帧大小、背压、游标、连接生命周期及持续鉴权 |
| 文件 | 校验上传元数据、受控引用、凭据和下载响应头 | 流式计量、摘要、安全校验、断流清理和实际字节传输 |
| 数据库 | 读取版本化 JSON 和快照时复用适用的 Zod 结构 | Drizzle 定义物理列和查询。领域对象、数据库行、公开响应分别映射，避免内部字段外泄 |

业务写入使用 `z.strictObject` 拒绝未声明字段。HTTP 头允许标准附加字段进入解析器，只提取批准的键传给应用。对外返回值由服务端先做字段裁剪，再校验已声明的响应结构。旧客户端读取可扩展响应时允许忽略新增字段。时间在线路上使用 UTC 字符串，域内转换与数据库毫秒值转换放在映射层。避免在公开 Schema 内嵌入无法导出为 JSON Schema 的单向转换。

**仓库中的验证路径。** [契约包](../../packages/contracts/package.json)保留 `/public` 和 `/internal` 两个入口。`pnpm test` 构建并验证 v1 固定样本、进程握手和隔离 HTTP 注册。`pnpm api:export` 只导出默认工厂已启用的路径：最初只有 `GET /health`，现在桌面分发与 HTTP 路由同由静态处理器表生成，导出的是启用的业务路径（见 [AR-T09](../features/arch-refactor/03-Refactor-Plan.md)）。下节的工作空间更名是独立样例。前端草稿映射和写入、读取的兼容策略见 [08](./08-Schema-and-Contracts-Architecture.md)。

### 3.2 最小路由与 OpenAPI 生成

以下为可独立验证的 `workspaces.rename` 样例。为展示插件组合，将公共 Zod 定义和路由放在一起，处理器只构造模拟回包。正式实现从 `@mofang/contracts/public` 导入契约，调用经授权的工作空间应用操作，按数据库条件更新结果返回修订号。

```ts
import Fastify from 'fastify'
import cookie from '@fastify/cookie'
import rateLimit from '@fastify/rate-limit'
import multipart from '@fastify/multipart'
import websocket from '@fastify/websocket'
import { fastifySSE } from '@fastify/sse'
import swagger from '@fastify/swagger'
import {
  jsonSchemaTransform, jsonSchemaTransformObject,
  serializerCompiler, validatorCompiler, type ZodTypeProvider,
} from 'fastify-type-provider-zod'
import { z } from 'zod/v4'

const rename = {
  operationId: 'workspaces.rename',
  params: z.strictObject({ id: z.string().min(1) }),
  headers: z.looseObject({ 'idempotency-key': z.string().min(1) }),
  body: z.strictObject({ name: z.string().min(1), expected_revision: z.int().positive() }),
  response: {
    200: z.strictObject({ id: z.string(), name: z.string(), revision: z.int().positive() }),
  },
}

const app = Fastify()
app.setValidatorCompiler(validatorCompiler)
app.setSerializerCompiler(serializerCompiler)
await app.register(swagger, {
  openapi: { openapi: '3.1.0', info: { title: 'Mofang', version: '1.0.0' } },
  transform: jsonSchemaTransform,
  transformObject: jsonSchemaTransformObject,
})
await app.register(cookie)
await app.register(rateLimit, { global: false })
await app.register(multipart)
await app.register(websocket)
await app.register(fastifySSE)
const http = app.withTypeProvider<ZodTypeProvider>()
http.patch('/api/v1/workspaces/:id', { schema: rename }, async ({ params, body }) => ({
  id: params.id, name: body.name, revision: body.expected_revision + 1,
}))

await app.ready()
const spec = app.swagger()
await app.close()
```

`fastify-type-provider-zod` 负责类型推导、校验、序列化与 Schema 转换，`@fastify/swagger` 在业务路由注册前接入并收集路由。子插件各自在注册路由的作用域调用 `withTypeProvider`。`app.ready()` 后通过 `app.swagger()` 导出 `openapi.v1.json`，导出进程无需开启监听。生产服务在就绪后进入服务生命周期，关闭步骤只用于导出脚本或测试。

- 路由元数据提供 `operationId`、标签、鉴权方式、状态码和媒体类型。`operationId` 对应 [API 操作目录 §3](./06-API-Architecture.md)。生产路由补齐业务错误响应与安全的统一错误处理器。输入结构异常映射为 400，语义校验和冲突按 API §7 区分。响应校验失败记录脱敏诊断，禁止回传内部对象。
- 团队服务启用前，CI 需对照本次启用的操作目录检查缺失、重复、响应结构及破坏性变更。SSE 声明 `text/event-stream`，上传与下载声明实际媒体类型，流式端点单独做协议测试。WebSocket 升级路由从普通 REST 操作统计中排除，消息文档和示例由对应的 Zod 联合类型生成。
- `@fastify/swagger-ui` 可用于受限开发环境。构建时导出完整规范即可满足契约检查，生产环境默认关闭交互文档。公共规范排除 Worker 协议、内部路径和凭证值。

## 4. REST、WebSocket 与 SSE 的分工

### 4.1 从页面选择通道

| 场景 | Desktop 本机 | 团队服务与 Web | 断线或超时的处理 |
|---|---|---|---|
| P04 提交、P05 取消、P07 审批、P08 重传 | 受限 IPC 方法 | REST `POST`，有业务键的写入沿用 `Idempotency-Key` | 使用原任务或原键核对结果，避免重复产生副作用 |
| P03 列表、P05 详情、P06 历史 | IPC 查询 | REST `GET`，分页或快照携带修订号、会话高水位 | 按原授权范围重新查询，旧响应不能覆盖新视图 |
| P06 单个会话的持久时间线 | `sessions.watch` 与 MessagePort | SSE `GET /api/v1/sessions/{id}/events/stream` | 按最后已应用的 `event_id` 续传，窗口外返回缺口和快照 |
| P02 首页、P03 列表、P07 待办的跨资源更新 | 受控通知端口 | WebSocket `GET /api/v1/realtime` 升级为 WSS，客户端动态订阅或退出主题 | 提示允许合并。重连后重新授权、订阅并刷新 REST 快照。不可用时限频刷新 |
| P04 输入、P08 下载 | Main 和 HostFiles 传递受控字节流 | REST multipart 上传和授权下载流 | 上传断流丢弃未完成对象，下载中断重新申请凭据 |
| Worker 命令与回执 | 内部消息端口 | 单独认证的内部通道 | 校验实例、租约和代际。运行结果未知时进入核查 |

**一条任务时间线只有一个实时来源。** SSE 承载有序、需要回放的事件。WebSocket 用于多主题的订阅控制和列表失效通知，只传可见资源标识与修订提示。客户端接收通知后按权限重新查询，不能通过通知确认任务成功、批准操作或覆盖时间线。浏览器与桌面页面均通过 `packages/client` 使用这些能力。

### 4.2 两种实时通道的恢复规则

- **SSE** 以 `T-17` 为例。详情返回 `S-17` 和高水位 `EV-42`，下一条为 `EV-43`。`packages/client/src/subscriptions/` 按会话共享连接。团队服务优先采用 `fetch` 读取 SSE 流，显式传递 `Last-Event-ID`，只在成功应用事件后推进游标。心跳不推进游标。迟到事件、过期游标和缓冲溢出遵循 [API §5](./06-API-Architecture.md)。
- **WebSocket** 建议定义 `subscribe`、`unsubscribe`、`subscribed`、`invalidate`、`access_revoked`、`error` 六种帧，按 `kind` 建立 Zod 联合类型。客户端只申请 `workspace.tasks`、`my.approvals` 等白名单主题。服务端从会话推导用户，逐项校验范围。收到订阅确认后重读快照，合并读取期间的失效提示。连接超出容量时合并同一资源的提示或关闭后重新同步。
- **两者共用授权生命周期**。握手、订阅、续传、实际发送前均检查有效身份及资源范围。退出、禁用或撤权使相关订阅失效，丢弃待发内容，客户端清理对应缓存。断线只影响连接提示。所有任务状态均以平台已提交的记录为准。

以下是新增通知协议的示例。`subscription_id` 只在当前连接有效。`revision` 表示指定资源有更新，客户端仍需读取获准的视图。

```json
[
  {"v":1,"kind":"subscribe","request_id":"r1","topic":"workspace.tasks","workspace_id":"W-3"},
  {"v":1,"kind":"subscribed","request_id":"r1","subscription_id":"sub-1"},
  {"v":1,"kind":"invalidate","subscription_id":"sub-1","resource_type":"task","resource_id":"T-17","revision":15},
  {"v":1,"kind":"unsubscribe","subscription_id":"sub-1"}
]
```

### 4.3 插件使用约束

| Fastify 插件 | 注册与使用 | 必须单独验证的行为 |
|---|---|---|
| `@fastify/cookie` | 在读取 Cookie 的认证钩子前注册。Web 优先同源，使用 `HttpOnly`、`Secure` 和合适的 `SameSite` | 写请求验证来源与 CSRF 防护，WS 校验 `Origin`。桌面远端凭证留在 Main，日志隐藏 Cookie 和下载凭据 |
| `@fastify/rate-limit` | 为登录、提交、下载凭据签发及连接握手分别配置策略。认证前按可信来源，认证后按主体和操作 | WS 帧速率、订阅数、SSE 连接数另行限制。横向部署时验证共享计数。任务并发继续由调度器分配 |
| `@fastify/multipart` | 使用文件流和明确的 `files`、`parts`、`fileSize` 上限，逐个消费或终止流 | 另计总字节、检查截断与实际格式、重名和归属，所有文件合格才返回可提交的 `input_refs` |
| `@fastify/websocket` | 在注册路由之前安装插件，握手阶段鉴权。连接处理器同步绑定消息监听，再处理异步工作 | 逐帧解析、大小限制、授权、错误捕获、慢客户端和订阅释放。禁止经公共 WS 转发 Worker 消息 |
| `@fastify/sse` | 建议用于 SSE 响应、心跳和断开清理，事件来源为平台已提交记录 | 校验代理缓冲、空闲超时、慢消费者、续传顺序和授权中止。持久化回放由事件服务提供 |

## 5. Drizzle ORM、SQLite 与文件存储

### 5.1 目录与数据归属

```text
packages/storage/
├── drizzle.config.ts                  Drizzle Kit 方言、表定义入口与迁移输出
└── src/
    ├── sqlite/
    │   ├── index.ts                   驱动初始化、连接配置检查、组合工厂与短事务
    │   ├── task-sql.ts                仓储共用的 SQL 与条件写入
    │   ├── schema/                    按业务归属组织 sqliteTable、索引与约束
    │   ├── migrations/                全局有序 SQL、快照及校验清单
    │   └── *-repo.ts                  按表归属拆分的仓储：tasks、executions、turns、
    │                                  events、deliveries、reviews、context、leases 等
    └── files/                         输入、暂存候选、正式对象与票据（inputs、staging、artifacts、tickets）
```

[数据库文档 §2–8](../data/01-Database-Schema.md)给出 38 张表的设计基线。`drizzle-orm` 和驱动属于存储包运行依赖，`drizzle-kit` 属于开发工具。Drizzle 的 `$inferSelect`、`$inferInsert` 只在存储实现使用。以 `tasks` 为例，Repo 把数据库毫秒值和内部标识映射成应用需要的数据，应用根据当前权限组装 `TaskView`，传输层按公共 Zod 契约验证。核心包无需导入数据库客户端。

### 5.2 事务与迁移

1. **连接归属。** 只有 Platform Host 装配业务库写连接。首期使用 `drizzle-orm/better-sqlite3`，打开连接后核实外键、`journal_mode=WAL`、`synchronous=NORMAL` 与 `busy_timeout=5000`，并用一次空 `BEGIN IMMEDIATE` 预热 WAL 伴生文件；并发创建伴生文件遇 `SQLITE_READONLY` 时换新连接重试。同步驱动下查询和写事务保持短小，流式进度按 100 ms 窗口（上限 64 条）合并写入。2026-12-20 本机微基准与取舍见[技术架构 §5.1](./03-Technical-Architecture.md)：600 条进度逐条写，回滚日志加 FULL 为 4441 ms，WAL 加 NORMAL 为 73 ms，合并为 60 事务后为 9.6 ms；集成测试以会话变更回调计数验证同一窗口只提交一次。未再单独测量满载下对续租、取消和事件推送的影响。
2. **事务边界。** 应用服务可异步等待 I/O。采用同步 SQLite 驱动时，事务回调及事务内 Repo 操作同步完成。禁止在同步事务回调中返回 Promise。受理时一次写入业务键、任务、会话、执行、快照、清单、首事件和启动命令。任一步失败整体回滚。文件流、人工等待和引擎请求留在事务外。
3. **数据库负责最终约束。** 调度领取以条件写入、局部唯一索引和同一写事务保护三类名额。审批消费校验 `operation_id` 和修订号。文件重传保留原来源、摘要和历史失败。ORM 查询难以清晰表达时，可在 Repo 内使用参数化 SQL，并通过同一组行为测试。
4. **迁移以审阅过的 SQL 交付。** 开发时更新 Drizzle 表定义，用 `pnpm db:generate --name <模块>_<变更>` 生成迁移并检查差异，文件名必须含责任模块，禁止采用 drizzle 随机名（`0012`、`0013` 为已发布历史迁移，按约定保留）。对 `STRICT`、复合外键、局部索引、不可变触发器及数据回填逐项核对，必要时用自定义迁移。SQLite 重建表后要重新核实约束、索引和触发器，禁止用 `push` 直接修改发布库。构建脚本复制迁移与资源前先清空目标目录，避免改名或删除的迁移残留为孤儿文件（见 [AR-T06](../features/arch-refactor/03-Refactor-Plan.md)）。
5. **首装与升级共用迁移链。** 发布前分别从空库和上一受支持版本升级，检查迁移摘要、`foreign_key_check`、`integrity_check` 及样例查询。启动前备份数据库与对象清单，迁移失败保持调度关闭。已发布迁移只追加修正。Electron 原生模块按目标 ABI、操作系统和 CPU 架构准备并在真实安装包中验证。

团队服务可根据并发和部署要求引入 PostgreSQL 与对象存储。届时单独维护 PostgreSQL 方言、迁移和事务实现，复用业务层接口与行为测试。特别验证锁竞争、审批只消费一次、重传来源一致性及备份恢复。精确的驱动和 ORM 版本在安装包验证后锁定。

## 6. React、组件与服务端状态

### 6.1 样式和组件

| 层次 | 技术选择 | 仓库约定 |
|---|---|---|
| 构建入口 | Vite、`@vitejs/plugin-react`、`@tailwindcss/vite` | Desktop Renderer 与后续 Web 分别使用同一套插件。桌面资源使用相对路径，Web 按实际部署路径配置 |
| 设计变量 | Tailwind CSS 4、CSS 变量、`@theme inline` | `react-app/src/styles/` 对齐 [DESIGN.md](../../DESIGN.md) 的色彩、字体、间距、描边和焦点。业务页面使用语义变量 |
| 交互原语 | `@base-ui/react` | 用于对话框、菜单、选择器等。复核键盘操作、焦点回归、弹层和读屏标签 |
| 通用组件 | shadcn/ui 选择 Base UI 基础组件方案 | `components.json` 将组件、工具和样式指向共享包。源码纳入版本管理，按需引入并审查更新，避免同类组件混用两套交互实现 |
| 业务组件 | React 与产品领域模型 | `features/` 持有审批摘要、任务状态和交付清单等业务语义。`ui/` 不直接调用 API |
| 图标 | [Lucide](https://lucide.dev/guide/packages/lucide-react) 的 `lucide-react` | 按名称导入，统一尺寸、线宽与颜色。装饰图标隐藏于读屏，纯图标按钮提供可访问名称 |

以下配置用于 Renderer。`styles/app.css` 由共享应用入口引入，路径相对样式文件解析。示例只扫描共享应用源码，若入口也有样式类，在对应入口额外声明扫描目录。动态状态用完整类名映射，避免运行时拼接导致打包遗漏。

```ts
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

export default defineConfig({
  base: './',
  plugins: [react(), tailwindcss()],
})
```

```css
@import "tailwindcss" source(none);
@source "../";
```

### 6.2 TanStack Query 与实时事件

通过 `AppProviders` 注入 `QueryClient`、`PlatformClient` 和 `HostFiles`。查询函数只调用客户端方法。每次登录创建独立缓存范围。建议查询键以 `[instanceId, userId, authVersion]` 开头，再拼接下表中的资源部分。

| 数据 | 键或归属 | 变化后的处理 |
|---|---|---|
| 任务列表 | `['tasks', workspaceId, filters]` | 提交或收到 WS 提示后，将对应列表标为失效。重新按授权范围分页查询 |
| 任务详情 | `['task', taskId]` | 使用快照和 `revision` 防止倒退。只在事件包含完整且获准的新视图时直接更新缓存，否则重新查询 |
| 我的审批 | `['approvals', status]` | 决定成功或待办变化后刷新。待办页面只读取受限摘要 |
| 文件清单 | `['deliveries', taskId]` | 读取交付尝试与正式文件。重传完成后刷新详情和清单。下载凭据、原始文件字节不进入查询缓存 |
| 时间线 | 历史页可由 Query 读取，实时连接、缓冲和游标由 `client/src/subscriptions/` 持有 | 按 `event_id` 去重，按 `sequence` 排序，释放最后一个观察者时关闭流 |
| 未提交表单 | 对应 `features/` 内的 React 状态 | 保留提交键与用户输入，语义变化后重新生成键。避免后台刷新覆盖正在编辑的内容 |

读取操作仅对可恢复的连接故障做有限重试。提交、取消、审批、重传等写操作显式设置 `retry: false`，响应丢失时按 API 幂等规则恢复。切换实例、退出或撤权时先阻止旧上下文继续渲染，终止订阅，取消在途查询并清空受限缓存。用会话代际丢弃晚到的响应。首期不持久化业务查询缓存。

### 6.3 贯穿示例

成员在 P04 选择两份 CSV，`HostFiles` 返回两个受控输入引用。`useMutation` 调用 `PlatformClient.submitTask`，平台事务提交后返回 `T-17`、`S-17`、`E-17`。P05 以任务编号读取快照，P06 从高水位继续观察。P03 通过列表通知刷新，无需接收所有任务的完整时间线。

若 `summary.csv` 首次传输失败，P08 只调用 `deliveries.retry`。登记 `AR-17` 后，P05 显示 `delivered`，原执行仍为 `Failed` 且 `failure_phase=delivery`。这个场景同时检验客户端缓存更新、实时恢复、Drizzle 跨表查询与 API 状态语义。查询样例见[数据库文档 §9](../data/01-Database-Schema.md)。

## 7. 版本基线与验证记录

### 7.1 隔离样例验证

以下版本来自 2026-12-14 的临时样例。两组样例均使用 Node.js `24.15.0`、TypeScript `5.9.3`，启用 `strict`、`noUncheckedIndexedAccess` 和 `exactOptionalPropertyTypes`。工程版本由首次建仓的 `packageManager`、`engines`、`pnpm-lock.yaml` 与桌面发布清单共同记录。开发机 Node 版本与 Electron 内置 Node 版本分别管理。

| 样例 | 实测版本 | 已验证范围 |
|---|---|---|
| 服务契约 | `fastify@5.12.9`、`fastify-type-provider-zod@7.0.0`、`zod@4.6.7`、`@fastify/swagger@9.10.0`、`openapi-types@12.1.3` | 严格类型检查通过。工作空间更名样例返回 200，缺少业务键或伪造 `owner_id` 返回 400，非法模拟响应返回 500。导出 OpenAPI 3.1.0 并检查路径、操作名、请求头、请求体和响应 |
| 服务插件 | `@fastify/cookie@11.1.5`、`@fastify/rate-limit@10.3.0`、`@fastify/multipart@9.4.0`、`@fastify/websocket@11.3.8`、`@fastify/sse@0.6.4` | 插件共同注册通过。进程内 `injectWS` 收发一条消息，SSE 输出带 `EV-42` 的事件。Cookie、限流和上传仅验证注册 |
| 前端构建 | `react@19.3.1`、`react-dom@19.3.1`、`vite@8.4.2`、`@vitejs/plugin-react@6.3.1`、`tailwindcss@4.3.5`、`@tailwindcss/vite@4.3.5` | 严格类型检查、生产构建通过，产物中存在只在共享组件中使用的 Tailwind 类 |
| 组件依赖 | `@base-ui/react@1.9.0`、`@tanstack/react-query@5.108.7`、`lucide-react@1.91.0` | 使用 Base UI Button、QueryClient 与 Lucide 图标的 React 示例完成编译和打包。shadcn/ui 的源码引入和实际交互留待工程验证 |

`fastify-type-provider-zod` 7 使用 Zod 4.2 起提供的编解码 API，响应按 `z.output` 检查。示例使用 `@fastify/sse` 的具名导出 `fastifySSE`，可在本次 `NodeNext` ESM 配置下通过类型检查。升级时保留成功、非法输入和非法输出三类样例。

### 7.2 工程验收

| 阶段 | 实施与验证 | 通过条件 |
|---|---|---|
| W00 基础工程 | pnpm、Turborepo、项目引用、依赖检查、Forge、Drizzle 迁移、模拟 Worker、六类业务契约样本 | 样本正反例可复现。冻结锁文件可重复安装。干净环境能打包，安装后可启动两个子进程，加载原生 SQLite 模块，执行空库和升级迁移。本机不需要 HTTP 监听 |
| W01–W04 身份与受理 | 同一组 Zod 样例覆盖 IPC 与已启用的 HTTP 路由，真实 SQLite 运行受理及回滚 | 权限隔离，同键同义只受理一次，跨空间输入被拒，名额冲突完整回滚 |
| W05–W08 执行与治理 | 真实双引擎、停止竞争、审批和断线恢复 | 断线不触发重跑。撤权中止流，重复批准不会再次执行。事件无静默缺口 |
| W09–W10 交付与恢复 | 大文件上传、下载、断流、迁移失败、恢复、磁盘容量及清理 | 重传沿用同一来源，原始执行与首次失败可追溯，受保护文件不会提前删除 |
| 团队服务启用前 | 双客户端、真实 HTTPS/WSS 和代理、Cookie、CSRF、限流、背压、多主题重连、OpenAPI 差异检查 | 同一权限下本机与远端返回一致的业务事实。WS 不可用时仍可查状态，SSE 断线后可回放，过期账号无法继续访问 |

验收路径对应[研发实施计划](../product/04-Implementation-Plan.md)和[测试验收方案](../product/05-Test-and-Acceptance.md)。以上样例运行于仓库外的临时环境。真实安装包、完整团队服务、生产数据库和跨进程端到端流程仍需在工程中验证。

## 8. 选型依据与升级核对

| 范围 | 官方资料 |
|---|---|
| 类型和构建 | [TypeScript strict](https://www.typescriptlang.org/tsconfig/strict.html) · [pnpm Workspace](https://pnpm.io/workspaces) · [Turborepo 任务配置](https://turborepo.com/docs/crafting-your-repository/configuring-tasks) · [缓存](https://turborepo.com/docs/crafting-your-repository/caching) |
| 桌面交付 | [Electron 原生模块](https://www.electronjs.org/docs/latest/tutorial/using-native-node-modules) · [Electron Forge](https://www.electronforge.io/config/plugins/vite) |
| 路由与契约 | [Fastify 5](https://fastify.dev/docs/latest/Guides/Migration-Guide-V5/) · [Zod JSON Schema](https://zod.dev/json-schema) · [类型提供器与兼容矩阵](https://github.com/turkerdev/fastify-type-provider-zod) · [Swagger](https://github.com/fastify/fastify-swagger) |
| 传输与访问控制 | [WebSocket](https://github.com/fastify/fastify-websocket) · [SSE](https://github.com/fastify/sse) · [Cookie](https://github.com/fastify/fastify-cookie) · [Rate Limit](https://github.com/fastify/fastify-rate-limit) · [Multipart](https://github.com/fastify/fastify-multipart) |
| 存储与迁移 | [Drizzle SQLite](https://orm.drizzle.team/docs/get-started-sqlite) · [事务](https://orm.drizzle.team/docs/transactions) · [自定义迁移](https://orm.drizzle.team/docs/kit-custom-migrations) · [better-sqlite3 事务约束](https://github.com/WiseLibs/better-sqlite3/blob/master/docs/api.md) |
| 前端 | [Vite](https://vite.dev/guide/) · [Tailwind Vite 插件](https://tailwindcss.com/docs/installation/using-vite) · [扫描范围](https://tailwindcss.com/docs/detecting-classes-in-source-files) · [shadcn/ui 的 Base UI 组件](https://ui.shadcn.com/docs/components/base/button) · [Base UI](https://base-ui.com/react/overview/quick-start) · [TanStack Query](https://tanstack.com/query/latest/docs/framework/react/guides/query-keys) · [Lucide](https://lucide.dev/guide/packages/lucide-react) |

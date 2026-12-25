# 程序目录架构设计 · TypeScript 工作区与模块边界

> 2026-12-14 · 设计提案 R1 · Desktop MVP 优先，后续复用至 Web
>
> [技术架构与进程设计](./03-Technical-Architecture.md) · [平台领域与业务契约](./02-Platform-Architecture.md) · [产品模块与页面](../product/07-Product-Modules-and-Features.md) · [研发工作包](../product/04-Implementation-Plan.md)

> **目标态与现状**　目录树中的 `[后续]`、`[团队服务]`、`[按需]` 条目与「下列为目标结构」段落是目标态；其余按 2026-12-20 实际文件改写。桌面端到端测试不在 `tests/e2e/desktop/`，实际位于 `apps/desktop/smoke/` 与 `apps/desktop/smoke.mjs`（见 [ADR-0005](../ADR/ADR-0005-Landed-Design-Deviations.md)）。核对清单见[架构审核 §7](../features/arch-refactor/01-Architecture-Audit.md)。

**当前工程使用一个 pnpm 工作区、三个应用入口和六个共享包。** Desktop 打包时携带宿主、Platform 和 Worker。本文同时描述后续业务目录，实际启动和构建入口见[开发指南](../../DEVELOPMENT.md)。契约目录的当前范围与扩展顺序见 [08 §4、§18](./08-Schema-and-Contracts-Architecture.md)。

## 1. 根目录与交付单元

```text
<repo>/
├── apps/
│   ├── desktop/                 Electron 主进程、预加载和渲染入口
│   ├── platform-host/           启动平台服务，装配存储与通信接口
│   ├── worker/                  组装执行环境、引擎和内部通道
│   └── web/                     [后续] 浏览器入口
├── packages/
│   ├── contracts/               公共 DTO、内部协议及运行时校验
│   ├── client/                  客户端接口、事件订阅和传输适配
│   ├── react-app/               共享页面、路由、组件与交互
│   ├── platform-core/           平台业务规则、跨模块用例与端口
│   ├── storage/                 SQLite、迁移、文件与备份实现
│   └── runtime/                 执行管理、工具隔离与引擎适配器
├── tests/
│   ├── fixtures/                可审查的脱敏样例、输入和预期结果
│   ├── contracts/               跨端及跨进程契约测试
│   ├── integration/             真数据库、文件和多进程测试
│   ├── e2e/desktop/             安装包与真实桌面主流程
│   └── e2e/web/                 [后续] 浏览器与双端回归
├── tooling/
│   ├── boundaries/              模块依赖和公开入口检查
│   ├── build/                   多入口构建、资源清单与校验
│   └── release/                 打包、签名、安装与回退检查
├── docs/                        保留 product 和 architecture
├── package.json                 工作区脚本、包管理器和运行环境约束
├── pnpm-workspace.yaml          收录 apps/*、packages/*
├── pnpm-lock.yaml               锁定依赖，纳入版本管理
├── tsconfig.base.json           共享严格检查与基础编译选项
├── tsconfig.json                工程引用入口
├── eslint.config.mjs            环境与依赖方向约束
├── .gitignore                   排除构建输出、密钥、缓存与运行数据
└── README.md                    开发环境、启动和验证入口
```

`[后续]` 标记的目录按功能启用，不为未来版本预建空包。每个应用和共享包拥有独立 `package.json`、`tsconfig.json` 和 `src/`。工作区包保持私有。包名前缀暂用 `@mofang`，仅为路径示意，立项时可统一调整。

| 应用目录 | 建议包名 | 主要产物 | 部署方式 |
|---|---|---|---|
| `apps/desktop` | `@mofang/desktop` | `dist/main/`、`dist/preload/`、`dist/renderer/` | 面向用户的安装包入口 |
| `apps/platform-host` | `@mofang/platform-host` | `dist/embedded.js`，按需构建 `dist/server.js` | 桌面内置 Platform 进程，或由团队部署独立服务 |
| `apps/worker` | `@mofang/worker` | `dist/embedded.js`，按需构建 `dist/service.js` | 桌面内置 Worker 进程，或部署在服务侧 |
| `apps/web` | `@mofang/web` | `dist/` 静态资源 | 后续按同源部署策略接入服务端 |

`apps/platform-host` 是平台服务的宿主，负责启动桌面内置进程或独立服务，并连接存储与通信接口。`packages/platform-core` 封装两种运行方式共用的业务规则和用例。应用间仅通过运行时契约通信，打包脚本按清单复制已构建产物。

## 2. 包依赖和公开入口

下图箭头指向允许导入的依赖。图中合并了同一应用的多个编译入口，具体权限按 §3 再细分。

```mermaid
flowchart TD
    D[apps/desktop] --> UI[packages/react-app]
    W[apps/web · 后续] --> UI
    D --> Client[packages/client]
    W --> Client
    UI --> Client
    UI --> C[packages/contracts]
    Client --> C
    H[apps/platform-host] --> P[packages/platform-core]
    H --> S[packages/storage]
    S -->|仅依赖公开端口| P
    H --> C
    S --> C
    P --> C
    A[apps/worker] --> R[packages/runtime]
    A --> C
    R --> C
    D --> C
```

| 包 | 建议公开入口 | 可引用的内部包 | 禁止混入 |
|---|---|---|---|
| `@mofang/contracts` | `/public`、`/internal` | 无 | React、Electron、数据库、进程实现 |
| `@mofang/client` | 根入口，订阅及 HTTP 按需扩展 | `contracts/public` | Node、Electron、原生消息和数据库类型 |
| `@mofang/react-app` | 根入口 `App`，后续按需拆 Provider | `client`、`contracts/public` | 直接读取 `window.desktop`、Node、平台实现和原生引擎 SDK |
| `@mofang/platform-core` | 根入口、`/dependencies` | `contracts` | SQLite、文件系统驱动、Electron、HTTP 框架、真实引擎实现 |
| `@mofang/storage` | `/sqlite`、`/files`、`/backup` | `@mofang/platform-core/dependencies`、`contracts` | 业务状态迁移、页面 DTO 拼装和审批判断 |
| `@mofang/runtime` | `/runner`、`/adapters`、`/sandbox` | `contracts` | 平台仓储、任务投影和业务库连接 |

包通过 `package.json` 的 `exports` 公开稳定入口，内部依赖使用 `workspace:*`。`contracts/internal` 仅限宿主与服务端可信上下文。React、浏览器、Renderer 和 Preload 仅使用公共协议。跨包禁止相对路径穿透、`/src/` 深层导入和绕过 `exports` 的全局路径别名。

`packages/storage` 只需用 `import type` 引入 `@mofang/platform-core/dependencies` 中的接口。Platform 宿主把具体实现交给用例，领域包不反向导入存储。运行时需要仓储信息时，Worker 经内部通道向 Platform 查询受限快照。

## 3. 应用入口

### 3.1 Desktop

```text
apps/desktop/
├── src/
│   ├── main/
│   │   ├── index.ts                 正式入口：本地档案、服务生命周期与错误对话框；窗口创建见 window.ts
│   │   ├── window.ts                窗口创建与 IPC 注册，正式入口与冒烟入口共用
│   │   ├── processes.ts             启动与监督 Platform、Worker，含断连重建
│   │   ├── host-rpc.ts              父子进程消息、请求关联与超时
│   │   ├── artifact-access.ts       成果文件取流与授权映射
│   │   ├── input-upload.ts          输入文件读取与上传
│   │   ├── local-credential.ts      系统凭证服务适配
│   │   └── trusted-frame.ts         受信来源与导航校验
│   ├── preload/
│   │   └── index.ts                 向受信页面暴露有限方法
│   ├── renderer/
│   │   ├── index.html
│   │   ├── main.tsx                 创建客户端并挂载共享 App
│   │   ├── desktop-client.ts        将桥接方法适配为 PlatformClient
│   │   └── public/                  图标等静态资源
│   └── bridge/
│       └── public-api.ts            仅声明 DesktopBridge 的安全方法
├── smoke/                           桌面端到端（冒烟）检查，独立构建、不进正式产物
│   ├── index.ts                     冒烟入口
│   ├── checks.ts                    越权窗口调用清单等检查
│   ├── task-smoke.ts                任务工作台主流程
│   ├── workbench-smoke.ts           布局与重启恢复
│   └── task-smoke-gateway.ts        替身网关
├── smoke.mjs                        冒烟构建与启动脚本，打包版核对
├── resources/                       图标、可信静态资源及打包模板
├── forge.config.mjs
├── build.mjs
├── dev.mjs
├── tsconfig.main.json
├── tsconfig.preload.json
└── tsconfig.renderer.json
```

Main、Preload、Renderer 分别构建。Renderer 的类型环境只允许 DOM 和 `DesktopBridge` 声明，不授予 Node 全局变量。Preload 使用沙箱支持的接口并打包必要依赖。`bridge/public-api.ts` 只通过 `desktopOperations` 列出已开放的操作并复用 `PlatformClient` 签名，输入输出限于公共 DTO。能力清单见 [ADR-0001](../ADR/ADR-0001-Public-API-Contracts-and-Multi-Transport.md)，禁止通过 `invoke(channel, args)` 向页面开放任意通道。

主进程启动 Platform 并等待迁移结果，再启动 Worker，移交内部通道。业务请求经 `main/index.ts` 注册的受限 IPC 转发，输入读取经 `main/input-upload.ts`、成果取流经 `main/artifact-access.ts` 处理。远端模式由 Main 连接受控服务，关闭本机调度入口。关窗、主动退出、异常恢复的语义见[技术架构 §2](./03-Technical-Architecture.md)。窗口安全设置（`contextIsolation`、渲染器沙箱、`webSecurity`、关闭 `nodeIntegration`、内容安全策略与导航/弹窗/权限限制）见[技术架构 §6.1](./03-Technical-Architecture.md#61-最小权限)。

宿主能力按以下规则向页面开放：

- `HostFiles` 作为独立能力注入。能力缺失时提供可理解的禁用原因，禁止回退到 Node 文件系统或让页面提交任意本机路径。
- 文件选择与另存由宿主控制。上传完成后页面只持有受控引用，提交时使用有序 `input_refs`；宿主按实际字节、大小、类型、授权和有效期校验，取消、失败或退出时释放临时资源。
- 下载和另存前重新核对文件可用性与权限，用户另存结果与平台交付结果分开显示。宿主绝对路径、内部端口、原生句柄和凭据不得返回页面。
- 外部 URL 在宿主侧解析并核对协议、目标和用户动作，默认拒绝任意本地文件、脚本协议及未获准的系统调用。模型生成的链接不能直接交给系统打开。
- 桌面远端凭据由 Main 保管，后续 Web 由服务端认证方案处理 Cookie 与写请求来源校验。禁止在共享组件中持久化令牌，也不得把认证凭据或文件内容当作普通命令保留或重放。

### 3.2 Platform Host 与 Worker

```text
apps/platform-host/src/
├── embedded.ts                      本机子进程入口，连接父进程
├── compose.ts                       创建模块、存储、时钟和授权上下文，显式依赖
├── handlers.ts                      静态处理器表：操作、能力、处理函数与 HTTP 映射
├── desktop-dispatch.ts              桌面分发，由处理器表生成
├── export-api.ts                    OpenAPI 导出入口
├── lifecycle/                       迁移、恢复对账、就绪、优雅停止
└── transports/
    ├── worker/                      领取、续租、回执、授权与交付证据
    └── http/                        通用 HTTP 工厂：REST、身份会话、SSE 与 WebSocket

apps/worker/src/
├── embedded.ts                      本机子进程入口
├── start-worker.ts                  进程入口，接父端口并调用组合根
├── compose.ts                       经显式选项注入引擎适配器与运行时探测
└── smoke-worker.ts                  冒烟替身 Worker，不进正式产物
```

`embedded.ts` 只使用宿主连接相关代码，`compose.ts` 接受显式依赖，便于集成测试注入替身。Worker 的 `compose.ts` 不读取 `process.argv` 或 `parentPort`，由 `start-worker.ts` 传入父端口并把运行选项（时钟、审批超时、保留上限）交给 runner；测试经 `@mofang/worker/compose` 注入假引擎。不同传输复用相同用例。内部通道单独校验 Worker 身份、租约和代际，不能注册成普通业务 API。

### 3.3 Web 的增量目录

```text
apps/web/src/                         [后续]
├── main.tsx                         挂载同一 App 与浏览器路由
├── session.ts                       同源会话与写请求保护
├── web-client.ts                    装配 HTTP 和 SSE 传输
└── web-files.ts                     浏览器选取、上传和下载
```

共享页面通过 `PlatformClient` 与 `HostFiles` 工作。浏览器入口接入时复用 `packages/client/src/http/`。团队服务与 Web 可分开建设，多个桌面客户端可以先连接团队服务。两个入口都不应出现独立的任务状态机。

## 4. 共享客户端与产品页面

[契约包](../../packages/contracts/package.json)仅导出 `/public` 和 `/internal`。下列为 W00 起始范围，业务 Schema 用于固定样本；当前各领域业务 Schema 已按 [06 §3](./06-API-Architecture.md) 的 61 个操作齐备。HTTP 工厂最初只注册 `GET /health`，现在桌面分发与 HTTP 路由同由 platform-host 的静态处理器表生成，默认导出已启用路径（见 [AR-T09](../features/arch-refactor/03-Refactor-Plan.md)）。

```text
packages/contracts/src/
├── shared/fields.ts                 标识、UTC 时间、版本等基础约束，包内复用
├── public/
│   ├── platform.ts                  启动状态和 HTTP 探活
│   ├── operation.ts                 一次请求、一次结果的操作类型与输入输出推导
│   ├── tasks.ts                     任务受理、回执、快照、操作契约、HTTP 映射及 IPC 信封
│   ├── executions.ts                执行状态、引擎结果、失败阶段
│   ├── events.ts                    会话事件和恢复帧
│   ├── approvals.ts                 决定输入与受限结果
│   ├── deliveries.ts                清单、文件及交付尝试
│   ├── errors.ts                    公开错误与字段错误
│   └── index.ts                     公共导出
└── internal/
    ├── bootstrap.ts                 启动、端口、握手和状态消息
    └── index.ts                     内部导出

tests/fixtures/contracts/v1.json     脱敏固定样本
tests/contracts/                     正反例与版本兼容检查
```

`shared/` 只向下依赖 Zod。`public/` 可依赖同层和 `shared/`。`internal/` 可复用公共数据。禁止反向导入或转导出。新增领域先用单文件，随业务接入 `auth.ts`、`members.ts`、`workspaces.ts`、`agents.ts`、`catalog.ts`、`profiles.ts`、`sessions.ts`、`files.ts`、`notifications.ts`、`operations.ts`。内部命令、回执、租约、执行事实和流控随 Worker 协议拆分。避免在页面或路由目录复制 DTO。

下列为客户端与界面结构。`packages/client/src/index.ts` 的 `PlatformClient` 已声明任务、事件、审批、交付、身份与诊断等 30 余个方法（见 §3.1 的实际接口），`HostFiles` 独立导出，订阅经 `subscriptions/` 提供。功能表单的编辑模型归属 `features/<feature>/`，可复用公共输入约束；`state/` 已落地查询键工厂、角色缓存与命令流程（见 [AR-T14](../features/arch-refactor/03-Refactor-Plan.md)）。

```text
packages/client/src/
├── platform-client.ts               平台访问接口
├── host-files.ts                    导入与保存能力接口
├── subscriptions/                   重连、游标、去重和取消订阅
├── http/                            [团队服务] HTTP、SSE 与 WebSocket 实现
└── index.ts

packages/react-app/src/
├── app/                             App、依赖注入、路由表、全局错误边界
├── layouts/                         工作台、Agent 中心、能力与环境、系统设置
├── features/                        按功能组织，映射见下表
├── ui/                              通用表单、表格、对话框和状态展示组件
├── state/                           当前主体、平台作用域与查询缓存生命周期
├── styles/                          设计变量、主题和可访问性样式
└── index.ts                         应用公开入口
```

### 4.1 模块与实现定位表

下表前端目录均相对 `packages/react-app/src/features/`。平台模块均相对 `packages/platform-core/src/`。工作包编号沿用产品文档 04，页面行为与需求编号见产品文档 07 §8。

| 产品模块 | 页面或视图 | React 功能目录 | 主要平台模块和运行端 | 工作包 |
|---|---|---|---|---|
| M01 工作空间与任务列表 | P02、P03 | `workspaces/` | `workspaces`、`tasks` | W03 |
| M02 创建与输入 | P04 | `task-create/` | `workspaces`、`agents`、`tasks` | W03、W04 |
| M03 执行与控制 | P05 | `task-detail/` | `tasks`、`execution`、Worker | W04、W06、W07 |
| M04 事件与时间线 | P06 | `timeline/` | `events`、`governance` | W06、W08 |
| M05 授权与审批 | P07 | `approvals/` | `governance`、`identity` | W08 |
| M06 文件交付 | P08 | `deliveries/` | `delivery`、Worker 采集器 | W09 |
| M07 Agent 与版本 | P09、P10、P11 | `agents/` | `agents`、`catalog` | W02 |
| M08 引擎与模型 | P12 | `runtime-profiles/` | `catalog`、`agents`、Runtime Adapter | W02、W05、W07、W08 |
| M09 工具与 Skill | P13 | `catalog/` | `catalog` | W02 |
| M10 身份与资源访问 | P01、P14 | `identity/` | `identity` | W01 |
| M11 诊断与数据管理 | P15、P16 | `operations/` | `operations`、`execution`、`events` | W06、W07、W08、W10 |

每个功能目录保留 `index.ts` 作为公开入口。简单功能可直接放组件与测试，页面复杂后再拆 `pages/`、`components/`、`queries/`、`model/`。`task-detail` 从 `timeline`、`approvals`、`deliveries` 的公开入口组合 P06–P08。子视图只接收必要的资源标识和回调，审批人可以从待办独立进入受限视图，无需先拉取完整 Task。

### 4.2 客户端状态放在哪里

| 数据 | 维护位置 | 失效方式 |
|---|---|---|
| 用户、权限、实例、窗口连接 | `react-app/src/state/` | 切换用户或实例时停止订阅并清空对应缓存 |
| 任务表单、输入引用、提交键 | `features/task-create/` | 同一提交保留原键。语义变化生成新键。窗口重载只恢复获准的最小请求标识 |
| 任务详情与文件状态 | `features/task-detail/`、`features/deliveries/` | 按服务端修订号更新，文件不可用时单独刷新可用性 |
| 事件订阅和会话游标 | `client/src/subscriptions/` | 最后一个观察者退出时释放，撤权立即清空缓冲 |
| 支持的原生能力 | `apps/desktop/src/renderer/` 或 `apps/web/src/` 注入 | 仅影响界面入口，业务操作仍需平台授权 |

查询键统一从 `react-app/src/state/query-keys.ts` 的 `queryKeys` 工厂读取，缓存范围按实例、账号和权限版本隔离（当前本机单账户会话在角色切换时清空缓存，只保留 `identity` 与 `platform` 根，见 `state/role-cache.ts`）。键中禁止放入令牌、下载凭据、原始正文或文件字节。

**退出、切换实例与撤权** 按以下顺序清理，前一步失败不能跳过后续步骤：

1. 立即隐藏受限视图，将旧会话代际标记为失效，阻止旧查询和回调继续发布结果。
2. 释放订阅、计时器、文件句柄和待处理缓冲，取消在途查询。中止网络等待不能证明平台已取消写入。
3. 清除受影响的 Query 和 mutation 缓存、敏感草稿及临时引用。首期不持久化业务缓存，不把原始文件、下载凭据写入缓存或浏览器存储。
4. 重新确认身份、实例和 `auth_version` 后建立新范围。即使再次登录相同账号也要拒绝前一会话的迟到响应。

## 5. 业务模块、存储和运行时目录

### 5.1 `platform-core` 平台业务核心

`packages/platform-core/` 由本机服务和团队服务共用。内部文件和导出以 [05](./05-Platform-Core-Structure.md) 为准。

#### 5.1.1 包目录

```text
packages/platform-core/src/
├── index.ts                         createPlatform 公开入口
├── dependencies.ts                  依赖接口与仓储类型出口
├── application/                      跨领域编排，已有 get-status.ts
├── kernel/                           稳定的共享业务概念
├── identity/                         身份和授权
├── workspaces/                       空间与输入
├── agents/                           固定 Agent 版本和会话
├── catalog/                          能力目录
├── tasks/                            任务与结果投影
├── execution/                        执行状态与调度
├── events/                           持久化事件、顺序和回放
├── governance/                       审批、消费和效果
├── delivery/                         文件清单与交付核验
└── operations/                       诊断和核查
```

#### 5.1.2 模块内部按复杂度拆分

各领域平铺规则、模型和 `*-repo.ts` 接口，出现独立子领域后再分目录。应用编排直接调用领域能力，领域不反向依赖应用。数据库驱动和具体仓储归属 `storage`，跨进程结构归属 `contracts`。`kernel` 不存放传输信封或数据库行。跨聚合与状态相关的目标状态补丁、前置过滤和条件期望由 `platform-core` 领域的 Plan/Precondition 纯函数提供，仓储只按计划执行条件写入并检查 `changes`，不推导业务终态或原因字面量。

#### 5.1.3 提交、取消和重传的代码路径

**提交任务**　`application/submit-task.ts` 负责一次受理。宿主传入已认证主体、业务输入和幂等键。用例依次协调以下动作。

1. `identity` 检查当前访问权，`tasks` 按主体、操作和幂等键查重。同键同内容返回有权读取的原记录，避免重新解析已变化的活动版本。
2. 首次提交由 `workspaces` 校验输入归属及有效期，`agents` 和 `catalog` 解析预期发布版与绑定，`governance` 核对当前策略。
3. 在同一 `UnitOfWork` 内复核易变条件。`tasks` 保存请求和 Task，`agents` 建立独立 Session，`execution` 创建 Execution、快照及启动意图，`delivery` 固定清单项，`events` 记录首事件。任一步失败整体回滚。
4. 提交后返回任务、会话和执行编号。Worker 经 `execution/lease.ts`、`execution/scheduler.ts` 领取命令与租约，调用引擎的代码留在 `packages/runtime`。

**取消任务**　`application/submit-task.ts` 的取消用例复核权限和当前执行版本，发送边界由 `execution/execution-control.ts` 与 `execution/reconciliation.ts` 判断。未投递时作废启动意图，可能已投递时请求中断并等待证据，结果冲突时进入核查。用例在同一事务协调 `governance` 使未消费授权失效、`events` 记录事实和 `tasks` 更新视图。后续回执经 `execution/evidence-ingestion.ts` 处理。

**文件重传**　`delivery/result-delivery.ts` 核对权限、原交付尝试、源文件身份与摘要，并在 `delivery/delivery-transition.ts` 推导状态迁移。`delivery` 创建独立交付尝试，存储实现读取原封存对象。重传成功后 `tasks` 更新交付结果，原执行历史保留。测试需确认不创建新 Execution 或启动命令。

#### 5.1.4 包边界与检查

Host 通过 `@mofang/platform-core` 装配核心。存储通过 `import type` 引用 `@mofang/platform-core/dependencies`。Renderer、React 和 Worker 不直接引用核心。契约包内部分层由 `pnpm check:boundaries` 检查，应用到领域的业务依赖方向仍需评审。

同一脚本还检查包内结构：领域目录不导入 `application/`，`kernel/` 不导入领域与应用层，`platform-core` 源文件之间（含 `import type` 与 `export type` 重导出）不形成文件级依赖环（`platform-core/no-file-cycle`），`tasks/` 不导入 `execution/`（`platform-core/tasks-no-execution-import`，领域值依赖方向保持单向 `execution → tasks`），存储对依赖入口只做类型导入，前端 `features/` 之间只经对方的 `index.ts` 导入，`ui/` 不导入 `features/`。引入这些规则时已有的违例登记在[基线清单](../../tooling/boundaries/baseline.json)里，只允许减少；新违例和过期的基线项都会让检查失败。

### 5.2 存储适配器

```text
packages/storage/src/
├── sqlite/
│   ├── schema/                      Drizzle 物理表定义，已有 identity.ts
│   ├── connection.ts               连接初始化和运行参数
│   ├── unit-of-work.ts             事务生命周期与条件写入
│   ├── migrations/                 按全局顺序维护，文件名包含责任模块
│   ├── repositories/               按领域模块实现仓储端口
│   └── index.ts
├── files/
│   ├── inputs.ts                   输入对象与摘要
│   ├── staging.ts                  暂存、重传保护和孤立对象核查
│   ├── artifacts.ts                正式对象写入、复读与授权取流
│   └── index.ts
├── backup/                         一致性备份、恢复与文件清单核对
├── postgres/                       [按需] 团队服务关系库实现
└── object-store/                   [按需] 团队服务对象存储实现
```

当前迁移为 `0000_identity.sql`。`drizzle.config.ts` 读取 `src/sqlite/schema/*.ts`。已发布的迁移保持原内容，修正以新增迁移交付。打包时将迁移资源与校验清单一并发布。Platform 启动时只执行当前驱动的迁移，Worker 无迁移入口。仓储契约测试覆盖唯一约束、回滚、并发领取和幂等重传。

### 5.3 引擎执行包

```text
packages/runtime/src/
├── runner/                         租约核对、输入投递、停止与真实证据（`index.ts` 导出受控工厂）
├── adapters/
│   ├── contract.ts                 适配器公共基类：生命周期、退出分类、进度与错误上限
│   ├── engine-process.ts           共享 JSONL 解码、RPC 客户端、环境清洗与可信路径
│   ├── adapter.ts                  RuntimeAdapter 接口
│   ├── context.ts                  启动上下文转换
│   ├── codex/                      Codex App Server 协议客户端、探测与执行
│   └── pi-rpc/                     Pi RPC 协议客户端、网关发现、探测与执行
├── engines.generated.ts            由引擎配置生成的版本与能力常量
├── sandbox/                        进程归属、受限挂载、网络和资源边界
├── tools/                          工具拦截与平台授权请求
├── collection/                     本执行输出发现、摘要和受控上传
└── diagnostics/                    脱敏、限长和协议故障记录
```

`runner/` 和 `adapters/` 记录引擎事实。`execution/` 裁决平台状态。`collection/` 报告候选文件，`delivery/` 决定必交项是否通过，`storage/files/` 负责物理存取。三方共用内部消息契约，避免复制业务规则。

## 6. 运行数据、安装资源与构建输出

下列目录位于操作系统允许写入的应用数据位置。`<dataRoot>` 由宿主按安装实例和操作系统用户解析，不能由任务输入指定。开发、测试和正式环境使用不同的根目录。团队模式下数据库、执行区和正式文件位于服务端。

```text
<dataRoot>/
├── instance/                       实例元数据、锁和兼容信息
├── db/                             业务数据库及数据库管理的辅助文件
├── inputs/<workspace_id>/<input_id>/
├── workspaces/<workspace_id>/executions/<execution_id>/
│   ├── input/                      已获准的只读输入
│   ├── work/                       当前运行临时材料
│   └── output/                     当前执行候选成果
├── staging/<delivery_attempt_id>/  传输中或获准重传的封存材料
├── artifacts/<artifact_id>/        已核验对象及存储元数据
├── diagnostics/                    分权、轮转、脱敏的诊断记录
├── recovery/                       恢复对账和受保护记录
└── cache/                          可重建缓存，按用户和平台实例隔离
```

| 位置 | 写入与生命周期 |
|---|---|
| 仓库 `apps/*/dist/`、`packages/*/dist/` | 本地构建输出，可重新生成，不含用户数据和密钥 |
| `apps/desktop/out/` | Forge 打包输出。按系统与架构区分，发布包附校验摘要 |
| 安装资源 `resources/platform-host/`、`resources/worker/` | 从对应应用的构建产物装配，包含必要依赖、迁移和资源。按只读资源加载 |
| `<dataRoot>/` | 升级保留。保护待核查、未收集、仍可重传的材料。临时目录回收不影响正式文件 |
| 受控备份位置 | 独立配置，按恢复点保存数据库、对象清单、摘要和迁移版本。恢复前核对当前权限和已产生的外部效果 |
| 系统凭证服务 | 保存实际凭证。数据根只保留允许持久化的引用，开发用样例配置使用占位值 |
| 用户另存目标 | 用户明确选择，Main 在当前授权下写入。与平台托管对象分开管理 |

文件或目录的命名本身不提供权限隔离。Platform 根据授权产生受控输入，Worker 为引擎配置可访问范围，沙箱限制实际路径、链接和网络。测试应覆盖含空格及中文路径、只读安装目录、同名并发、清理与重传竞争。

## 7. 用一条业务流程定位代码

以业务流程文档 06 的 `T-17` 为例，成员提交 `a.csv`、`b.csv`，最终保存 `summary.csv`。下表路径省略 `src/`，包名对应 §2。

| 操作 | 从哪里进入 | 核心实现 | 核对结果 |
|---|---|---|---|
| 选择 Agent 和输入 | `react-app/features/task-create/` | `desktop/main/input-upload.ts`、`platform-core/workspaces/`、`storage/files/inputs.ts` | 页面拿到有期限的输入引用，无宿主路径 |
| 提交 | `desktop/renderer/desktop-client.ts`、`desktop/main/index.ts` | `platform-core/application/submit-task.ts`、`storage/sqlite/index.ts` 的短事务 | 一次提交生成任务、会话、执行、清单、首事件与启动意图 |
| 领取与投递 | `apps/worker/src/start-worker.ts`、`platform-host/lifecycle/` | `platform-core/execution/lease.ts`、`platform-core/execution/scheduler.ts`、`runtime/adapters/` | 原子取得名额，发送前复核授权和版本 |
| 审批 | `react-app/features/approvals/` | `platform-core/governance/`、`platform-core/application/approvals.ts` | 拒绝自批，已消费授权不会重复调用 |
| 观察与停止 | `react-app/features/task-detail/`、`client/subscriptions/` | `platform-core/execution/evidence-ingestion.ts`、`platform-core/application/submit-task.ts` | 断线不结束任务，已受理的停止请求等待真实终止证据 |
| 交付与重传 | `runtime/adapters/`、`react-app/features/deliveries/` | `platform-core/delivery/result-delivery.ts`、`platform-core/delivery/delivery-transition.ts`、`storage/files/` | 缺文件不成功，重传成功保留原失败事实且不增模型调用 |
| 保存到设备 | `react-app` 的 `HostFiles`、宿主文件能力 | `desktop/main/artifact-access.ts` 按授权请求平台取流 | 校验完成后保存。取消另存不改变任务结果 |

## 8. 测试、构建与依赖检查

### 8.1 测试分布

- 当前 `node:test` 运行 `tests/unit`、`tests/contracts`、`tests/integration` 下的 `*.test.mjs`。引入对应运行器后再增加就近的 TS/TSX 测试。使用可控时钟、ID 生成器和受控替身验证竞争顺序。
- `tests/fixtures/` 保存合成 CSV、报告样例、兼容消息和脱敏原生片段。真实凭证、生产备份和用户文档不进入仓库。其中 `tests/fixtures/runtime/**` 是可执行的引擎替身：独立子进程与回环网关模拟 Pi、Codex 协议，只依赖 Node 内建模块与探针辅助函数，不导入生产模块，与生产实现解耦。
- `tests/contracts/` 复用同一批样本验证公共 DTO、Worker 协议、客户端方法、引擎能力和存储端口。原生样本按引擎与协议版本分组。Web 接入后复跑同一客户端行为测试。
- `tests/integration/` 验证事务、事件回放、租约、撤权、文件归属、重启及备份恢复。每个测试实例使用独立临时数据根。测试统一经 `@mofang/*` 包入口导入构建产物；需要完整宿主时使用 [共享夹具](../../tests/support/host-fixture.mjs)，复用生产组合根，不重复装配服务。
- 桌面端到端测试位于 `apps/desktop/smoke/`（入口 `index.ts`，检查项 `checks.ts`、`task-smoke.ts`、`workbench-smoke.ts`、`task-smoke-gateway.ts`）与构建启动脚本 `apps/desktop/smoke.mjs`，由 `pnpm test:e2e:desktop` 运行；冒烟入口与替身 Worker 单独构建到 `dist/smoke/`，不进正式产物（见 [ADR-0005](../ADR/ADR-0005-Landed-Design-Deviations.md)）。它覆盖[技术设计的 DT01–DT08](./03-Technical-Architecture.md)及[平台架构的 J01–J08](./02-Platform-Architecture.md)。双引擎真实测试与替身结果分开记录。发布判定仍使用[测试验收方案](../product/05-Test-and-Acceptance.md)。

### 8.2 根脚本与检查范围

| 命令 | 当前职责 |
|---|---|
| `pnpm dev:desktop` | 构建依赖并启动桌面开发实例 |
| `pnpm check:boundaries` | 检查 `src/` 下 TS、TSX、JS 与 MJS 的工作区入口、相对路径越界、契约分层、受限导入、包内结构与 `platform-core` 文件级依赖环（含类型导入）；已有违例登记在只减不增的基线里，未覆盖 `src/` 之外的脚本、路径别名或跨目录的类型级双向引用 |
| `pnpm typecheck` | 通过 `tsc -b` 检查各入口和包的项目引用 |
| `pnpm test` | 构建后依次执行单元、契约与集成测试。单跑 `test:contracts` 等套件前需更新产物 |
| `pnpm check` | 执行 lint、依赖边界、类型检查和 `test` |
| `pnpm api:export` | 从默认 HTTP 工厂导出 OpenAPI |
| `pnpm build:desktop`、`pnpm make:desktop` | 构建三套入口、生成当前平台 ZIP |
| `pnpm test:e2e:desktop` | 从本地构建启动隐藏窗口并检查就绪。打包版单独按[开发指南](../../DEVELOPMENT.md)验证 |

Renderer 与 React 使用 DOM 环境，Main、Platform、Worker 使用对应服务端类型，Preload 单独配置。发布前还需覆盖干净环境安装、升级回退和启用操作的兼容性。

## 9. 扩展方式与建仓顺序

| 变更 | 新增或修改位置 | 应保持稳定的边界 |
|---|---|---|
| 第三个引擎 | `packages/runtime/src/adapters/<engine>/`、Worker 工厂注册、版本化样本与能力验证 | 现有任务受理、状态机、交付和页面调用协议 |
| 新业务能力 | 按需要增加 `platform-core/src/<feature>/`、用例、契约、存储迁移和 `react-app/src/features/<feature>/` | 模块只公开必要方法，内部表由对应模块维护 |
| 替换数据库或文件存储 | `packages/storage/` 新增驱动，在 Platform 组合根选择 | 复用原有事务、仓储与文件行为测试 |
| 增加 Web | 创建 `apps/web/`，启用团队服务、HTTP 客户端和浏览器文件能力 | 共享 React 页面、产品 DTO、授权规则及业务用例 |
| V1.1 多 Agent 协作 | 立项后增加 `orchestration/` 平台模块和 M12 页面 | 编排调用现有任务入口，不直接操纵 Worker 或写交付记录 |

W00 已建立工作区、依赖检查、桌面启动握手和六类契约样本。发布时仍需针对目标环境验证打包产物。W01–W04 接入账号、已发布 Agent、输入与受理事务。W05–W09 以一条真实文件任务贯通执行、事件、审批、停止和交付，再对第二引擎复用契约样本。W10–W11 验证恢复、清理、签名安装包与试点。上述顺序用于建立可运行样例，具体并行依赖与验收仍按研发工作包执行。

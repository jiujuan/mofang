# 技术架构设计 · TypeScript、React 与 Desktop MVP

> 2026-12-15 · 设计提案 R2 · 首发 Desktop，后续支持 Web
>
> [平台架构与业务契约](./02-Platform-Architecture.md) · [程序目录架构](./04-Project-Structure.md) · [产品需求](../product/01-Product-Requirements.md) · [业务流程](../product/06-Business-Flows-and-Concepts.md) · [模块和页面](../product/07-Product-Modules-and-Features.md)

> **目标态与现状**　本文描述 Desktop 首发与后续 Web 的目标态。「当前/首期」字样若与实现不符，按 2026-12-20 现状理解：业务操作、契约与桌面流程已成批落地，不再只有启动查询；已落地的偏离见 [ADR-0005](../ADR/ADR-0005-Landed-Design-Deviations.md) 与[架构审核 §7](../features/arch-refactor/01-Architecture-Audit.md)。

**首期交付一个可安装的桌面应用。** 成员在同一个窗口选择已发布的 Agent，导入两份 CSV，提交任务，查看进度，最后将核验过的 `summary.csv` 保存到自己选择的位置。关闭窗口后后台仍能运行。再次打开时，任务详情来自平台持久化记录。

本文确定代码如何运行、进程之间交换什么以及如何扩展到 Web。[产品侧技术架构](../product/02-Technical-Architecture.md)定义总体约束，架构文档 02 统一维护业务对象、状态机、API、A01–A06 风险处理和 J01–J08 联合场景。本文中的 § 均指本篇，引用其他文档时注明文档名。

## 1. 首期边界与技术决策

当前 [W00 工程](../../DEVELOPMENT.md)已运行 Desktop 启动页、Platform Host、Worker 握手和 SQLite 迁移。下表描述目标架构。团队服务、Web 和真实引擎随工作包接入。契约的实现范围见 [08 §18](./08-Schema-and-Contracts-Architecture.md)。

| 决策 | 首期建议 | 对工程的影响与验证条件 |
|---|---|---|
| D01 桌面宿主 | Electron，界面使用 React 与 TypeScript | 主进程控制窗口、原生对话框和进程生命周期。打包后验证预加载脚本、子进程和原生依赖 |
| D02 服务运行方式 | Node.js 运行环境，Platform 模块化单体和独立 Worker 均用 TypeScript | 本机通过两个 `utilityProcess` 启动。两者可分别重启。引擎作为 Worker 管理的独立受限进程运行 |
| D03 客户端与通信 | 共享 `PlatformClient`、`HostFiles`，桌面用受限 IPC 和专用消息端口 | 本机默认不开 HTTP 监听。远端通过 HTTPS 执行命令和查询，以 SSE 回放时间线、WebSocket 通知失效，同时复用同一组用例与事件语义 |
| D04 契约 | TypeScript 严格模式，Zod 定义跨边界数据结构，推导 DTO | IPC、Worker 消息、HTTP 和历史事件均做运行时校验。协议样本独立于编译期类型 |
| D05 持久化 | 本机 SQLite、同库命令表、受控文件目录 | Platform 独占业务库写入。重启、事务回滚、磁盘不足和备份恢复必须实测。多人服务可替换为 PostgreSQL 和对象存储 |
| D06 工程与发布 | pnpm workspace、TypeScript 项目引用、Vite 构建 React、Electron Forge 打包 | 分开构建 Main、Preload、Renderer、Platform 和 Worker，按操作系统与 CPU 架构生成安装包 |
| D07 可扩展性 | 构造函数注入端口，组合根显式注册模块及适配器 | 首期只装载随版本交付、经过审核的代码。运行配置与 Skill 不能导入任意宿主脚本 |

### 1.1 桌面形态与多人使用

桌面是用户入口，平台部署位置决定谁能共享数据。建议先交付本机模式，并在首次多人试点前依据实际参与方式选定部署方式。

| 使用方式 | 操作与数据归属 | 可验证的范围 |
|---|---|---|
| Desktop 本机模式 · 默认实施路径 | 单个受信任的操作系统用户运行一个平台实例。平台支持独立账号登录、切换和角色组合。各账号使用同一实例下获授的资源 | 可验证成员开通、发布授权、两账号隔离、切换账号审批、并发、重启与交付。设备管理员可访问主机数据，不能用本机模式证明恶意宿主下的人员隔离 |
| Desktop 连接团队服务 · 多人试点路径 | 多台桌面连接同一受控服务。服务托管账号、数据库、正式文件和 Worker。每台客户端只处理选取、上传和保存 | 若试点要求不同设备同时使用、独立人员可信复核或退出客户端后继续执行，此路径纳入该轮 MVP。需实测两个客户端、同一平台和独立审批账号 |
| Web · 后续交付 | 浏览器加载同一 React 应用，连接团队服务，替换宿主文件操作 | 验证浏览器登录、上传、续传、卸载页面和下载。具体发布版本按产品路线图另定 |

本机模式仍执行全部平台授权。账号切换时先锁定旧窗口并清空可见数据，再由第二人独立登录，不能通过 UI 选择一个角色代替身份认证。缺少独立审批人的高风险请求拒绝。若不能满足试点的独立身份要求，应把对应验收标记为阻塞。用户从一台设备拷贝数据库或将其放入网络共享目录均不构成团队部署。

## 2. Desktop 的进程与权限

```mermaid
flowchart TB
    subgraph Client[Desktop 客户端]
        R[Renderer · React 页面]
        P[Preload · 受限方法]
        M[Main · 窗口与进程管理]
        R --> P --> M
    end
    subgraph Local[本机平台实例]
        S[Platform · 业务用例与鉴权]
        W[Worker · 执行与进程管理]
        DB[(SQLite · 命令与事件)]
        FS[(输入与正式文件)]
        E[受控执行目录]
        M -->|业务请求与事件| S
        M -.->|启动与监督| W
        S <-->|独立命令与事实通道| W
        S --> DB
        S --> FS
        W --> E
        W --> C[Codex App Server]
        W --> I[Pi RPC]
    end
    M <-->|用户明确选择| F[导入源文件或另存目标]
```

| 进程或上下文 | 负责 | 禁止越过的边界 |
|---|---|---|
| Renderer | 路由、表单、页面缓存、展示当前用户可操作项 | 不加载 Node 模块、平台实现、原生引擎协议或数据库驱动。视图无权限自行判定成功 |
| Preload | 在隔离上下文中暴露按动作命名的方法，传递可序列化参数和清理订阅 | 不暴露 `ipcRenderer`、任意通道发送、可控命令行或读写任意路径的方法 |
| Main | 管理窗口、实例锁、文件选择与另存、系统凭证服务、更新和子进程。校验调用窗口和主框架来源 | 不执行审批决策、调度、SQL 或原生工具操作。不能凭窗口参数认定业务用户 |
| Platform | 身份、资源、版本、执行治理、调度、事件、交付与审计。负责迁移、受理事务和授权取流 | 不将数据库、长期存储令牌和宿主路径交给界面或引擎 |
| Worker | 领取租约、探测引擎、准备目录、调用适配器、采集证据和候选文件 | 只通过内部端口请求平台操作。无业务库写权限，不能自行批准、发布产物或更新 Task |
| 引擎与工具 | 读取本次授权输入，在隔离范围内运行 | 不继承宿主环境中的密钥、数据库、其他任务目录和通用网络权限 |

Main 在启动时为 Platform 与 Worker 建立独立消息通道，只传给这两个子进程。端口握手校验协议版本、启动代际和授予的能力。Renderer 不能持有 Worker 端口。Platform 作为授权方校验每条内部命令关联的租约、执行与代际。不同进程共用操作系统账号时，进程分离主要提供故障隔离。文件和网络强制边界仍须由实际沙箱、受限身份与系统访问控制提供。

### 2.1 启动、关闭和恢复

1. Main 取得实例及数据目录锁。重复启动聚焦已有窗口。检查安装资源、协议和数据目录，启动 Platform。迁移前创建可校验备份，迁移失败进入恢复界面并保持调度关闭。
2. Platform 打开数据库，检查未结束的执行、命令、审批、文件和旧租约。Main 启动 Worker，按内置清单探测引擎并对账。允许已安全恢复的范围调度。旧实例是否仍在运行不明时，保留对应名额与目录。
3. 界面可以先显示启动进度。只有通过登录并取得对应授权才能加载工作台。引擎不可用时保留历史查询、配置诊断和可用文件下载。
4. 关闭最后一个窗口默认留在后台，显示托盘入口和运行提示。关窗注销相关事件订阅，不影响执行。再次打开需重建授权视图。显式退出时停止新领取，列出运行中、待确认和整理中的任务，提供留在后台或受控停止后退出。
5. 遇操作系统关机、休眠、断电或宽限期结束，尽可能记录最后可信事实。恢复后核对进程身份、开始时间、租约代际、命令回执与外部效果。时钟跳变、PID 复用、缺少心跳均不能单独证明已停止。远端模式退出客户端仅断开客户端会话。

| 故障 | 保留事实与恢复动作 |
|---|---|
| Renderer 崩溃、刷新或重载 | 销毁旧窗口订阅和临时文件授权。重新请求详情及游标后的事件，复用原受理键 |
| Platform 崩溃 | Main 暂停新操作并重启服务。Worker 停止获取新权限，保留有界的未确认事实。恢复后按来源键补报，缺失段显示缺口 |
| Worker 崩溃 | Platform 标记相关执行待核查，冻结占用。新 Worker 先报告旧进程与原生回执，再决定是否恢复观察 |
| Main 或整机退出 | 下次启动先检查残留实例和已发送命令。记录未知操作，禁止因应用重启自动重放 |

## 3. 共享 React 客户端和两种传输

### 3.1 客户端边界

`packages/client` 定义业务访问接口，`packages/react-app` 按产品模块组织组件与页面。Desktop 和 Web 的入口负责注入客户端、文件能力、路由环境及可选宿主功能。组件只接触业务 DTO 与用户动作。[PlatformClient](../../packages/client/src/index.ts) 现已覆盖任务提交/续聊/重跑、事件、审批、交付、身份与诊断等 30 余个方法（下列代码为其中的代表性节选），文件能力经 `HostFiles` 注入。类型来自 `@mofang/contracts/public`，操作语义见 [06 §3–6](./06-API-Architecture.md)。

```ts
export interface PlatformClient {
  submitTask(input: SubmitTask, key: string): Promise<TaskReceipt>
  getTask(taskId: string): Promise<TaskView>
  cancelTask(taskId: string, key: string): Promise<StopReceipt>
  watchSession(
    sessionId: string,
    afterEventId: string | null,
    receive: (frame: SessionFrame) => void
  ): () => void
  retryDelivery(input: RetryDelivery, key: string): Promise<DeliveryAttempt>
}

export interface HostFiles {
  chooseAndUpload(workspaceId: string): Promise<readonly InputRef[]>
  saveArtifact(artifactId: string): Promise<'saved' | 'cancelled' | 'started'>
}
```

`watchSession` 立即返回取消函数。底层尚未订阅完成时也可以取消。错误、重连、缺口、权限失效使用可区分的 `SessionFrame`。Web 交给浏览器下载管理后返回 `started`，Desktop 仅在写入并核验成功后返回 `saved`。用户取消另存不改变已交付事实。

| 用户动作 | Desktop 本机 | 团队服务与 Web | 一致性要求 |
|---|---|---|---|
| 提交任务 | `tasks.submit` 受限 IPC | `POST /api/v1/tasks` | 使用同一请求结构和幂等键，返回 Task、Session、Execution 编号 |
| 查看详情与停止 | `tasks.get`、`tasks.cancel` | `GET /api/v1/tasks/{id}`、`POST /api/v1/tasks/{id}/cancel` | 只采纳更新的投影修订。停止已受理与实际终止分开 |
| 时间线 | `sessions.watch`、`sessions.unwatch` | `GET /api/v1/sessions/{id}/events/stream` | 相同事件、会话顺序、游标归属和撤权处理 |
| 导入文件 | Main 选择后将字节流交给输入服务 | `POST /api/v1/workspaces/{id}/inputs` | 仅返回受控输入引用，校验归属、格式、数量、大小及期限 |
| 保存成果 | Main 打开另存对话框，按授权取流 | `GET /api/v1/artifacts/{id}/download` | 签发与取流均鉴权，禁止泄露存储内部地址 |
| 重试交付 | `deliveries.retry` | `POST /api/v1/executions/{id}/retry-delivery` | 只读取已封存的同一份源文件，禁止重新运行模型 |

### 3.2 页面状态与事件同步

- P01–P16 的路径与产品文档 07 一致。路由由共享应用注册，桌面窗口和浏览器分别提供导航实现。访问受限路由时清除已有敏感数据，服务端继续独立验证资源权限。
- 表单状态保留可编辑的目标、附件引用、版本与待提交请求键。提交超时重用原键，用户修改语义字段后再生成新键。查询缓存按平台实例、用户、资源和筛选范围分区，登录切换时清除旧订阅与缓存。
- 任务详情先读当前轮快照、授权消息与会话高水位，再补齐后续事件。消息和文件按轮显示。续聊引用当前轮次，停止绑定界面当前执行。事件按 `event_id` 去重，按 `sequence` 排序，旧 `revision` 不能覆盖新视图。消息增量按消息 ID 合并，未知版本只提示诊断。断线只更新连接提示。
- 每个登录上下文对同一会话共享一份订阅，最后一个观察者退出后释放。React 可通过 `useSyncExternalStore` 读取缓存快照。UI 允许合并高频重绘，持久化事件与审批、终态、文件记录保持完整。
- 授权撤销时 Platform 关闭流并阻止后续取流，客户端立即清空受限内容。缓存键和前端路由过滤仅用于展示隔离。

### 3.3 共享 Schema 与数据契约架构

Zod 定义跨进程和跨端数据。`packages/contracts` 的 `/public` 入口面向客户端、React 和平台，`/internal` 面向可信进程。内部协议可组合公共 DTO，反方向依赖禁止。TypeScript 类型从同一 Schema 推导，HTTP 描述从已注册路由导出。包组织见 [04 §4](./04-Project-Structure.md)，完整设计见 [08](./08-Schema-and-Contracts-Architecture.md)。

按 [ADR-0001](../ADR/ADR-0001-Public-API-Contracts-and-Multi-Transport.md)，普通公共操作用静态契约关联输入、回执、错误和幂等要求。Desktop 与 HTTP 分别建立可信上下文，共用应用操作。最初只有 `tasks.submit` 验证契约和隔离路由；现在桌面分发与 HTTP 路由同由 platform-host 的静态处理器表生成，`DesktopBridge` 经编译期覆盖断言与 `PlatformClient` 保持一致，运行时仍由 Preload 逐项暴露白名单。传输统一见 [AR-T09](../features/arch-refactor/03-Refactor-Plan.md)。

### 3.4 分层与职责

| 层 | 在任务提交中的职责 |
|---|---|
| React 编辑模型 | 容纳未选 Agent、正在上传、未填目标等状态。提交时提取有序引用 |
| 公共契约与传输 | 验证请求、受理回执、错误和事件。IPC 的信封与 HTTP 的请求头独立处理 |
| 应用与领域 | 复核访问权、幂等、固定版本和附件归属，事务内生成可见结果 |
| 内部契约 | 约束启动握手及后续 Worker 命令、租约、回执，不向页面导出 |
| 存储 | Drizzle 和 SQL 约束持久化数据，仓储映射业务需要的字段 |

### 3.5 各边界如何校验

启动查询 `getStatus()` 经固定 IPC 访问；业务操作经同一套受限桥接按操作名分发。Main 检查来源，Host 校验请求与发送消息，Main 按请求 ID 匹配，Preload 校验公共状态后交给 React。业务写入在前端校验用于反馈，在 Host 重新校验并从可信会话取得主体。返回前先裁剪字段再校验。传输解析失败不得直接暴露原始异常。

### 3.6 映射与授权

以任务详情为例，仓储读取执行记录与交付项，应用按授权组合 `TaskView`，宿主按传输协议编码。数据库时间在映射层转为 UTC 字符串。下载凭据、内部路径和原生句柄不得进入公共视图。职责划分见 [05](./05-Platform-Core-Structure.md)。

### 3.7 兼容与验证

固定版本握手和业务写入拒绝额外字段。可扩展读取只消费已声明字段。协议结构、事件内容和资源修订独立演进。未知事件不能推进已确认游标。使用 [06 §2](./06-API-Architecture.md) 的版本约定及 [08 §16–18](./08-Schema-and-Contracts-Architecture.md) 的样本验证变更。

## 4. 平台内部的模块化设计

### 4.1 依赖方向与装配

`apps/platform-host` 负责创建实例、装配适配器并提供进程入口。`packages/platform-core` 定义业务模块、应用用例和所需端口。`packages/storage` 依赖这些端口并实现事务、持久化与文件存储。业务规则不导入 Electron、HTTP、SQLite 或引擎 SDK。目录、模块名和包的公开入口见[程序目录架构 §2–5](./04-Project-Structure.md)。

| 领域模块 | 主要用例与记录 | 明确的协作点 |
|---|---|---|
| `identity`、`workspaces` | 初始化、登录、授权、撤权、空间归属、默认空间与输入引用 | 为所有入口提供 `ActorContext` 和资源校验。主体取自已认证会话 |
| `agents`、`catalog` | 草稿、不可变版本、平台会话、原生绑定、Profile、模型、工具与 Skill 版本 | 提交前解析预期版本，开跑前复核真实能力。配置只存凭证引用 |
| `tasks`、`execution` | 任务目标与投影、快照、调度、名额、租约、状态仲裁 | `submitTask` 用例协调多个模块同库提交。调度器只领取已提交命令 |
| `governance` | 操作授权、独立复核、批准消费、效果核查 | 以真实发起人、指定人、资源版本和参数摘要约束原请求。消费前重查当前权限 |
| `events`、`delivery` | 来源去重、会话序号、清单核查、文件来源、重传 | 原生完成产生事实，交付服务产生逐项结论，执行模块据此迁移 |
| `operations` | 诊断、审计、人工核查、限制与保留策略 | 核查结果交执行模块裁决，禁止绕过状态机写成功 |

每个模块只通过公开命令、查询或事件与其他模块协作。需要共同成功的写入使用同一个事务上下文。异步通知在业务事务中登记待投递记录，提交后发送。跨模块流程按业务动作归入 `packages/platform-core/src/application/`，领域不能反向调用应用层。宿主从 `@mofang/platform-core` 导入 `createPlatform`，存储包从 `@mofang/platform-core/dependencies` 引入接口类型。见[核心包详细设计](./05-Platform-Core-Structure.md)。

### 4.2 一次桌面任务的完整调用链

```mermaid
sequenceDiagram
    actor U as 成员
    participant R as React 应用
    participant M as Preload 与 Main
    participant S as Platform
    participant B as SQLite 与文件存储
    participant W as Worker
    U->>R: 选择表格助手 v3 和两份 CSV
    R->>M: chooseAndUpload
    M->>S: 受控流与空间 ID
    S->>B: 校验并保存输入与摘要
    S-->>R: 经桥接返回 InputRef
    R->>M: submitTask 与幂等键
    M->>S: 传递认证会话和请求
    S->>B: 原子受理并写入启动命令
    S-->>R: 经桥接返回 T-17、S-17、E-17
    R->>M: 订阅 S-17
    M->>S: 注册授权事件流
    W->>S: 领取任务并复核运行条件
    S-->>W: 租约、快照和受控输入
    W->>S: 接收回执、运行事件和终态证据
    S->>B: 记录正常结束，进入整理阶段
    W->>S: 提交本次候选文件及来源
    S->>B: 上传、复读、核验并登记正式文件
    S-->>R: 经订阅推送已交付
    U->>R: 保存 summary.csv
    R->>M: saveArtifact
    M->>S: 按当前授权读取正式文件
    S-->>M: 文件流和摘要
    M-->>U: 写入用户确认的目标
```

输入使用有上限的分块流和背压，限制缓冲区、数量与总字节。用户选定的绝对路径只留在 Main。导入后由平台生成新对象引用，原文件变更不替换已受理的输入。下载写入目标目录内的临时文件，校验完整后按用户确认的覆盖策略完成保存。权限撤销或保存失败清理不完整的本地副本，正式产物仍按保留规则管理。

## 5. 数据、调度与引擎扩展

### 5.1 本机持久化

- **写入边界。** Platform 统一执行数据库写事务，Worker 和界面经端口访问。启动时校验外键配置、数据库版本与剩余空间，并核实连接为 `journal_mode=WAL`、`synchronous=NORMAL`、`busy_timeout=5000`，取得一次空写锁以确保 WAL 伴生文件可写（并发打开争抢创建伴生文件时换新连接重试）。流式进度增量按 100 ms 窗口（上限 64 条）合并为一个短事务写入；其他消息、核对、审批、断连与关停前先刷新缓冲。打开期间主库旁存在 `-wal`/`-shm` 文件，备份前正常关库或使用一致性备份。NORMAL 下应用崩溃保持库一致，异常掉电可能丢失最近提交的事务。大文件传输、模型调用与人工审批均在数据库事务之外进行。2026-12-20 本机微基准（600 条进度，每条插入事件并推进会话游标）：回滚日志加 FULL 逐条 600 事务 / 4441 ms；WAL 加 NORMAL 逐条 600 事务 / 73 ms；WAL 加 NORMAL 每 10 条合并 60 事务 / 9.6 ms。集成测试另以会话变更回调计数验证同一窗口内的多条增量只提交一次。
- **受理与取消。** 首发事务写入 Task、Session、首轮消息、执行、快照及启动意图。续聊在原任务追加新轮，查重后核对上一轮已结案。系统、空间和引擎名额原子领取，各空间可并发运行不同任务。取消与发送权竞争同一执行修订。`sending` 之后回执丢失走核查，绝不根据超时重放。SQLite 采用短写事务和条件更新，服务端实现可采用行锁，二者须通过相同竞争测试。
- **文件一致性。** 正式文件先写独立对象、复读核验，再用短事务登记来源和交付结果。数据库提交失败时按尝试 ID 核查已存对象。重传仅针对可核实的同一文件，成功后更新原轮交付，保留原执行失败和当前轮结果。空间不足时优先保护待核查和待重传材料。
- **恢复。** 使用一致性备份机制取得数据库恢复点，同时保存关联对象版本、摘要和事件高水位。恢复时暂停调度，核对授权、租约及外部效果。切换至服务端存储须显式迁移并核对记录数量、关联与文件摘要，保留回退副本。本机数据库与团队数据库分别管理。

### 5.2 Runtime 与工具接入

Worker 组合根（`apps/worker/src/compose.ts`）按 `engine_kind` 注入适配器与探测，不读取进程全局；进程入口只接父端口并把显式选项交给它。首期使用 Codex App Server 和 Pi RPC，内置工厂注册表只包含已打包实现。两个适配器共用 [contract.ts](../../packages/runtime/src/adapters/contract.ts) 的生命周期、退出分类、进度与错误上限实现，以及 [engine-process.ts](../../packages/runtime/src/adapters/engine-process.ts) 的 JSONL 解码、RPC 客户端、环境清洗与可信路径检查。核心端口覆盖 `probe`、`open`、`bind`、`submit`、`observe`、`resolveApproval`、`interrupt`、`inspect`、`close`。原生消息先解码为版本化事实，Platform 按执行保存原生关联并提供本轮输入快照。Worker 按执行隔离运行状态、中断控制和诊断。引擎健康与任务结果分别上报。启动握手与内部通道的 `version` 固定为 1，不做版本协商：Main、Host 与 Worker 必须同版本发布。

| 扩展对象 | 实施步骤 | 发布前证据 |
|---|---|---|
| 新引擎 | 新增适配器、映射和工厂，登记能力与兼容范围，接入同一 Worker | 五态能力、接收回执、事件、停止、未知结果、文件交付、受限工具和真实样例 |
| 新工具或 Skill | 登记固定版本、用途、参数约束、允许资源与风险，受控入口复核当前授权 | 未绑定拒绝、撤权、参数变化、密钥过滤和重复回调 |
| 新业务模块 | 在平台增加模块，按需新增契约、应用用例、迁移及 React 功能目录 | 接口权限、回滚、旧客户端兼容和主流程回归 |
| 新存储实现 | 实现平台仓储、事务和对象存储端口，在组合根选择驱动 | 同一组唯一性、取消竞争、重传、备份恢复与来源完整性测试 |

工具授权无法可靠拦截时关闭对应敏感能力。Agent 版本只能引用受控工具及固定 Skill。引擎确认接收、确认终止和清单通过分别记录。停止回执与命令字段沿用平台架构 §7，界面不接触原生协议。

## 6. 桌面安全、发行与诊断

### 6.1 最小权限

- 窗口加载随安装包交付的可信页面。显式开启 `contextIsolation`、渲染器沙箱和 `webSecurity`，关闭 `nodeIntegration`。设置内容安全策略，限制导航、弹窗、外部链接和权限请求。Agent 回复和 Markdown 内容禁用可执行脚本及任意本地资源引用。
- IPC 按方法登记，校验来源窗口、主框架、可信源、会话代际、消息结构和负载大小。订阅与临时文件句柄绑定创建窗口和用户，窗口销毁或注销立即失效。主进程不转发原始事件对象给页面。
- 主进程对接系统凭证服务，Platform 只存安全引用。实际调用按最小范围获得短期能力，平台密钥不得进入模型输入、普通日志或引擎继承环境。若系统缺乏可接受的安全存储，禁用本地凭证持久化并提示限制。
- 引擎启动参数、可执行位置与环境按受控 Profile 解析。独立 `input/`、`work/`、`output/` 之外限制读写和网络。针对每个支持的操作系统实测沙箱、子进程树终止、符号链接与本机凭证隔离。验证不足时将能力标为 `unknown` 或关闭。

### 6.2 打包与升级

构建先生成共享包、Platform 与 Worker 入口，再生成 Main、Preload 和 Renderer。打包清单明确携带进程入口、迁移、静态资源、必要的原生依赖和校验摘要。使用实际发布包在无开发环境的目标机器验证启动、中文路径、安装目录只读及原生模块兼容。首期建议按获准配置发现预装引擎，未安装或版本不符时返回诊断。是否随包分发引擎需单独确认。

发布记录覆盖应用、Electron 内置运行时、原生模块、引擎、协议、操作系统、CPU 架构和沙箱组合。安装包签名并验证来源。升级先检查活跃执行、数据库兼容版本与备份，必要时延后安装。迁移失败停止投递，按兼容性选择恢复旧数据和旧包。首次发布可用手动升级验证回退路径。

诊断以 `trace_id` 和 `diagnostic_id` 贯穿窗口请求、进程消息、Execution、命令、引擎与交付尝试。采集启动耗时、队列等待、事件延迟、内存、磁盘、僵留进程、未知状态时长和交付失败原因。日志轮转、限制容量、脱敏并按访问者裁剪，诊断包需要明确的导出动作。

## 7. 从 Desktop 走向 Web

```mermaid
flowchart LR
    D[Desktop 入口] --> R[共享 React 应用]
    B[Web 入口] --> R
    R --> C[PlatformClient 与 HostFiles]
    C --> L[Desktop IPC]
    C --> H[HTTPS 与 SSE]
    L --> P[本机 Platform]
    H --> S[团队 Platform]
    P --> U[同一组平台用例与模块]
    S --> U
```

1. **桌面交付。** 先用受限 IPC 接入本机 Platform。共享 React 应用通过注入获取客户端和文件能力。用浏览器构建检查确保共享代码不会导入 Electron 或 Node 内置模块。
2. **团队服务。** 为同一 Platform 增加独立服务入口，建议使用 Fastify 提供平台架构 §11 的 HTTP 接口。主机只开放业务 API，Worker 在服务侧使用独立认证通道。远端桌面由 Main 持有服务会话并转发受限请求。连接失败时显示当前实例和断连状态，禁止静默切换到另一数据库重复执行。
3. **浏览器入口。** 增加 `apps/web`，使用共享 HTTP 客户端、浏览器文件控件与下载。建议同源部署，使用受保护的会话 Cookie、写请求防伪和来源校验，限制跨域访问。SSE 在会话失效时关闭。浏览器没有托盘、系统凭证代理或本机引擎管理权限。
4. **一致性。** 对同一版本的桌面和浏览器客户端回放同一任务样本。两端应得到相同授权、版本、状态、事件顺序、审批结果和文件摘要。应用端新增可选能力时携带协议版本，缺少必需能力时给出升级提示。

## 8. 验证计划与决策点

下列用例是对[测试验收方案](../product/05-Test-and-Acceptance.md)的桌面补充，均待执行。原 05 中的浏览器断开在首轮桌面测试用 Renderer 断开、窗口关闭和事件通道中断验证。正式 Web 发布时另跑浏览器用例。

| 编号 | 对应工作包 | 场景与通过证据 |
|---|---|---|
| DT01 | W00、W10 | 干净机器安装、重复启动、升级失败和回退。只有一个数据目录写入者，迁移失败不会投递 |
| DT02 | W01、W02 | Builder 发布，Member 使用，另一审批人单独登录。用户切换不泄露上一人数据，自批被拒。对应 J01、J04 |
| DT03 | W03、W04、W09 | 选择两份 CSV，提交后重载窗口。受理键找回同一任务，同名文件按执行隔离，另存取消不改变交付 |
| DT04 | W05、W06 | 两种真实引擎完成统一样例。关窗继续、重开补齐，撤权后旧流关闭。对应 T02、T08、T10 |
| DT05 | W04、W07 | 在领取、发送、停止时分别终止 Worker 或令设备休眠。未知执行不重放、不提前释放占用。对应 J03、J07 |
| DT06 | W08 | 非可信框架调用 IPC、未授权取流、受限工具、自批、批准后撤权均被拒，日志和文件无测试密钥 |
| DT07 | W09、W10 | 文件写入中断、磁盘满、重传、恢复备份。重传不增模型调用，恢复不重复产生外部效果。对应 J05、J08 |
| DT08 | W11 | 真实安装包复跑双引擎交付与停止，记录兼容矩阵和性能。多人试点另验跨设备认证与客户端退出后的任务运行 |

需先确认首发操作系统和 CPU 架构、试点是否需要不同设备同时使用、引擎安装方式与沙箱可行性。若共享服务是首次试点前提，连同服务鉴权、部署和双客户端验证纳入估算。保留期、并发、时限和恢复目标沿用 PRD 的待决项。

### 技术依据

- [Electron 进程模型](https://www.electronjs.org/docs/latest/tutorial/process-model)、[安全建议](https://www.electronjs.org/docs/latest/tutorial/security)、[UtilityProcess](https://www.electronjs.org/docs/latest/api/utility-process)、[进程间消息端口](https://www.electronjs.org/docs/latest/tutorial/message-ports)
- [React 外部状态订阅](https://react.dev/reference/react/useSyncExternalStore)、[Zod 运行时校验](https://zod.dev/basics)、[SQLite WAL 与检查点](https://www.sqlite.org/wal.html)
- [TypeScript 项目引用](https://www.typescriptlang.org/docs/handbook/project-references.html)、[pnpm 工作区](https://pnpm.io/workspaces)、[Electron Forge 构建生命周期](https://www.electronforge.io/core-concepts/build-lifecycle)

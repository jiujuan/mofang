# Schema 与数据契约架构设计

> Mofang · 2026-12-15 · R2 · Desktop MVP 优先，团队服务和 Web 复用公共契约
>
> [技术架构](./03-Technical-Architecture.md) · [程序目录](./04-Project-Structure.md) · [平台核心](./05-Platform-Core-Structure.md) · [API 架构](./06-API-Architecture.md) · [技术栈](./07-Technology-Stack.md) · [数据库设计](../data/01-Database-Schema.md)

> **目标态与现状**　§1 表格原以 W00 工作包为现状（只有启动查询、六类样本、健康检查与首迁移）；2026-12-20 现状是契约已覆盖 44 个操作、桌面分发注册 38 个、迁移 16 条，桌面分发与 HTTP 路由同由处理器表生成。表格右侧「仍需接入」按目标态保留，左侧按实际改写。已落地的偏离见 [ADR-0005](../ADR/ADR-0005-Landed-Design-Deviations.md)，核对清单见[架构审核 §7](../features/arch-refactor/01-Architecture-Audit.md)。

**下一阶段最有价值的工作，是完成从启动状态共享契约到完整业务共享契约体系的扩展。** 第一条需要真实贯通的业务路径是成员提交两份 CSV，取得任务回执，查看进度，在获得必要审批后下载 `summary.csv`。如果文件传输失败，成员只需重传原文件，历史执行记录仍然可查。

本文回答三类问题。新增字段放在哪里，哪些边界要验证它，如何证明一次变更能被旧客户端和当前平台正确处理。具体操作和字段语义由 [06](./06-API-Architecture.md) 维护，运行时以 [Zod 公共契约](../../packages/contracts/src/public/index.ts)和[内部协议](../../packages/contracts/src/internal/index.ts)为准。实施和验收顺序见[第 18 章](#18-mvp-实施范围与验收标准)。

## 1. 设计目标与适用范围

| 范围 | 当前可验证的内容（2026-12-20） | 仍需接入的能力（目标态） |
|---|---|---|
| Desktop 启动与业务 | `getStatus()` 及任务、事件、审批、交付、身份、诊断等操作经受限 IPC 分发；请求、响应、握手与幂等键按公共契约校验 | 团队服务与 Web 入口的同等能力 |
| 业务契约 | 44 个操作契约、v1 固定样本、公共读写结构、操作信封、错误码到 HTTP 状态映射，均由契约测试覆盖 | 按 [06 §3](./06-API-Architecture.md) 的 61 项目标目录补齐尚未定义的操作 |
| HTTP 工厂 | 通用工厂由桌面分发共用的处理器表生成，进程内可调用并导出 OpenAPI；最初只注册 `GET /health` | 团队服务启用后的远端身份、REST、SSE 与 WebSocket 兼容性 |
| 存储 | 业务表、16 条迁移、历史快照读写、升级与恢复路径 | PostgreSQL 方言与托管存储 |

文中“已运行”指当前调用路径能执行。“样本验证”指结构通过独立测试，未承诺对应页面或服务可用。“规划”指后续工作包的设计约定。HTTP、IPC、消息端口的物理封装可以不同，业务含义应一致。

## 2. Schema 核心架构原则

1. **同一业务输入只定义一次。** 在 `contracts/public` 写 Zod Schema，推导 TypeScript 类型。客户端、宿主和已启用的 HTTP 路由共同引用。OpenAPI 从已注册的路由导出。
2. **在可信边界独立做决定。** 前端校验缩短用户等待时间。Host 再次解析数据，以可信会话识别主体。应用层检查权限、前置条件和幂等记录。
3. **最小化公开数据。** 先依据角色构造可见视图，再解析并发送。禁止把数据库整行、原生请求或未知对象展开到公开响应中。客户端只消费解析后的结果。
4. **区分接收、执行和交付。** `202` 表示已受理。引擎正常结束、必交文件核验通过、用户另存成功分别记录。断线只改变可观察性。
5. **以固定样本验证演进。** 样本独立于编译期类型保存。修改 Schema 时同时检查历史输入、旧读者行为和当前输出，避免用新实现重新生成全部预期值。

## 3. Schema 分层与职责

下图展示目标调用关系。实线表示调用、映射或生成，虚线表示契约复用。实际启用范围以第 1 章为准。

```mermaid
flowchart LR
    Form[React 编辑草稿] -->|提交映射| Client[PlatformClient]
    Client --> Bridge[Desktop 固定 IPC]
    Client --> HTTP[团队服务 REST]
    Bridge --> Host[Host 解析与身份建立]
    HTTP --> Host
    Host --> Core[应用编排与领域裁决]
    Core --> Repo[仓储接口]
    Storage[Drizzle 适配器] -.实现.-> Repo
    Storage --> DB[(SQLite)]
    Public[contracts/public] -.-> Client
    Public -.-> Bridge
    Public -.-> HTTP
    Public -.-> Host
    HTTP --> Spec[OpenAPI]
    Private[contracts/internal] -.-> Host
    Private -.-> Worker[Worker]
    Host <-->|专用通道| Worker
```

| 模型 | 归属 | 允许表达的内容 | 典型错误 |
|---|---|---|---|
| 表单草稿 | `react-app/src/features/<feature>/` | 未填写、上传中、字段错误、编辑基准修订 | 将本机路径或未完成引用提交给平台 |
| 公共契约 | `contracts/src/public/` | 业务输入、可见结果、错误、授权事件 | 为不同入口复制同一 DTO |
| 私有协议 | `contracts/src/internal/` | 可信进程间的握手及后续命令、租约与证据 | 把内部消息转发给 Renderer |
| 领域模型 | `platform-core/src/<领域>/` | 权限规则、状态转换、业务不变量 | 将“结构合法”等同于“允许执行” |
| 物理模型 | `storage/src/sqlite/schema/` | 列、索引、外键、持久化约束 | 用 `$inferSelect` 充当公共 DTO |

## 4. packages/contracts 目录架构

[包导出](../../packages/contracts/package.json)仅开放 `@mofang/contracts/public` 和 `@mofang/contracts/internal`。`shared` 是包内目录。公共入口显式列出对外符号，底层文件直接引用需要的同层文件，避免经 `index.ts` 形成循环。

```text
packages/contracts/src/
├── shared/
│   └── fields.ts              基础标识、文本、修订、时间和摘要
├── public/
│   ├── platform.ts            启动状态与探活
│   ├── operation.ts           公共操作类型及输入输出推导
│   ├── tasks.ts               受理、回执、快照、操作契约、HTTP 映射及信封
│   ├── executions.ts          执行、任务结果和失败阶段
│   ├── events.ts              会话帧和已知事件版本
│   ├── approvals.ts           审批摘要、决定输入和结果
│   ├── deliveries.ts          交付项、文件及重传
│   ├── errors.ts              公开错误
│   └── index.ts               公共入口
└── internal/
    ├── bootstrap.ts           端口、握手和内部状态消息
    └── index.ts               可信进程入口
```

**依赖方向。** `shared` 仅使用本层与 Zod。`public` 可以复用 `shared`。`internal` 可以复用两者。反向引用和转导出受[工程边界检查](../../tooling/boundaries/check.mjs)约束。React、Client、Preload 和 Renderer 只引用公共入口。Desktop 的内部通信权限限于 Main。

**扩展方式。** 每个领域先增加一个文件。受理、查询和取消分别演进时，再将 `tasks.ts` 拆成 `tasks/submit.ts`、`tasks/view.ts` 和 `tasks/cancel.ts`，保持公共包名与导出稳定。只在多个场景语义一致时提取共享字段。身份、空间、Agent、配置等后续文件见 [04 §4](./04-Project-Structure.md)。

**操作契约。** 按 [ADR-0001](../ADR/ADR-0001-Public-API-Contracts-and-Multi-Transport.md)，[Operation](../../packages/contracts/src/public/operation.ts) 约束普通查询和命令。`submitTaskOperation` 引用已有 Zod Schema，`OperationInput` 和 `OperationOutput` 分别推导发送输入与成功结果。操作契约不注册路由，也不授予页面访问能力。

## 5. 公共基础 Schema

[基础约束](../../packages/contracts/src/shared/fields.ts)只处理跨边界能确定的形状。使用方还要验证资源是否存在、属于当前授权范围且仍有效。

| 字段 | W00 表示 | 映射与边界 |
|---|---|---|
| 资源 ID | 不含空白的非空字符串 | 不从前缀推断身份。启动握手的 `generation`、内部状态请求的 `id` 单独使用 UUID |
| `input_refs` | 有序 ID 数组，引用不接受路径分隔符和冒号 | 平台签发并复核归属、有效期、数量和摘要。不能据此拼接文件系统路径 |
| `revision`、`sequence` | 正整数 | 资源修订和会话顺序分别比较。禁止跨资源或跨会话排序 |
| 时间 | 带 `Z` 的 UTC 时间字符串 | 持久层使用毫秒整数，显示层按用户时区格式化 |
| `sha256`、`arguments_hash` | 64 位十六进制字符串 | 格式检查之外，平台需要重新计算或与冻结值比对 |
| 缺省与空值 | 缺省表示未提供，`null` 仅在声明可空时允许 | PATCH 只处理白名单字段。清除、未知或尚未发生的具体含义由操作决定 |

分页等结构待首个可执行列表接口确定后再提取。不同资源的下一页标识和会话事件游标不能混用。

## 6. 公共业务 Schema

六类样本统一保存在 [tests/fixtures/contracts/v1.json](../../tests/fixtures/contracts/v1.json)。这组数据围绕 `T-17`、`S-17`、`E-17` 展开，便于前端、服务端和测试人员核对同一事实。各样本代表独立场景或不同时点。

| 类别 | 可用 Schema | 样本键 | 可以验证的行为 |
|---|---|---|---|
| 受理请求和回执 | `submitTaskSchema`、`submitTaskRequestSchema`、`taskReceiptSchema`、`submitTaskResponseSchema` | `submit`、`submitHttp`、`receipt` | 只提交固定版本、目标和有序引用。回执区分任务、会话和执行 |
| 任务快照 | `taskViewSchema` | `queued`、`unconfirmed` | 初始无核查摘要。后续仍待核查时结果保持 `pending` |
| 会话事件 | `sessionFrameSchema` | `finished` | `EV-42` 的引擎结果为 `normal`，事件没有宣告交付成功 |
| 审批 | `approveSchema`、`rejectSchema`、`approvalDecisionSchema` | `approve`、`decision` | `Approved`、`Unused`、`NotSent` 可同时成立 |
| 文件清单与重传 | `deliveryListSchema`、`artifactSchema`、`retryDeliverySchema`、`deliveryAttemptSchema` | `transferFailed`、`retry`、`delivered` | 失败时保留必交项和空文件数组。重传成功可保留首次执行失败 |
| 统一错误 | `apiErrorSchema` | `versionConflict`、`accessDenied` | 区分需要刷新摘要与失权后停止访问 |

**联调路径。** 先以 `submit.input` 通过严格解析，再将 `receipt` 作为 `202` 的响应正文放入测试路由。客户端用 `task_id` 请求 `TaskView`，用 `session_id` 恢复会话，用 `execution_id` 对照交付尝试。后面三步目前通过固定数据核对，真实运行依赖 W04、W06、W09。

W00 采用可空文本承载 `run_summary` 和 `review_summary`，审批摘要只提供 ID 与状态。真实页面需要结构化摘要时，先确定按角色返回的字段和兼容方式，再扩充公开结构。`allowed_actions` 是可见提示，消费端只执行已登记且获准的动作。可选的 `action_blockers` 与它配套：平台下发 `continue` / `retry` 的判定代码，页面按代码解释禁用原因；代码块缺失时页面禁用对应动作并提示刷新，不从本地状态副本推导策略。该字段可选，旧样本仍能通过解析。

## 7. 内部通信 Schema

[启动消息定义](../../packages/contracts/src/internal/bootstrap.ts)复用公共状态结构。当前进程协作顺序如下。

```mermaid
sequenceDiagram
    participant M as Main
    participant H as Platform Host
    participant W as Worker
    M->>H: 启动内置宿主
    H-->>M: local.challenge 与实例 ID
    M->>H: local.prove 与签名
    H-->>M: local.verified 与认证结果
    M->>H: attach 与专用端口 A
    M->>W: attach 与专用端口 B
    W->>H: worker.hello
    H->>H: 核对 version 和 generation
    M->>H: desktop.request 与代际、操作和请求 ID
    H-->>M: desktop.reply 与对应结果
```

- `local.challenge`、`local.prove` 和 `local.verified` 使用版本 1。Main 使用系统保护的 Ed25519 私钥签署一次性挑战。Host 校验证明、实例绑定及成员权限，随后保留本轮会话。Main 确认绑定后启动 Worker。
- `attachPort` 固定 `version = 1`，`generation` 是本轮启动生成的 UUID。合法 UUID 仍需与本轮握手值一致。端口随消息单独传递并核对数量。
- `workerHello` 通过结构和代际检查后，Host 将 Worker 标记为 `ready`。握手失败关闭端口，端口关闭时标为 `offline`。Worker 就绪只证明通信可用。
- `desktopRequest` 和 `desktopReply` 约束已验证的 Main 与 Host 之间的普通操作。Main 核对连接代际、操作和请求 ID。Host 校验操作输入和结果，返回公共错误对象。
- 后续 `commands`、`leases`、`receipts`、`runtime-events` 和 `streams` 按 [06 §8](./06-API-Architecture.md) 接入。命令身份、执行租约、过期代际和来源去重由平台检查，禁止将启动 `generation` 充当执行授权。
- `worker.command` 的 `start` 计划只携带 `runtime`、`route`、`goal`、`instructions`、`context`、`execution_timeout_ms` 与 `approval_deadline_ms`；`context` 经严格结构裁剪为 `{ messages, current_message_id }`（消息最多 512 条）。执行身份、绑定、工具策略与工作区只留在宿主记录中，不再随计划下发；旧客户端发送已删除字段会被严格解析拒绝。

## 8. 前端表单 Schema

任务创建页 P04 规划在 `packages/react-app/src/features/task-create/`。草稿可包含尚未选择的 Agent、上传进度、字段错误和基准版本。页面只在确认提交时构造 `SubmitTaskInput`，不把整个草稿序列化。

| 用户操作 | 表单处理 | 交给平台的值 |
|---|---|---|
| 选择工作空间或 Agent | 更换目标时重新核对可用输入和发布摘要 | `workspace_id`、`agent_id`、`expected_agent_version_id` |
| 编辑任务 | 允许暂时留空，提交时拒绝全空白目标 | `goal` 和按需提供的 `instructions` |
| 选择两份文件 | 上传完成前禁止提交。保留用户排序和每项失败原因 | `input_refs` 仅包含已签发的有序引用 |
| 用户确认提交 | 调用 `submitTaskSchema.safeParse`。定位可公开的字段错误，保留草稿 | 使用解析结果构造意图，业务键由客户端单独保管 |
| 响应丢失 | 有回执时查原任务，缺回执时按原意图恢复 | 保持原业务键并生成新的尝试 ID |

编辑状态只需本地 TypeScript 类型时，无需创建第二份业务 Schema。复杂的步骤校验可在功能目录定义局部 `form-schema.ts`，复用公开输入约束。按钮禁用、客户端缓存和页面权限均不能替代平台复核。

## 9. Schema 与 TypeScript 类型推导

在契约定义旁使用 `z.input` 描述解析前的形状，`z.output` 描述解析后的可消费数据。其他包经公开入口按需导入类型或运行时值。已有 `platformStatus` 与 `platformStatusSchema` 指向同一对象，原调用方可以继续使用。

```ts
import { submitTaskSchema, type SubmitTask } from '@mofang/contracts/public'

export function readTaskInput(value: unknown): SubmitTask | null {
  const result = submitTaskSchema.safeParse(value)
  return result.success ? result.data : null
}
```

示例只演示未知数据的收窄。表单需要定位问题时保留 `safeParse` 的失败分支，在本地映射错误。`SubmitTaskInput` 和 `SubmitTask` 当前结构相同。引入默认值或转换时，核对调用端实际发送的 JSON、校验后结果及 OpenAPI 是否仍然一致。不可导出的单向转换放入映射函数。

## 10. Schema 与领域模型映射

[平台核心](./05-Platform-Core-Structure.md)按业务规则组织。`application/` 接收已解析输入和可信上下文，分别传给负责任务、授权和执行的领域。简短、无敏感信息的查询可以直接复用公开返回类型，如 [get-status.ts](../../packages/platform-core/src/application/get-status.ts)。

以 `tasks.submit` 的目标实现为例，收到同一份合法输入后，仍需完成以下判断。

1. 核对主体对当前空间和 Agent 的访问权限。主体由宿主提供，不能从用户输入读取。
2. 按 `(actor_id, operation, idempotency_key)` 核对已受理意图。摘要覆盖目标、固定版本、有序附件等影响结果的输入。同键同义查回原资源，同键异义返回 `KEY_CONFLICT`。
3. 新意图才核对当前发布版本、输入有效期和资源归属。发现版本变化返回 `VERSION_CHANGED`，保留用户编辑内容。
4. 在同一事务中保存任务、会话、执行、清单、首事件和启动意图。事务提交后才返回 `TaskReceipt`。真实领取、执行与交付由后续流程处理。

上述步骤是 W04 的验收要求。契约测试中的二次请求只验证键和输入保持一致，数据库去重、并发和回滚需要真实集成测试。

## 11. Schema 与 Drizzle 数据库模型映射

[Drizzle 配置](../../packages/storage/drizzle.config.ts)读取 `packages/storage/src/sqlite/schema/*.ts`。[当前表定义](../../packages/storage/src/sqlite/schema/identity.ts)包含用户与平台初始化状态。其余映射由[数据库表设计](../data/01-Database-Schema.md)约束。

| 持久层事实 | 应用层处理 | 对外可见值 |
|---|---|---|
| `platform_state` 有初始化记录 | 仓储只返回记录存在性 | `initialized` 布尔值，不暴露管理员和凭证 |
| `users.credential_ref`、`auth_version` | 认证适配器读取凭证引用，应用校验权限版本 | 仅向获准会话提供必要的身份字段和 `auth_version` |
| `tasks.result`、`executions.state` | 应用组合任务结果和历史执行状态 | 重传后可出现 `delivered` 与 `Failed` 并存 |
| 事件的 `payload_json` 和版本 | 按已登记的类型与版本解码、裁剪，保留会话顺序 | 返回类型化事件，隐藏原生消息和内部去重键 |
| `artifacts.object_ref`、文件摘要 | 核对清单、权限、可用性和保存期限 | 仅公开文件 ID、名称、摘要、来源等元数据 |

`$inferSelect`、`$inferInsert` 留在存储层。表变更通过可审查的迁移交付。读取旧快照时先解析历史结构，再映射当前投影。遇到未知版本或无效数据，保留受控诊断并停止依赖该数据的操作。不得把解析失败当成空清单或成功结果。

## 12. Electron IPC 数据校验

### 12.1 当前桌面请求链路

| 边界 | 代码与职责 |
|---|---|
| Renderer → Preload | [桌面客户端](../../apps/desktop/src/renderer/desktop-client.ts)实现状态、能力、工作空间和受理查询签名。[桥接接口](../../apps/desktop/src/bridge/public-api.ts)列出可用方法 |
| Preload → Main | [Main](../../apps/desktop/src/main/index.ts)验证目标窗口、主框架和来源。禁止页面指定任意通道 |
| Main → Host | [请求关联](../../apps/desktop/src/main/host-rpc.ts)登记回包与超时。[Host 分发器](../../apps/platform-host/src/desktop-dispatch.ts)复核会话并调用已注册操作 |
| Host → Main → Preload | Host 校验结果，Main 核对代际、操作和关联 ID，[Preload](../../apps/desktop/src/preload/index.ts)再次校验公共响应 |

Host 退出或窗口销毁时，Main 释放等待者。Host 退出后的下一次可信窗口调用可重新连接。已发出的写入如未收到回包，页面可用原受理键查询结果。`platformStatusSchema` 采用严格结构，新增字段时需要验证随同一版本发行的整个进程组合。

### 12.2 后续业务操作

`tasks.submit` 是第一个信封样本。受控桥接根据固定方法选择 `operation`，不向 Renderer 提供通用分发器。`submitTaskRequestSchema` 包含 `schema_version`、`operation`、`request_id`、`idempotency_key` 和 `input`。成功与失败响应都携带 `request_id` 和平台生成的 `trace_id`。

| 业务结果 | IPC 信封 | HTTP 映射 |
|---|---|---|
| 受理 | `ok: true` 与 `data: TaskReceipt` | `202` 和直接的 `TaskReceipt` 正文 |
| 输入或权限拒绝 | `ok: false` 与 `error: ApiError` | 对应错误状态码和直接的 `ApiError` 正文 |
| 没有收到回执 | 保留原意图和请求上下文 | 查原任务或在同一主体与实例下用原键恢复 |

状态查询与其他普通操作共用固定版本的信封。文件传输和订阅使用各自的通道和释放机制。

## 13. Fastify 与 OpenAPI 集成

[HTTP 工厂](../../apps/platform-host/src/transports/http/index.ts)统一安装校验器、序列化器、Swagger 转换和插件。业务插件在所属作用域使用 `withTypeProvider<ZodTypeProvider>()`，声明操作名、路径参数、查询、头、正文以及各状态码的响应。服务端通过认证、来源校验和资源授权后调用同一应用入口。

| `tasks.submit` 目标映射 | 契约来源 |
|---|---|
| `POST /api/v1/tasks` 的请求头 | `submitTaskHeadersSchema` 提取 `x-request-id` 和 `idempotency-key`。普通 HTTP 头可共存 |
| 请求正文 | `submitTaskSchema`，与 IPC 的 `input` 相同。身份、路径和自定义运行参数不能通过附加字段传入 |
| 受理响应 | `taskReceiptSchema`。测试路由返回固定样本，正式路由必须先提交事务 |
| 错误响应 | `apiErrorSchema`，列出该操作真实可能返回的错误状态码 |

**当前实现。** [隔离 HTTP 测试](../../tests/integration/contracts.test.mjs)按 `submitTaskHttp` 注册测试路由，用 `inject()` 验证受理回执、模拟版本冲突、缺少业务键、额外字段与非法响应。`submitHttp` 是独立于运行时定义的 v1 预期值。该插件只存在于测试中。默认 [OpenAPI 导出脚本](../../apps/platform-host/src/export-api.ts)从工厂获得已就绪的规范，输出 `apps/platform-host/openapi.v1.json`，无需监听端口。探活响应直接引用 `healthResponseSchema`。

**后续启用。** 将已经实现并获准发布的操作加入正式路由和测试预期。按 `operationId` 核对路径、必填头、响应码和媒体类型。规范不包含内部协议、凭证或路由测试替身。导出文件由脚本生成，避免将手工修改作为契约来源。

## 14. SSE 与 WebSocket 事件契约

### 14.1 同一任务的多轮时间线

V1.0 续聊契约设计见 [API 操作目录](./06-API-Architecture.md)。首发与续聊回执用 `turn_id` 区分同一任务和会话的多轮，消息和执行事件携带轮次归属。新增最终消息、待用户补充、按执行停止及按轮查询交付的契约样本。现有单轮样本继续作为兼容基线，旧客户端无法解析新枚举或版本时按当前兼容策略刷新或提示升级。

[事件契约](../../packages/contracts/src/public/events.ts)已定义五种帧。W00 只识别 `runtime.finished` 的 v1 事件内容。下面的消费行为用于指导 W06 接入客户端，当前没有运行中的业务流服务。

| 帧 | 结构与处理规则 |
|---|---|
| `event` | 按 `event_version` 和 `event_type` 选择载荷。按 `event_id` 去重，按同一会话 `sequence` 应用。`task_revision` 只与对应任务修订比较 |
| `snapshot` | 从 `snapshot` 读取授权 `TaskView` 及 `event_cursor`。成功采用不倒退的视图后记录高水位 |
| `gap` | 校验 `from_sequence` 不大于 `to_sequence`。提示缺失区间，必要时根据可信快照恢复 |
| `access_revoked` | 仅接收原因，停止展示和重连，丢弃缓冲，释放文件句柄并清空受限缓存 |
| `heartbeat` | 只更新连接活性，游标和业务状态不变 |

例如已应用 `EV-42` 后先收到序号 44，客户端应暂存该帧，从 42 补读 43，连续应用后再推进到 44。SSE 通过 `Last-Event-ID` 续传，历史分页使用 `after_event_id`，本机通过受控 MessagePort 实现相同语义。未知类型或版本触发诊断和快照同步，不能跳过缺口或推断成功。

### 14.2 跨资源通知

后续 `notifications.ts` 按 [07 §4](./07-Technology-Stack.md) 设计订阅、取消、确认、失效、撤权和错误帧。主题由白名单控制，身份由服务端会话决定。只传获准标识和修订提示。订阅确认后重读授权视图，合并失效提示。断线后重新鉴权。列表失效不直接改变审批决定、时间线或任务终态。

连接、缓冲和游标归属 `packages/client`。多个组件观察同一会话时共享连接，最后一个观察者离开即释放。切换实例、退出或撤权后，以会话代际丢弃旧响应。服务端还需落实帧大小限制、背压和发送前复核。

## 15. 统一错误与校验失败处理

[ApiError](../../packages/contracts/src/public/errors.ts) 要求 `code`、`phase`、`message`、`diagnostic_id`。字段错误 `field_errors` 和恢复提示 `next_action` 按需提供。客户端根据代码选择本地动作，未知代码保留安全提示，禁止执行服务端传入的任意指令。

| 失败位置 | 对外动作 | 验证方式 |
|---|---|---|
| 表单编辑 | 标注有问题的字段，保留输入 | 覆盖空白目标、上传未完成和版本变化 |
| HTTP 校验 | 结构非法返回 `400 MALFORMED_REQUEST`，未知字段名和原始值不回显 | 注入多余字段、缺失业务键 |
| 响应序列化 | 未预期的响应错误返回 `500 INTERNAL_ERROR` 和诊断编号 | 注入缺少必填字段的回执，检查无原始数据或堆栈 |
| 业务冲突 | `VERSION_CHANGED` 重新核对版本，`KEY_CONFLICT` 核对旧意图，`DECISION_CONFLICT` 读取已生效决定 | W01–W08 随对应业务接入真实冲突测试 |
| 内部握手 | 非法版本、错误代际和异常端口拒绝连接，公共视图只显示可用状态 | 启动协议测试、桌面冒烟及后续故障注入 |
| 写操作结果不明 | 原任务核查，原键恢复，禁止自动重跑 | 断开回执后检查数据库只产生一次副作用 |

当前 HTTP 工厂对校验与未预期异常提供受控回退。正式操作需显式映射领域错误和允许公开的字段名。诊断记录使用操作名、阶段、请求及追踪标识等获准字段，禁止写入令牌、宿主路径、SQL、原始异常载荷、审批参数或文件正文。

## 16. Schema 版本管理与兼容策略

| 标识 | 管理对象 | 演进规则 |
|---|---|---|
| 启动协议 `version` | 同步发行的可信进程握手与 Worker 内部通道 | 固定版本 1，不做协商：Main、Host 与 Worker 必须同版本发布，部署前验证三者的组合 |
| `schema_version` 与 `/api/v1` | 业务信封与公共接口主版本 | 新必填字段、删除字段、改变含义或类型需要新主版本及明确迁移期 |
| `event_version` | 某类持久化事件的载荷 | 新旧解析器并存，历史回放按事件自身版本解析 |
| `revision`、`task_revision` | 业务资源及其投影 | 控制并发和防止旧视图覆盖新结果 |
| 数据库迁移编号 | 表和索引的持久化版本 | 独立评估升级、数据回填、回退及历史记录兼容性 |

- **写入。** 使用严格对象拒绝未知业务字段。新客户端向旧服务端发送可选字段前，先确认服务端支持或协商版本。
- **读取。** 允许扩展的业务视图使用 `z.object`，旧读者只获得已声明字段。不可识别的枚举值可能导致解析失败，需要单独设计降级策略。启动状态、固定控制帧和 IPC 外层信封采用严格结构。
- **变更流程。** 先确定兼容级别和受影响的客户端，再更新 Zod、旧版样本、新增样本、映射和测试。保留上一版可独立运行的样本。正式发布前对照启用操作检查 OpenAPI 差异，补充不在 HTTP 规范内的帧和进程协议测试。

## 17. Schema 契约测试与工程检查

在仓库根目录运行以下命令。单跑 `test:contracts` 或 `test:integration` 前要先构建，因为测试读取 `dist/`。

| 命令 | 当前验证范围 | 尚需单独验证 |
|---|---|---|
| `pnpm check` | ESLint、包与契约层次检查、项目引用、构建、单元、契约和集成测试 | 当前不包含桌面冒烟、打包、OpenAPI 全量兼容性比较 |
| `pnpm test:contracts` | [公共契约测试](../../tests/contracts/public.test.mjs)、[操作映射测试](../../tests/contracts/operations.test.mjs)与[内部协议测试](../../tests/contracts/worker.test.mjs) | 真实授权、并发事务、执行与交付证据 |
| `pnpm test:integration` | [SQLite 与启动](../../tests/integration/bootstrap.test.mjs)、[HTTP 与 IPC 结构复用](../../tests/integration/contracts.test.mjs) | 真实业务 IPC 往返和远端网络部署 |
| `pnpm api:export` | 默认工厂导出 OpenAPI 3.1，核对启用路径 | 历史规范的自动破坏性差异检查待接入 |
| `pnpm test:e2e:desktop` | 本地构建、临时用户目录、隐藏窗口就绪检查 | 正式安装产物、升级和回退见[开发指南](../../DEVELOPMENT.md)及[验收方案](../product/05-Test-and-Acceptance.md) |

评审新操作时，核对成功、非法输入、重复、越权和响应异常样本。复用相同语义输入验证 IPC 和已启用的 HTTP 适配器。契约测试验证形状，集成测试验证授权和副作用，端到端测试验证真实用户结果。新增路由时更新默认 OpenAPI 路径清单，隔离测试路由不得进入该清单。

## 18. MVP 实施范围与验收标准

### 18.1 从启动状态共享契约到完整业务共享契约体系

当前已经具备启动查询和首批可执行契约样本。下一步按[研发实施计划](../product/04-Implementation-Plan.md)的工作包，把每一组样本接入真实的客户端方法、Host 适配、应用操作、存储和页面。每完成一组，分别记录结构、传输、业务结果三个层面的验证证据。

| 工作包 | 接入顺序与交付内容 | 验收依据 |
|---|---|---|
| W00 基础工程 | 已实现启动查询、握手、六类 v1 样本、正反例和隔离 HTTP 验证 | 可运行第 17 章的本地检查。业务执行与部署验收另行记录 |
| W01 身份与授权 | 增加 `auth`、`members`、`workspaces`，先贯通获准身份视图和失权清理 | 角色字段裁剪正确，账号切换后旧请求、缓存和订阅不再可见 |
| W02–W03 Agent 与输入 | 接入 `catalog`、`agents`、`profiles`、`files`，建立 P04 编辑模型和可提交引用 | 固定版本变化会提示重新确认，跨空间、过期和未完成的引用被拒绝 |
| W04 任务受理 | 接入 `tasks.submit`、`tasks.get`、列表与受理事务。优先打通 Desktop IPC | 同一意图受理一次，回执丢失可查回。失败时无残留启动命令，`202` 后可查询原任务 |
| W05–W06 执行与会话 | 补齐内部命令、租约、证据和会话事件，按已启用传输接入时间线 | 重复事件不重复展示，断线不重跑，缺口明确，未知版本可恢复 |
| W07–W08 停止与审批 | 接入取消回执、停止证据、审批查询、决定和一次性消费 | 受理停止与实际停止分开。拒绝自批，撤权后不能继续消费，重复决定不重复执行 |
| W09–W10 交付与恢复 | 接入真实清单、核验、重传、短效授权、历史快照及清理 | `DA-1` 传输失败后只创建 `DA-2`。文件可下载，原执行保持历史结果，未新增模型调用 |
| W11 试点及团队服务启用前 | 对照 [06 §3](./06-API-Architecture.md) 的 61 个目标操作核实本次启用清单，补足远端身份、REST、SSE、WebSocket 和升级兼容性验证 | 对同一授权范围，本机和已启用的远端入口返回一致业务事实。打包应用和旧版客户端有独立验证记录 |

### 18.2 第一条完整业务链路的完成条件

1. 成员在 P04 选择已发布的 Agent 和两份 CSV，确认后发出一次提交。模拟响应丢失，恢复后仍得到同一任务、会话和执行编号。
2. P05 读取授权快照。P06 从确认位置续传事件。未知版本、缺口或断线不会让任务被错误标记为完成或失败。
3. 需要审批时，P07 只展示获准摘要。决定与消费分开记录。重复决定、撤权和过期不能造成第二次效果。
4. 引擎正常结束后模拟 `summary.csv` 传输失败。P08 保留必交项和错误，重传复用同一来源，成功后可下载并核对摘要。用户取消另存不改变平台交付事实。
5. 沿原任务、执行和诊断编号可追溯到授权记录和交付尝试。公共响应、日志及样本中均无凭证、原生句柄或宿主路径。

上述条件用于验收业务扩展。现有固定样本和启动冒烟只覆盖其中的结构与基础通信。运行证据按[测试验收方案](../product/05-Test-and-Acceptance.md)随工作包补齐。

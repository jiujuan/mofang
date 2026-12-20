# Multi-Agent Platform API 架构设计

> 2026-12-15 · 设计稿 R2 · Desktop MVP 优先 · 公共契约 v1、Worker 协议 v1
>
> [PRD](../product/01-Product-Requirements.md) · [产品模块与 16 个页面](../product/07-Product-Modules-and-Features.md) · [业务流程](../product/06-Business-Flows-and-Concepts.md) · [平台架构 §11](./02-Platform-Architecture.md) · [技术架构](./03-Technical-Architecture.md) · [核心包目录](./05-Platform-Core-Structure.md) · [数据库表与字段](../data/01-Database-Schema.md)

> **目标态与现状**　§3 的操作目录是 61 项设计目标（表格实列 61，早期正文的「57」已作废），当前契约定义 44 个操作、桌面分发注册 38 个。桌面分发与 HTTP 路由同由 platform-host 的静态处理器表生成；`tasks.retry` 已落地，不再属于「首期不提供」范围。已落地的偏离见 [ADR-0005](../ADR/ADR-0005-Landed-Design-Deviations.md)，核对清单见[架构审核 §7](../features/arch-refactor/01-Architecture-Audit.md)。

桌面成员提交任务时，`tasks.submit` 只等待任务受理事务提交。随后凭 `task_id` 查询结果，凭 `session_id` 订阅事件，凭 `execution_id` 核对一次运行和交付。**引擎结束、文件校验通过、成员另存成功分别记录。** §3 可按页面查接口，§4–7 说明执行与异常语义，§8 提供内部协议，§9 把业务操作映射到表和验收用例。

## 1. 调用边界与工程归属

```mermaid
flowchart TB
    UI[共享 React 页面] --> C[PlatformClient 与 HostFiles]
    C --> D[Desktop 受限桥接]
    D --> M[Electron Main]
    M -->|本机 IPC 与消息端口| H[Platform Host]
    M -.->|团队模式 HTTPS 与 SSE| HTTP[服务端传输适配]
    C -.->|后续 Web| HTTP
    HTTP --> H
    H -->|认证主体与已校验输入| A[platform-core 应用操作]
    A --> DB[(业务数据与事件)]
    A --> F[(受控文件存储)]
    W[独立 Worker] <-->|内部命令与证据| H
    W --> R[Codex 或 Pi Adapter]
```

| 位置 | 职责和约束 |
|---|---|
| `packages/contracts/src/public/` | 保存操作名、请求、响应、业务错误、事件帧的版本化 Zod 结构。TypeScript 类型和团队 HTTP 描述从这里派生 |
| `packages/client`、`packages/react-app` | 将 `submitTask`、`watchSession` 等客户端方法映射到操作名。状态视图按服务端修订更新，文件访问用 `HostFiles` |
| `apps/desktop` | Renderer 仅调用明确的方法。Preload 不暴露任意通道，Main 校验窗口、主框架、来源、会话代际和流句柄，拥有文件选择与另存能力 |
| `apps/platform-host/src/transports/` | `desktop/`、`http/` 解析传输格式，建立可信 `actor`，调用同一个核心入口。`worker/` 单独验证 Worker 身份、实例和租约 |
| `packages/platform-core/src/application/` | `createPlatform` 返回按领域组织的 API。应用层检查资源权限、业务前置条件及事务，使用 `@mofang/platform-core/dependencies` 声明的接口 |
| `packages/contracts/src/internal/`、`apps/worker` | 只传命令、租约、授权请求、运行证据和文件流。原生协议、凭证、实际路径和数据库访问能力均不向页面开放 |

本机应用不要求启动 HTTP 监听。下文 HTTP 映射用于团队服务及后续 Web 的兼容设计。桌面本机直接使用等价业务结果。远端断连后保留原实例标识与请求键，禁止自动切往本机再次提交。完整产品约束沿用 PRD R2，显式 Agent 使用授权、独立审批以及试点部署范围仍依产品决策确认。

### 1.1 已实现范围和联调基线

启动查询 `getStatus()` 通过固定 IPC 返回 `PlatformStatus`，其余业务操作经桌面分发与 HTTP 处理器表按操作名注册。`GET /health` 是 HTTP 工厂的探活路由，团队服务入口默认本机不开监听；本地 Web 的回环 HTTP 是 R2 另立的设计，实现按 v0.2.1.1 P5 推进（见 [ADR-0005](../ADR/ADR-0005-Landed-Design-Deviations.md)）。§3 的 61 个业务操作是目标目录，§2 的信封用于业务操作。启动协议中的 `id`、`version` 和直接返回的状态保留独立语义。

W00 以 [公共 Zod 入口](../../packages/contracts/src/public/index.ts)和[可执行样本](../../tests/fixtures/contracts/v1.json)验证受理、状态快照、事件、审批、交付清单和错误。按 [ADR-0001](../ADR/ADR-0001-Public-API-Contracts-and-Multi-Transport.md)，[任务操作契约](../../packages/contracts/src/public/tasks.ts)以 `submitTaskOperation` 关联操作名、输入、成功回执、公开错误和幂等要求。IPC 信封引用该契约，隔离 HTTP 测试路由通过 `submitTaskHttp` 取得完整路径、方法、请求头和成功状态。测试路由不进入默认工厂或交付清单。各操作的实现与验收进度见 [08 §18](./08-Schema-and-Contracts-Architecture.md)。

## 2. 公共契约

### 2.1 请求、返回与版本

传输字段使用 `snake_case`，TypeScript 调用方法可使用 `camelCase`。`operation` 只用作已注册方法的路由标识。以下结构表示受限桥接校验后传给平台的内部信封。Renderer 无权传入身份、租约或原生运行句柄。

```json
{
  "schema_version": 1,
  "request_id": "req-17-1",
  "operation": "tasks.submit",
  "idempotency_key": "submit-17",
  "input": {
    "workspace_id": "W-3", "agent_id": "table",
    "expected_agent_version_id": "table-v3",
    "goal": "合并两份表格，保留全部记录，输出 summary.csv",
    "input_refs": ["input-a", "input-b"]
  }
}
```

- HTTP 路径前缀为 `/api/v1`，请求正文对应 `input`，资源 ID 按目录放在路径中。`request_id` 对应 `X-Request-Id`，`idempotency_key` 对应 `Idempotency-Key`。一次网络尝试一个 `request_id`，同一提交意图使用同一幂等键。平台生成可信 `trace_id`，通过响应元数据或 `X-Trace-Id` 返回。
- IPC 返回 `{request_id, trace_id, ok, data}` 或 `{request_id, trace_id, ok, error}`。HTTP 成功直接返回 `data`，失败返回 §7 的错误对象。文件流和订阅帧使用独立通道。表中 `200` 表示查询或同步成功，`201` 表示已创建，`202` 表示已受理，`204` 表示成功无响应体。IPC 用同样的结果类型，不让页面推断 HTTP 状态。
- ID 是不透明字符串。UTC 时间在线路使用带 `Z` 的时间字符串，持久层转换为整型毫秒。字节数为非负整数，布尔值使用 JSON 布尔类型。字段缺省表示未提供，`null` 只在声明可空时表示未知、尚未发生或明确清除。PATCH 仅允许白名单变更字段，忽略未提交字段，拒绝越权覆盖。
- `schema_version`、`event_version`、业务记录 `revision` 各自演进。增加可选输出字段应允许旧客户端忽略，未知写入字段明确拒绝。新必填字段及不兼容的含义变更引入新主版本。启动握手比较协议版本和最低兼容能力。未知事件显示诊断提示，不能据此改变终态。

### 2.2 身份与访问权

初始化使用部署负责人持有的一次性证明。凭证由认证适配器处理，返回的会话对象由 Main 或团队服务保管。Web 建议同源安全 Cookie 与写请求来源校验。登录、登出、切换实例时清理旧订阅、缓存和文件句柄。禁用账号或撤权提升权限版本并通知活跃连接，服务端在实际操作前复核权限。授权无法确认时暂停受限操作。

| 角色或主体 | 最小可见范围 | 受限内容 |
|---|---|---|
| Member | 本人的空间、已获使用权的 Agent、本人任务、输入与文件 | 无权覆盖 Profile、借用其他用户附件或批准本人高风险操作 |
| Builder | 获权编辑或发布的 Agent、可绑定目录和失效原因 | 维护权不授予读取其他成员使用结果的权限 |
| Approver | 分配给本人的操作、风险、影响、期限、参数摘要和决定 | 不返回完整目标、工具原文及文件。决策请求不可修改参数 |
| Admin | 成员、运行配置、限制和获准审计元数据 | 管理权不能代替 Agent 维护权和业务内容读取权 |
| 获核查授权的人员 | 指定执行的脱敏证据、核查记录及可提交结论 | 缺少证据时保留待确认。运维职责沿用当前账号授权 |

### 2.3 幂等、并发与列表

- 受理、发布、创建、审批、取消、重传及其他可重试写入带业务键。登录、登出和一次性初始化按认证协议处理。取流凭据按短效单次授权处理，禁止从普通请求记录重放凭据。上传使用受控上传标识和内容摘要，断流不生成可提交引用。
- 幂等键在用户确认业务意图时生成，与目标实例、操作、固定版本和有序输入一起保留。组件重渲染、请求拦截器、重送逻辑、客户端与传输适配层都不能替换该键，也不得静默重放写操作；每次网络尝试另行生成新的 `request_id`。响应丢失时，有原任务编号先查该任务；没有回执需按原键核实时，先确认当前身份与目标实例仍匹配，再只换 `request_id` 重送同键同输入。修改目标、指令、版本、附件顺序等影响结果的字段，须用户确认新意图后再换键；用户明确要求再执行一次同样任务也属于新意图。`202` 仅表示受理：提交后凭 `task_id` 查询、凭 `session_id` 观察时间线、凭 `execution_id` 核对运行与交付；停止请求获受理后仍需等待实际停止证据。
- 服务端先认证并核对当前资源范围，再按 `(actor_id, operation, idempotency_key)` 查重。摘要覆盖规范化路径参数、目标、固定版本、有序附件引用和其他影响结果的输入。同键同义返回原资源标识及当前允许的视图，同键异义报 `KEY_CONFLICT`。重送已受理的 v3 任务不可因 v4 已发布而新建任务。保留窗口须覆盖离线重连、任务存续和恢复核查。清理请求记录前留存必要去重依据。
- 可变资源的更新传 `expected_revision`，首次创建无此值。发布同时校验草稿修订和预期活动版本。重复操作先按业务键读取既有结果，再对首次变更新增版本检查。取消允许从过期页面提出，由服务端重读当前执行作条件更新，返回真实结果。
- 列表使用 `limit`、`cursor`，建议默认 30、上限 100，后续按试点确定。返回 `{items, next_cursor}`，末页 `next_cursor=null`。按授权范围过滤后再分页。任务按 `updated_at DESC, id DESC` 排序，游标绑定主体、实例、过滤条件和排序边界，条件变更重新取首页。时间线按会话序号升序，另用 §5 的续传游标。

## 3. 操作目录与页面映射

下表的操作名供客户端适配和内部追踪使用。HTTP 路径省略 `/api/v1`。输入栏 `?` 表示可选字段，修改操作另遵守 §2 的版本与幂等要求。读接口只在鉴权后返回允许字段，列表通用分页不再逐项列出。

### 3.1 登录、成员与工作空间 · M10、M01

| 页面 | 操作名 | HTTP | 主要输入与前置条件 | 成功结果 |
|---|---|---|---|---|
| P01 | `auth.bootstrap` | `POST /bootstrap` | 初始化证明、登录名、展示名、凭证登记材料。实例未初始化 | 201 首管理员 ID，重复初始化冲突 |
| P01 | `auth.login` | `POST /login` | 登录名、受控认证证明 | 200 用户摘要、角色、授权版本和有效期 |
| P01 | `auth.me` | `GET /me` | 当前会话 | 200 `user_id, roles, auth_version, instance_id` |
| P01 | `auth.logout` | `POST /logout` | 当前会话 | 204 注销、关闭订阅和临时凭据 |
| P14 | `members.list` | `GET /members` | 管理授权，`status?, role?` | 200 角色、状态及修订号 |
| P14 | `members.create` | `POST /members` | `login_name, display_name, roles` 及开通方式 | 201 成员 ID、开通结果 |
| P14 | `members.update` | `PATCH /members/{id}` | `roles?, status?, reason`，变更角色或紧急停用 | 200 新修订与授权版本 |
| P14 | `grants.list` | `GET /agents/{id}/grants` | 对该 Agent 的委派权 | 200 已授动作、目标用户和到期时间 |
| P14 | `grants.put` | `PUT /agents/{id}/grants/{user_id}` | `actions, expires_at?, reason`，仅可授予有委派权的动作 | 200 目标成员当前授权集合与修订 |
| P14 | `grants.revoke` | `DELETE /agents/{id}/grants/{user_id}` | 撤销该用户对此 Agent 的显式授权，检查预期授权版本 | 204 失效通知与审计已登记 |
| P02 | `home.get` | `GET /home` | 已认证用户 | 200 默认空间、最近任务、异常、待确认摘要和无可用 Agent 指引 |
| P03 | `workspaces.list` | `GET /workspaces` | 本人资源 | 200 空间及任务、交付汇总 |
| P03 | `workspaces.create` | `POST /workspaces` | `name`，所有者取当前主体 | 201 空间、修订号 |
| P03 | `workspaces.rename` | `PATCH /workspaces/{id}` | 所有者、`name` | 200 更新后的空间 |

首次登录通过唯一约束建立默认空间，`home.get` 只读取。Agent 授权集合建议按该 Agent 的 `revision` 并发控制，写集合时按动作逐项记录 `grants` 并同步增加 Agent 修订。撤销接口通过 `If-Match` 传入等价修订值，IPC 用 `expected_revision`。委派人及默认可见范围按 PRD 评审结果确定。

### 3.2 运行能力和 Agent 发布 · M07–M09

| 页面 | 操作名 | HTTP | 主要输入与前置条件 | 成功结果 |
|---|---|---|---|---|
| P12 | `profiles.list` | `GET /runtime-profiles` | `engine?, status?` | 200 版本、健康、能力、兼容结论及失效原因。运维授权范围内附实例状态和受影响执行摘要 |
| P12 | `profiles.create` | `POST /runtime-profiles` | Admin，`name, engine, spec`，仅用安全引用 | 201 Profile 与配置版本 |
| P12 | `profiles.update` | `PATCH /runtime-profiles/{id}` | `spec?, status?, reason` | 200 新配置版本或启停状态，保留旧绑定 |
| P12 | `profiles.probe` | `POST /runtime-profiles/{id}/probe` | `profile_version_id` | 200 探测编号、版本组合、健康及五态能力 |
| P12 | `profiles.close` | `POST /runtime-profiles/{id}/close` | `instance_id, reason`，预先核对受影响执行 | 202 `close_request_id, instance_id, command_ids[]` 与受影响范围，终止结果通过 `profiles.list` 核对 |
| P12 | `models.list` | `GET /models` | 可见范围 | 200 别名、版本与状态 |
| P12 | `models.create` | `POST /models` | `name, spec`，仅引用已登记凭证 | 201 模型版本引用 |
| P12 | `models.update` | `PATCH /models/{id}` | `status?, spec?, reason` | 200 配置修订与有效状态 |
| P13 | `tools.list` | `GET /tools` | `capability?, status?` | 200 用途、参数模式、风险与可绑定版本 |
| P13 | `tools.create` | `POST /tools` | `name, spec`，包含参数约束和风险 | 201 工具版本 |
| P13 | `tools.update` | `PATCH /tools/{id}` | `status?, spec?, reason` | 200 状态或新版本 |
| P13 | `skills.list` | `GET /skills` | `status?, keyword?` | 200 已登记包、摘要、版本和状态 |
| P13 | `skills.create` | `POST /skills` | `name, spec`，引用已审核的预置包 | 201 包版本与内容摘要 |
| P13 | `skills.update` | `PATCH /skills/{id}` | `status?, spec?, reason` | 200 状态或新版本，禁止停用版新绑定 |
| P09、P04 | `agents.list` | `GET /agents` | `view=use` 或 `manage`，`engine?, capability?, status?, keyword?` | 200 当前主体可选的活动版本或获准维护清单 |
| P10 | `agents.create` | `POST /agents` | Builder，`spec?` 可不完整 | 201 Agent ID、草稿修订与缺失字段 |
| P10 | `agents.getDraft` | `GET /agents/{id}/draft` | 编辑权 | 200 `spec, base_version_id, revision, missing_fields` |
| P10 | `agents.saveDraft` | `PUT /agents/{id}/draft` | `spec, base_version_id?`，校验草稿修订 | 200 保存结果和仍待补齐的字段 |
| P11 | `agents.versions` | `GET /agents/{id}/versions` | 版本查看权 | 200 版本号、发布人、摘要、发布时间 |
| P11 | `agents.version` | `GET /agents/{id}/versions/{version_id}` | 校验两个 ID 的从属关系 | 200 编辑权限内的不可变定义 |
| P11 | `agents.publish` | `POST /agents/{id}/publish` | `draft_revision, expected_current_version_id`，首次发布传空版本 | 201 固定版本、运行与交付摘要 |
| P11 | `agents.status` | `PATCH /agents/{id}/status` | `status, reason`，校验维护权限 | 200 新状态及在途影响说明 |
| P04 | `agents.runSummary` | `GET /agents/{id}/run-summary` | 具有使用权的成员 | 200 预期版本、引擎、能力限制、网络、审批、工具、时限与必交项 |

配置探测应有明确时限，失败返回不可用或未知并留下证据。每项能力包含 `support, mechanism, limitations, evidence_ref`，硬要求仅接受 `supported` 或已验证等价的 `emulated`。`unknown`、`unsupported` 和不满足硬要求的 `degraded` 阻止发布或启动。显式关闭前先停止新领取，核实是否有共享实例和待确认执行。

### 3.3 任务、事件、审批和文件 · M02–M06

| 页面 | 操作名 | HTTP | 主要输入与前置条件 | 成功结果 |
|---|---|---|---|---|
| P04 | `inputs.upload` | `POST /workspaces/{id}/inputs` | 受控多文件流，所属空间、数量、大小、类型及重名检查 | 201 `input_refs[]`，含名称、摘要、类型、字节数和期限 |
| P04 | `tasks.submit` | `POST /tasks` | 必填空间、Agent、预期版本与非空首条消息或目标。`input_refs` 可为空 | 202 `TaskReceipt`，含任务、会话、首轮和执行编号 |
| P05 | `tasks.continue` | `POST /tasks/{id}/turns` | `expected_turn_id, message, input_refs, artifact_refs`，使用幂等键 | 202 `TaskReceipt`，沿用任务和会话编号，返回新轮和新执行编号 |
| P05 | `tasks.retry` | `POST /tasks/{id}/turns/{turn_id}/retries` | `execution_id, expected_revision, reason?`，使用幂等键；仅已结案的 `Failed` / `TimedOut` / `Interrupted` / `Cancelled` 轮次可重跑 | 202 `TaskReceipt`（含新 `execution_id` 与 `attempt_no`），沿用任务、会话和轮次编号 |
| P03 | `tasks.list` | `GET /tasks` | `workspace_id?, status?, agent_id?, owner_id?, from?, to?` | 200 同一权限内的 `TaskSummary[]` 分页 |
| P05 | `tasks.get` | `GET /tasks/{id}` | 任务读取权 | 200 `TaskView`，含最新可信状态与事件高水位 |
| P05 | `tasks.context` | `GET /tasks/{id}/context` | 任务读取权，`turn_id?` / `execution_id?` 限定轮次或指定执行 | 200 按轮返回快照版本与摘要、历史消息 / 附件 / 产物引用、授权依据与原生会话绑定摘要；不含正文、凭证、宿主路径或完整快照 JSON |
| P05 | `tasks.cancel` | `POST /tasks/{id}/cancel` | 任务停止权，`expected_execution_id, reason?` | 200 原执行已取消或已结束，202 保留绑定原执行的停止意图等待证据 |
| P06 | `sessions.messages` | `GET /sessions/{id}/messages` | `cursor?, limit?`，当前会话读取权 | 200 按轮次与消息顺序分页，含稳定消息 ID、所属轮、角色和授权可见内容 |
| P06 | `sessions.events` | `GET /sessions/{id}/events` | `after_event_id?, limit?` | 200 事件页、下个游标、缺口及高水位 |
| P06 | `sessions.watch` | `GET /sessions/{id}/events/stream` | 当前授权，续传带 `Last-Event-ID` | 200 授权事件流，客户端退出时释放 IPC 订阅句柄（`sessions.unwatch`）或断开连接 |
| P07 | `approvals.list` | `GET /approvals` | 只查分配给本人，`status?` | 200 受限待办或历史摘要 |
| P07 | `approvals.get` | `GET /approvals/{id}` | 校验指定人或独立的记录查看权 | 200 单次操作、剩余时限、依据、决定与效果 |
| P07 | `approvals.approve` | `POST /approvals/{id}/approve` | 指定人，修订号、参数摘要 | 200 决定及消费状态 |
| P07 | `approvals.reject` | `POST /approvals/{id}/reject` | 指定人，修订号、摘要、`reason` | 200 拒绝记录，阻止本次动作 |
| P08 | `deliveries.list` | `GET /tasks/{id}/deliveries` | 任务读取权，`execution_id?` | 200 按轮返回清单、结果、尝试、文件来源及可用动作，支持限定执行 |
| P08 | `deliveries.retry` | `POST /executions/{id}/retry-delivery` | `item_id, failed_attempt_id`，必须是可恢复的同一源文件 | 202 新建或返回正在进行的交付尝试 |
| P08 | `artifacts.issueTicket` | `POST /artifacts/{id}/download-tickets` | 文件读取权、文件在保留期且可用 | 201 短效凭据与到期时间，仅交可信传输层 |
| P08 | `artifacts.download` | `GET /artifacts/{id}/download` | 当前会话及文件凭据，取流时重新鉴权 | 200 文件字节流、名称、类型、大小和校验值 |

### 3.4 限制与诊断 · M11

| 页面 | 操作名 | HTTP | 主要输入与前置条件 | 成功结果 |
|---|---|---|---|---|
| P15 | `policies.getLimits` | `GET /policies/limits` | `scope_kind, scope_id` | 200 有效版本、限额、保留策略和生效时间 |
| P15 | `policies.updateLimits` | `PATCH /policies/limits` | 范围、预期修订、`limits, reason` | 200 追加策略版本，历史快照保留 |
| P16 | `diagnostics.get` | `GET /diagnostics/{id}` | 诊断号和对应核查权限 | 200 相关命令、最近可信时间、证据引用与脱敏摘要 |
| P16 | `audit.list` | `GET /audit-events` | `resource_type?, resource_id?, actor_id?, from?, to?` | 200 可见的操作人、对象、时间、原因、结果 |
| P16 | `reviews.create` | `POST /executions/{id}/reviews` | 核查权、执行修订号、`evidence_refs, conclusion, reason` | 201 核查编号、证据判断和更新后的状态 |

`reviews.create` 允许的事实结论为 `unresolved`、`running`、`not_sent`、`stopped`、`timed_out`、`failed`、`normal`。正常结束只允许进入整理交付物，缺少可信证据时保留待确认。调用方不能指定 `Succeeded` 或直接写入 `delivered`。

## 4. 从表单到任务详情

### 4.1 发布和受理

`agents.publish` 校验发布权、草稿修订、预期活动版本、唯一可用 Profile、模型、工具和 Skill 绑定权限、限制与交付项。Agent 编辑器允许保存未完成草稿。普通发布和停用保留既有任务绑定，紧急撤权优先于原授权。以下是 P04 在导入前取得的运行摘要示例，数值仅用于验证边界。

```json
{
  "agent_id": "table", "agent_version_id": "table-v3", "engine": "pi_rpc",
  "model_alias": "model-a", "network_policy": "model_only", "timeout_ms": 600000,
  "tools": ["table.merge@2"], "skills": ["csv-guide@1"], "approval_policy": "independent_for_high_risk",
  "input_limits": {"max_count": 4, "max_file_bytes": 1048576, "max_total_bytes": 2097152},
  "delivery_items": [{"key":"summary","name":"summary.csv","required":true,"format":"csv",
    "min_count":1,"max_count":1,"min_bytes":1,"max_bytes":1048576}]
}
```

本机由 `HostFiles.chooseAndUpload` 选择文件，Main 传受控字节流，远端建议通过 `multipart/form-data` 的 `files` 字段上传。平台按实际字节和规范化名称检查整批材料。任一失败返回 `files[n]` 的问题，整批不产生可提交引用。临时内容按策略回收。成功返回 `input_refs` 对象数组，每个对象包含 `id, name, media_type, size_bytes, sha256, expires_at`。提交任务时只传有序 ID 数组。

```mermaid
sequenceDiagram
    actor U as 成员
    participant C as 客户端
    participant P as Platform
    participant B as 数据库
    participant W as Worker
    U->>C: 核对 table-v3 并提交两份 CSV
    C->>P: tasks.submit 与 submit-17
    P->>B: 认证、查重、校验固定引用
    alt 同键同内容且仍有权读取
        B-->>P: 已有资源 ID
        P-->>C: 返回原任务及当前允许视图
    else 首次受理
        P->>B: 原子写入任务、会话、执行、清单、首事件与启动意图
        B-->>P: 提交成功
        P-->>C: T-17 / S-17 / E-17
    end
    C->>P: tasks.get 并从快照高水位订阅
    W->>P: worker.claim
    P-->>W: 租约、代际和快照引用
    W->>P: 回报接收证据、事件与运行结果
    P->>B: 持久化并更新投影
    P-->>C: 授权事件与最新可执行动作
```

首次受理请求见 §2.1。平台在新意图上检查当前活动版本、空间、输入归属与时效。拒绝空目标、宿主路径和自定义运行配置。校验失败保留表单，成功返回以下 `TaskReceipt`。即使等待名额也可立即进入详情。

```json
{
  "task_id":"T-17", "session_id":"S-17", "turn_id":"U-1", "execution_id":"E-17",
  "agent_version_id":"table-v3", "revision":1, "execution_state":"Queued",
  "task_result":"pending", "connection_state":"not_started", "approval_summary":[],
  "delivery_items":[{"key":"summary","required":true,"status":"pending"}],
  "allowed_actions":["cancel"], "diagnostic_id":"diag-17",
  "event_cursor":{"event_id":"EV-1","sequence":1}
}
```

续聊在查重后校验 `expected_turn_id` 和上一轮是否结案，正文引用限于本任务会话及获准输入、成果。新轮沿用任务 Agent 版本并保存实际上下文。幂等摘要包含任务、预期轮次、消息及有序引用。原键重放返回该请求受理的轮次和执行，即使当前轮已经推进。旧视图提交返回冲突，上一轮仍有未结案执行时返回不可续聊原因。两个同时提交的新意图只受理一个。

### 4.2 `TaskView` 与状态判定

`tasks.get` 在同一读快照中返回当前轮的回执字段及 `workspace_id, goal, run_summary, runtime_outcome, failure_phase, last_trusted_at, updated_at, review_summary, event_cursor`。`task_result` 表示当前轮对外结果，已有交付另由任务的文件列表提供，并支持按 `execution_id` 查询各轮清单。未发生的事实为空。入口角色决定可见字段。P03 复用 P05 的结果、阶段、修订号和时间，客户端按任务修订号拒绝过期快照。

| 可信状态 | `task_result` 与页面 | 操作约束 |
|---|---|---|
| `Queued / Preparing / Starting` | `pending`，排队或准备 | 可提出取消，实际按发送边界处理 |
| `Running / WaitingApproval` | `pending`，执行或等待决定 | 发起人可停止，决定只交指定人 |
| `Interrupting` | `pending`，正在停止 | 重复操作返回原进度 |
| `Recovering / Unknown / NeedsAttention` | `pending`，状态待确认 | 查询证据和核查进度，冻结可能重复执行的动作 |
| `Cancelled / Interrupted / TimedOut` | `cancelled / interrupted / timed_out` | 只展示已确认结果和诊断，半成品不能交付 |
| `Finalizing` | `pending`，整理交付物 | 不再允许向原引擎发中断 |
| `Failed` | `execution_failed` 或 `delivery_failed`，按 `failure_phase` 区分 | 仅可恢复的传输错误显示 `retry_delivery` |
| `Succeeded`，确认最终回复是澄清 | `awaiting_input`，待用户补充 | 保留问题和已有文件，可发送新轮 |
| `Succeeded` 且必交清单通过，或原执行交付失败后独立重传成功 | `delivered`，已交付 | 按当前可用性和权限决定能否下载，保留历史失败 |

连接状态、当前轮结果、已有交付和引擎事实分开。旧事件及重传只更新原轮与历史摘要。`connection_state` 表示运行实例连接，客户端的 IPC 或 SSE 连通性由客户端单独记录。`allowed_actions` 随身份与时效计算，不能替代再次鉴权。若迟到证据挑战已提交终态，追加核查标记并冻结相关操作，禁止简单以新消息覆盖历史。

回执和任务视图还带可选的 `action_blockers`（`continue`、`retry`），由平台按同一套执行状态策略计算后下发。页面只把这些代码映射成禁用原因，不根据自己的 `execution_state` 副本重算策略；缺少该字段时禁用对应动作并提示刷新，而不是猜测。会话失效、轮次不匹配和轮次尚未载入属于页面本地事实，仍由页面自行判断。

### 4.3 `tasks.cancel` 的裁决

取消或停止在查重后校验 `expected_execution_id`。目标已经换轮时返回冲突。同键重放保留原执行的处理结果。兼容旧调用时，仅允许缺少执行编号的请求作用于从未续聊的单轮任务，多轮任务须指定执行。

- `start` 仍在 `pending / claimed` 时，原子作废、撤销未消费批准并阻止再领取。确认不会启动后可返回 `Cancelled`。
- `sending / accepted / uncertain` 表示可能已经发送。保留停止意图，能定位原执行时登记唯一中断命令。发送结果未知先核查，禁止向新实例补发启动命令。下面是已经请求停止的示例。

```json
{
  "task_id":"T-17", "execution_id":"E-17", "command_id":"C-18",
  "execution_state":"Interrupting", "revision":9, "reason":"user_request",
  "accepted":true, "confirmed_stopped":null, "diagnostic_id":"diag-17"
}
```

- 上例 `accepted` 表示平台已受理停止意图。内部回执 `accepted` 只表示运行端是否接受本次中断。仅有可信证据才设置 `confirmed_stopped=true`。超出宽限期仍未知时进入核查。若先确认自然完成，继续正常交付并注明停止未生效。重复停止返回原命令或当前真实终态。

## 5. 时间线与持续授权

P06 先读取授权历史。首次打开可回放至快照的高水位，再从该位置接入实时流。恢复时使用最后已应用事件 ID。事件和同一事务中的任务投影提交后才能发送。

```json
{
  "kind":"event", "task_revision":12,
  "event":{"event_id":"EV-42","event_version":1,"event_type":"runtime.finished",
    "session_id":"S-17","task_id":"T-17","execution_id":"E-17","sequence":42,
    "source":"adapter","occurred_at":"2026-12-14T02:13:00Z","received_at":"2026-12-14T02:13:01Z",
    "payload":{"outcome":"normal"}}
}
```

| 帧 `kind` | 传输内容与处理 |
|---|---|
| `event` | SSE 的 `id` 使用 `event_id`，`event` 使用帧类型，`data` 为完整 JSON 帧。客户端按 ID 去重、按会话序号排序，最终消息替换对应草稿 |
| `snapshot` | 可信任务快照、投影修订和高水位。仅在修订不倒退时合并 |
| `gap` | `from_sequence, to_sequence, reason, snapshot`，明确丢失范围和可恢复部分。保留缺口提示 |
| `access_revoked` | 如仍可安全通知，仅返回原因码，服务端关闭连接并丢弃未发缓冲，客户端清除敏感缓存 |
| `heartbeat` | 仅表示连接存活，不推进游标或改变执行状态 |

校验游标属于已授权会话。跨会话游标拒绝，已知超出保留窗口的游标返回缺口。先注册有界实时缓冲，再取高水位 `H`，补齐 `(cursor, H]` 后再按序发送缓冲中序号大于 `H` 的事件。回放时 `task_revision` 取事件提交时的任务修订号。溢出从最后确认位置回查。Worker 来源序号重置不会改变平台序号。未知事件版本显示受限提示，禁止推断成功。

**字段分工** 不得混用：

| 字段 | 作用 |
|---|---|
| `event_cursor` | 快照的事件高水位，包含 `event_id` 和 `sequence`。仅在成功采用对应快照后作为续传基准 |
| `event_id` | 事件去重标识，SSE 的 `id` 使用该值。重连时 `Last-Event-ID` 指向最后成功应用的事件 |
| `sequence` | 同一 `session_id` 内的顺序。禁止跨会话比较或按收包时间排序 |
| `revision`、`task_revision` | 前者是资源快照修订，后者是事件提交时的任务修订。历史回放允许补齐时间线，不能回退任务视图 |
| `schema_version`、`event_version` | 分别用于协议结构和事件内容的兼容判断，不能用作先后顺序 |

**客户端处理顺序**

1. 确认会话代际和授权范围，按 `kind` 解析帧。先处理 `access_revoked`，停止展示并执行[会话清理](./04-Project-Structure.md#42-客户端状态放在哪里)；`heartbeat` 只说明连接存活。
2. 对 `event` 按 `event_id` 去重，检查 `session_id` 与期望 `sequence`。乱序帧进入有界缓冲，缺号时从已确认位置补读 `sessions.events` 并传 `after_event_id`。例如已应用 `EV-42` 后先收到序号 44，保留 44 并从 `EV-42` 补读，依次应用 43、44 后才能推进到 `EV-44`；期间断线仍从最后成功应用的位置续传，断线只影响观察状态。
3. 连续应用事件，最终消息替换对应草稿，处理成功后再推进游标。缺少完整视图时触发快照重查。未知事件版本保留受限诊断并重新同步，禁止猜测终态。
4. 收到 `gap`、游标过期或缓冲溢出时优先补读；无法补齐时展示缺失区间，按可信 `snapshot` 和高水位恢复，保留不可恢复的历史缺口。旧修订不得覆盖新快照。

订阅按授权范围与会话共享。`watchSession` 立即返回可重复调用的释放函数，仍在握手时也可取消；Hook 清理时移除当前观察者，最后一个观察者退出才关闭对应连接，关闭窗口只清理该窗口的流。撤权时立即清空缓冲并停止重连。重连前复核实例、身份和权限，采用有上限的退避；跨会话游标不可复用。停用、退出和授权变化触发服务端失效检查，发送前和重新订阅时检查当前权限。审批人仅凭审批身份不能接入整条任务事件流。

## 6. 一次审批与文件交付

### 6.1 审批决定和实际效果

`approvals.get` 返回 `approval_id, operation_id, action, risk, resource_summary, arguments_hash, status, consumption, effect, expires_at, revision, allowed_actions`。摘要由平台生成，原始参数、凭证和业务正文不随请求返回。`POST /approvals/AP-17/approve` 的请求与响应示例如下。

```json
{"expected_revision":1,"arguments_hash":"a626f6541416064c594feea5edb0423ac787c94d6c189203d0627eb411375a77"}
```

```json
{"approval_id":"AP-17","operation_id":"OP-17","status":"Approved","consumption":"Unused","effect":"NotSent","revision":2}
```

高风险操作只能由指定且非发起人的合资格人员决定。无合资格人时拒绝。过期、取消、被替代或参数变更均阻止旧请求生效。两个相反决定竞争同一修订，只有一个提交成功。执行前独立调用 `worker.consume`，再次核对原生请求、权限、资源版本、策略、参数、期限及取消标记。一次性领取按 `operation_id` 去重。批准后撤权保留 `Approved`，标记 `Invalidated` 和原因。操作已发出但效果未知时只核查，重复批准、重启和备份恢复均不得重放。

### 6.2 文件列表、重传和下载

`deliveries.list` 返回任务已进入交付的各轮，按轮次及清单项组织；每轮保留兼容字段指向最新尝试，并以可选 `attempts[]` 按 `attempt_no` 升序列出该轮各次尝试（各自 `execution_id`、状态与 `items`），同轮重跑后旧尝试仍可读取且不被覆盖。指定 `execution_id` 时在全部尝试中返回该执行的交付清单，即使尚无文件。澄清轮结果通过任务详情和消息查询提供。`summary.csv` 上传中断示例如下。

```json
{
  "task_id":"T-17", "execution_id":"E-17", "task_result":"delivery_failed",
  "runtime_outcome":"normal", "execution_state":"Failed", "failure_phase":"delivery",
  "items":[{"item_id":"DI-17","key":"summary","required":true,"status":"transfer_failed",
    "last_attempt_id":"DA-1","reason_code":"TRANSFER_INTERRUPTED","artifacts":[],
    "allowed_actions":["retry_delivery"]}]
}
```

`POST /executions/E-17/retry-delivery` 使用新的业务键，正文指定 `{"item_id":"DI-17","failed_attempt_id":"DA-1"}`。响应如下。

```json
{"execution_id":"E-17","item_id":"DI-17","attempt_id":"DA-2","retry_of":"DA-1","status":"queued"}
```

- 复核所属执行、冻结源身份、摘要、权限与可恢复错误。缺件、格式无效、泄密风险、原执行未确认结束、源已清理均不得重传。同一源已有传输则返回现有尝试，不得增加模型调用。
- 落存复读后，`AR-17` 关联成功尝试 `DA-2` 及来源事件 `EV-43`。文件返回 `artifact_id, name, media_type, size_bytes, sha256, availability, expires_at, turn_id, execution_id, source_event_id, agent_version_id, context_snapshot_id`。平台由最终回复生成文件时同时返回 `source_message_id`，普通字段及来源均按当前读取权裁剪。全部必交项可下载后，原轮交付变为 `delivered`，保留初次交付失败的 Execution。基础校验无法判定表格业务内容是否正确。
- 建议由可信传输层申请短效凭据，远端使用专用请求头 `X-Download-Ticket`，避免进入 URL、历史和日志。本机由 Main 持有等效句柄。申请、实际取流均验证会话、授权版本、文件身份及期限。凭据单次领取，下载中断需重新鉴权取流。撤权后禁止旧凭据继续新取流，在途断流粒度按安全评审决定。
- `HostFiles.saveArtifact` 在桌面另存并验证成功后返回 `saved`，用户取消为 `cancelled`，浏览器交给下载管理器为 `started`。另存失败不改变已交付事实。超过保留期显示已过期，无需重传已删除源文件。

## 7. 错误和恢复动作

```json
{
  "code":"VERSION_CHANGED", "phase":"acceptance", "message":"助手已发布新版本，请重新核对交付要求。",
  "field_errors":[{"field":"expected_agent_version_id","code":"STALE_VERSION"}],
  "next_action":"refresh_summary", "diagnostic_id":"diag-17"
}
```

| HTTP 或业务事实 | 代码示例 | 客户端行为 |
|---|---|---|
| 400 | `MALFORMED_REQUEST`、`INVALID_CURSOR` | 修正结构或重新获取授权快照 |
| 401、403、404 | `SESSION_EXPIRED`、`ACCESS_DENIED`、`RESOURCE_NOT_FOUND` | 失权后清理数据，必要时统一返回 404 隐藏存在性 |
| 409 | `VERSION_CHANGED`、`KEY_CONFLICT`、`REVISION_CONFLICT`、`DECISION_CONFLICT` | 重新核对摘要、区分新意图、刷新修订或读取原决定 |
| 409、410 | `RETRY_NOT_ALLOWED`、`SOURCE_UNAVAILABLE`、`ARTIFACT_EXPIRED` | 根据状态关闭重传或下载，保留历史证据 |
| 413、422 | `INPUT_TOO_LARGE`、`INPUT_INVALID`、`SPEC_INVALID`、`CAPABILITY_REQUIRED` | 定位输入错误、缺项或不满足的硬能力 |
| 500 | `INTERNAL_ERROR` | 未预期异常或响应校验失败。返回安全提示与诊断编号，写入结果需按原意图核对 |
| 429、503 | `RATE_LIMITED`、`PLATFORM_UNAVAILABLE` | 遵守等待提示。提交响应丢失时只能携原键查回，不能更换请求键盲目重发 |
| 受理后的事件 | `RECEIPT_UNKNOWN`、`EFFECT_UNKNOWN`、`STORAGE_FULL` | 显示待核查或存储原因。使用原任务编号继续查询，禁止重新启动 |

客户端区分平台业务错误、传输失败、协议校验失败和用户主动取消，统一按公开错误对象的 `code`、`phase`、`field_errors`、`next_action` 选择文案与动作，可展示 `diagnostic_id` 供支持人员定位；禁止通过匹配错误文案驱动业务分支。

| 错误码 | 页面动作 |
|---|---|
| `INPUT_INVALID`、`SPEC_INVALID` | 定位字段，保留用户可继续编辑的输入 |
| `VERSION_CHANGED`、`REVISION_CONFLICT` | 重读获准摘要，说明变化并请用户确认 |
| `KEY_CONFLICT`、`DECISION_CONFLICT` | 核对原意图或读取已生效的决定，停止自动重试 |
| `SESSION_EXPIRED`、`ACCESS_DENIED` | 停止受限操作，清理失效范围，按需重新认证，不泄露资源是否存在 |
| `RATE_LIMITED`、`PLATFORM_UNAVAILABLE` | 遵守等待提示。读操作允许有限恢复，写入按原键核对 |
| `RECEIPT_UNKNOWN`、`EFFECT_UNKNOWN` | 显示待核查，使用原任务或操作编号查询，禁止重启执行 |
| `SOURCE_UNAVAILABLE`、`ARTIFACT_EXPIRED` | 关闭无效重传或下载入口，保留已获准的历史结果 |

渲染异常由最近的 Error Boundary 提供受控回退界面，事件处理函数和异步任务自行处理失败。未知异常使用安全兜底文案，禁止直接展示 `error.message`、堆栈或未知响应的序列化内容。

字段校验失败仅返回允许公开的字段名与错误码，未知字段名、原始值和 Zod 异常不得回显。`ApiError` 的 W00 结构及错误映射见 [08 §15](./08-Schema-and-Contracts-Architecture.md)。错误响应和诊断分开。对外字段不包含 SQL、堆栈、宿主路径、真实凭证、原生请求正文或未授权用户标识。模型限流与调度名额耗尽分别处理。名额不足时已受理任务继续排队。

## 8. Worker 私有通道

本机通过宿主创建的独立消息端口握手。服务侧由受认证的内部通道承担同样职责。业务客户端不能调用下表动作。`schema_version, request_id, worker_id, trace_id` 标识消息，取得租约后增加 `execution_id, lease_id, epoch`，改变执行时附 `expected_revision`。启动命令在领取前允许尚无 `runtime_instance_id`。回执与事件使用独立来源键，重复发送不会重复消费。

| 内部操作 | 输入及返回 | 处理保证 |
|---|---|---|
| `worker.hello`、`worker.probe` | 身份、启动代际、协议和能力证据 → 允许范围、版本与健康 | 新实例先对账，不能复用旧代际的执行权 |
| `worker.claim` | 可用引擎和资源 → 空结果或 `command_id, execution_id, lease_id, epoch, spec_ref, expires_at` | 三类名额同取同退。跳过受限空间，按受理顺序选择可运行项 |
| `worker.renew` | 当前租约及心跳 → 新期限或失效原因 | 心跳丢失触发核查，禁止仅凭过期新启执行 |
| `worker.prepareSend` | 实例、原生绑定、实际环境、输入摘要与命令版本 → 本次发送权 | 发送意图先落库，取消先提交则拒绝。回执不明时不补发 |
| `worker.report` | 规范事实或回执、来源键、命令关联 → 已提交的事件编号或既有回执 | 核对来源、代际和归属，迟到证据进入核查 |
| `worker.authorize` | 原请求标识、工具、资源版本和参数摘要 → 允许、拒绝或单次审批请求 | 未绑定工具、无法控制的敏感能力直接拒绝 |
| `worker.consume` | `operation_id, approval_id, arguments_hash` 及当前资源与策略 → 已领取、失效或既有结果 | 绑定同一原生请求，禁止把会话级同意扩大到其他任务 |
| `worker.collect` | 来源事件、源身份、清单项、受控流和摘要 → 交付尝试编号 | 仅本次执行输出，平台核验后登记正式对象 |
| `worker.inspect`、`worker.release` | 原命令、实例归属与终止证据 → 核查结论或名额释放结果 | 未确认结束仍保留隔离和占用，文件清理与释放名额分别决定 |

平台发往 Worker 的 `start`、`interrupt`、`inspect`、`resolve_approval`、`close` 复用[平台架构 §7.2](./02-Platform-Architecture.md)的命令和回执字段。中断返回 `accepted, mode, confirmed_stopped, evidence_ref`，空确认表示未知。关闭共享实例先枚举受影响执行，逐个核实。`close_request_id` 对应 `requests.id`。空闲实例关闭的 `command_ids` 为空数组，由实例生命周期入口更新 `instances` 并记录审计。

## 9. 从接口追到数据和验收

| 业务操作 | 主要数据表 | 主要用例和证据 |
|---|---|---|
| 初始化、成员、权限和空间 | `platform_state`、`users`、`auth_sessions`、`user_roles`、`grants`、`workspaces` | T01、T08、J01 跨账号可用但业务内容隔离 |
| 运行配置与发布 | `catalog_entries`、`catalog_versions`、`runtime_probes`、`agents`、`drafts`、`agent_versions`、`agent_bindings` | T11、T12、J02 固定版本和准入证据 |
| 输入、受理和详情 | `input_refs`、`requests`、`tasks`、`task_inputs`、`sessions`、`executions`、`snapshots` | T05、C03 同键返回原任务，失败不留启动记录 |
| 领取、停止和回执 | `commands`、`leases`、`slot_holds`、`instances`、`runtime_session_bindings`、`receipts` | T04、T06、J03、J07 名额与停止结果可核实 |
| 策略和决定 | `policies`、`operations`、`approval_requests` | T07、J04、J08 拒绝自批和重复执行 |
| 订阅与撤权 | `events`、`outbox`、`grants`、`auth_sessions` | T08、T10、J06 续传有序，失权停止 |
| 清单、传输和下载 | `delivery_items`、`delivery_attempts`、`artifacts`、`download_tickets` | T02、T09、J05 必交缺件不成功，重传不重跑 |
| 核查与审计 | `reviews`、`diagnostics`、`audit_log` | C06、C10、T13 结论可追溯，诊断不泄密 |

实施时按操作名维护公共输入、成功、失败、重复和越权样本。W00 固定传输契约，W05 负责真实引擎回执，W06 验证回放，W07–W10 验证停止、授权、交付和恢复。发布前按[测试方案](../product/05-Test-and-Acceptance.md)、[架构评审](./01-Architecture-Review.md)和[桌面专项场景](./03-Technical-Architecture.md)分别验证本机与实际启用的服务路径。同任务重跑 `tasks.retry` 已落地（见 [ADR-0005](../ADR/ADR-0005-Landed-Design-Deviations.md)）；仍不提供强制成功、自动恢复审批执行、Mission 编排或通用原生协议透传接口。

# Mofang Desktop MVP v0.1 实现方案

> 2026-12-14 · 设计稿 · 基线 `4907238` · [开发任务与依赖](README.md)

## 1. Pi 先导验收范围

本节的 T01–T12 验证 Pi 单轮文件交付，作为产品 V1.0 的工程基线。完整首版的会话、并发和双引擎验收按 [§1.3](#13-承接产品-v10-首版)推进。

**用户能在一个桌面窗口中创建工作空间，选定 Pi 和具体模型，提交一个问题，跟踪执行，最后拿到可重新打开和另存的文件。** 每次发送都生成独立任务。首次体验只需要一个预置 Agent，无须先搭建 Agent 或配置工具。

一次完整的验收可以从以下操作开始。创建“产品调研” → 选择 Pi / agnes-cn / Agnes 2.5 Flash → 输入“列出三个访谈问题，每行一个” → 等待交付 → 打开 `result.md` → 另存。随后切换至另一个有权限的 Provider 和 Agnes 3.0 Flash 新建任务。重启后，两个任务保留各自的问题、路由、过程和文件。

### 1.1 为什么选择这条实现路径

| 决策 | 解决的问题 | 本版代价与后续扩展 |
|---|---|---|
| 沿用 Electron、Host、Worker 和现有 IPC | 避免增加本地端口、服务部署和第二套权限逻辑 | Desktop 优先。公共操作供后续 Web 承接 |
| 一个预置 Pi 发布版本，多个受控模型绑定 | 切模型时不必复制 Agent，用户也不能覆盖运行时配置 | 发布版包含有限候选集，新增路由须更新允许集合 |
| Pi RPC 每次启动独立进程，通过本机 Magpie 调用 | 保留 Pi 原生运行和停止语义，复用用户已配置的提供方 | 首版依赖外部 Node、Pi 和 Magpie。环境不完整时可以读历史 |
| 单机私有空间，全局一个执行名额 | 减少抢占、限流和重复计费风险 | 支持排队和取消，暂不做并行运行 |
| Pi 只回答，Host 将最终回答写为必交 `result.md` | 给用户可带走的成果，避免给模型开放文件和命令工具 | 仅支持文本生成的 Markdown 文件，不能分析本地附件或任意操作目录 |

这些是 v0.1 的设计取舍。产品形态、并发数和文件格式以后可独立扩展。[产品 V1.0 PRD](../../product/01-Product-Requirements.md) 同时覆盖文件任务和原任务多轮会话。本先导用平台生成 Markdown 验证交付链路。文件校验只能证明交付可用，内容质量仍需用户判断。

### 1.2 与产品计划的关系

v0.1 用于提前验证[产品路线图](../../product/03-Product-Roadmap.md)和[研发实施计划](../../product/04-Implementation-Plan.md)中的单引擎执行流程。本次按需求把 Pi 提前，原计划的 Codex 里程碑仍未完成。下表只列所覆盖的子集。

| 原工作包 | v0.1 本次范围 | 明确后置 |
|---|---|---|
| W01–W02 身份、目录 | 本机主体、默认空间、预置 Pi、模型发现与限制 | 多用户登录、完整角色管理、Builder、Agent 编辑发布中心 |
| W03–W04 工作台、提交 | 三栏、私有空间、新任务、任务历史、幂等受理、单并发 | 附件、团队空间、复杂筛选、连续对话、多 Agent 协作 |
| W05–W08 执行、事件、治理 | Pi RPC、可信结束、状态时间线、停止、超时、默认无工具 | Codex、审批工作流、MCP、Skills、Shell、外部工具 |
| W09–W11 交付、恢复、发布 | 一个 Markdown 文件、受限预览和另存、重启核对、Windows 打包 | 多文件、重传中心、完整人工核查后台、Web 及远端执行 |

### 1.3 承接产品 V1.0 首版

| 顺序 | 沿用的开发任务与产品工作包 | 首版增量和验证 |
|---|---|---|
| 1 | T02、T03、T06 · W00、W04 | 区分首发和续聊契约，迁移历史单轮为首轮，保留原任务和文件标识。按任务约束一轮未结案，按系统、空间和引擎原子领取多个名额 |
| 2 | T06–T08 · W04–W07 | Host 调度及 Worker 按执行号独立保存进程、超时、中断和待确认证据。项目固定版本下验证 Codex、Pi 均可接收本轮快照，支持同空间至少两个任务实际运行 |
| 3 | T09–T11 · W03、W06、W09 | 默认和自建空间提供新建会话和文件提交。恢复原任务对话，按轮显示澄清、进度及文件，支持追加受控资料和按轮下载、核验来源 |
| 4 | T12 · W11 | 先导证据单列。完整首版另按产品验收 MVP-16、MVP-21 至 MVP-23、C11 验证双引擎、附件、多轮、并行、停止及迁移 |

## 2. 工程基线与增量

| 当前可核对的入口 | 已具备 | 需要增加 |
|---|---|---|
| [Main](../../../apps/desktop/src/main/processes.ts)、[桥接](../../../apps/desktop/src/bridge/public-api.ts)、[Client](../../../packages/client/src/index.ts) | Main 拉起两个 Utility Process，桥接 `getStatus()` | 受限业务操作、响应关联、订阅清理、原生保存对话框 |
| [Host](../../../apps/platform-host/src/embedded.ts)、[Core](../../../packages/platform-core/src/index.ts) | 启动和状态查询 | 业务服务、会话鉴权、调度、状态裁决、结果收集 |
| [Worker](../../../apps/worker/src/embedded.ts)、[Runtime](../../../packages/runtime/src/runner/index.ts) | MessagePort 握手 | Pi 环境检查、进程管理、RPC 编解码、执行报告 |
| [公共提交契约](../../../packages/contracts/src/public/tasks.ts)、[事件契约](../../../packages/contracts/src/public/events.ts) | `tasks.submit` 操作、回执、详情、`runtime.finished` 样本 | 模型绑定、业务查询、事件类型、取消与交付取流 |
| [SQLite](../../../packages/storage/src/sqlite/index.ts)、[身份定义](../../../packages/storage/src/sqlite/schema/identity.ts) | 已启用外键和迁移，只有 `users`、`platform_state` | 本机初始化、业务表、仓储、事务和重启核对 |
| [React 入口](../../../packages/react-app/src/app/app.tsx)、[桌面冒烟](../../../apps/desktop/smoke.mjs) | 启动状态页、临时用户目录冒烟 | 工作台、组件和完整交互验收 |

本版沿用 [技术选型](../../architecture/07-Technology-Stack.md) 与 [ADR-0001](../../ADR/ADR-0001-Public-API-Contracts-and-Multi-Transport.md)。不引入 oRPC、独立队列、第二套 ORM 或公共 HTTP 监听。Fastify 的测试工厂和已启用接口维持现有行为。

## 3. 用户界面与业务流程

### 3.1 默认三栏

```text
┌─ 左栏 260 ─────────┬─ 中栏 600 ──────────────────┬─ 右栏 292 ─────────┐
│ 工作空间       ＋   │ 产品调研 / 访谈问题          │ 本次执行            │
│ ▾ 产品调研         │ 我的问题                      │ Pi · 发布版本       │
│   访谈问题   已交付 │ 列出三个访谈问题，每行一个     │ agnes-cn            │
│   调研提纲   排队中 │                              │ Agnes 2.5 Flash     │
│ ▸ 写作             │ 受理 → 执行 → 整理 → 已交付   │ 已交付 · 耗时       │
│                    │ 1. …                         │                    │
│ ＋ 新任务          │ 2. …                         │ 交付物              │
│                    │ 3. …                  复制   │ result.md · 已核验  │
│                    ├──────────────────────────────┤ 预览       另存为…  │
│                    │ 输入问题，发送将新建任务…     │                    │
│                    │ Pi ▾  提供方 ▾  模型 ▾  发送  │ 来源与诊断          │
└────────────────────┴──────────────────────────────┴────────────────────┘
```

- 以默认 `1152 × 760` 窗口验收。按 [DESIGN.md](../../../DESIGN.md) 将全局图标导航计入左栏，保留三个业务区域。宽屏优先扩展中栏。960–1151 px 可折叠左侧导航或右栏，760–959 px 右栏改抽屉，更窄时保留主区和导航入口。折叠后可通过键盘重新打开。
- 左栏首次显示“默认工作空间”。支持新建、切换、改名和按最近更新查看任务。新建后选中新空间，选择历史任务时加载其详情。工作空间是业务分组，不映射到用户指定的磁盘目录。
- 中栏当前任务与下方新任务草稿分离。输入框一直可达，Agent 选择器只有 Pi，Provider 和 Model 级联。显示模型访问状态、网络发送范围、无工具、时限及必交文件。`Enter` 发送、`Shift+Enter` 换行，中文输入法组词期间不发送。
- 右栏未提交时展示即将使用的配置，查看任务时展示已固定的执行快照、停止按钮、诊断与交付物。修改下一次草稿不改变历史任务。当前模型被移除时保留历史标签并要求为新任务重新选择。
- 切换空间和任务按 ID 隔离缓存、订阅与草稿。失败保留可编辑输入，收到受理回执才清除对应草稿。离线、未配置、额度不足都不影响历史阅读和已核验文件另存。

### 3.2 从提问到交付

```mermaid
flowchart TD
    A[打开工作台] --> B[选择或新建工作空间]
    B --> C[选择 Pi 和 Provider 及 Model]
    C --> D{环境与路由可提交吗}
    D -->|否| E[说明原因并保留草稿]
    E --> C
    D -->|是| F[输入问题并发送]
    F --> G{Host 受理}
    G -->|拒绝| E
    G -->|响应丢失| H[核对原意图与原任务]
    H -->|确认已受理| I[显示任务和排队状态]
    G -->|成功| I
    I --> J[取得名额并启动 Pi]
    J --> K{结束证据}
    K -->|未知| L[待确认并禁止重放]
    K -->|停止或失败| M[保留原因与历史]
    K -->|正常| N[Host 生成并核验 result.md]
    N -->|失败| O[显示交付失败]
    N -->|成功| P[预览或另存]
```

## 4. 进程、包与数据流

```mermaid
flowchart LR
    UI[React 三栏工作台] --> CL[PlatformClient]
    CL --> BR[Preload 白名单]
    BR --> M[Electron Main]
    M <-->|请求与订阅| H[Platform Host]
    H --> C[platform-core]
    C -->|依赖接口| S[storage 适配器]
    S --> DB[(SQLite 与成果文件)]
    H <-->|MessagePort| W[Worker + runtime]
    W <-->|JSONL RPC| PI[独立 Pi CLI]
    PI --> MP[本机 Magpie]
    W -->|只读目录探测| MP
    MP --> AG[受控 Agnes 路由]
```

图中是运行时调用方向。源码依赖按[程序目录](../../architecture/04-Project-Structure.md)与 [Core 设计](../../architecture/05-Platform-Core-Structure.md)组织。`platform-core` 只依赖自己的 `*-repo.ts` 和服务接口，Host 注入适配器。`application/` 编排跨领域事务，`kernel/` 只放真正复用的基础类型。React 不导入 Electron、Node、Drizzle 或内部协议。

```mermaid
sequenceDiagram
    actor U as 用户
    participant D as Desktop
    participant H as Platform Host
    participant S as SQLite
    participant W as Worker
    participant P as Pi RPC
    participant G as Magpie
    U->>D: 选择空间、Pi、模型，发送问题
    D->>H: tasks.submit，绑定 ID 与幂等键
    H->>S: 短事务写入任务、快照、首事件、启动命令
    S-->>H: 提交成功
    H-->>D: TaskReceipt 与游标
    D->>H: 查询快照并从游标订阅
    H->>S: 条件领取，记录发送意图
    H->>W: 启动指定 execution
    W->>P: 隔离启动，核对模型，发送一次 prompt
    P-->>W: started 或其他处置结果
    W-->>H: 可信启动报告
    P->>G: 选定的完整模型路由
    G-->>P: 模型响应
    P-->>W: 最终消息与 agent_settled
    W-->>H: 结束证据与受限文本
    H->>S: 保存结束事实和来源事件
    H->>H: 生成并读回校验 result.md
    H->>S: 事务登记交付和终态
    H-->>D: 已提交事件与新修订号
    U->>D: 预览或另存为
    D->>H: 复核读取权限并取流
```

## 5. Agent、Provider 与模型访问

### 5.1 名称与发现规则

| 词 | 本版含义 | 谁能决定 |
|---|---|---|
| Agent | 一个可选的 Pi 助手，绑定 Pi RPC Profile | Host 提供预置活动版本 |
| Gateway | 本机 Magpie 进程和其兼容 API | 可信端发现并验证回环地址 |
| Pi provider | 私有 `models.json` 中的 `mofang-magpie` | Worker 配置，不显示为业务 Provider |
| Provider | Magpie 路由中明确的提供方，例如 `agnes-cn`、`agnes` | 用户从受控可用列表选择 |
| Model | 提供方下实际存在的 `agnes-2.5-flash` 或 `agnes-3.0-flash` | 用户选择，选项依赖 Provider |
| Binding | 发布版允许的稳定 ID，指向一个精确的 `provider/model` | Host 解析、校验、固定至快照 |

2026-12-14 本机调研记录。Magpie `0.1.6378` 的 `magpie status --json`、`magpie models pi` 和回环 `GET /v1/models` 提供了以下目录样本。目录可见性不证明账号有推理权限。记录时**没有发送真实 prompt**。

| Provider | 2.5 Flash 可见路由 | 3.0 Flash 可见路由 | 产品处理 |
|---|---|---|---|
| `agnes-cn` | `agnes-cn/agnes-2.5-flash` | `agnes-cn/agnes-3.0-flash` | 首选验证两个模型 |
| `agnes` | 本机目录未列出 | `agnes/agnes-3.0-flash` | 用于跨 Provider 验证 |
| `agnes-plugin` | `agnes-plugin/agnes-2.5-flash` | `agnes-plugin/agnes-3.0-flash` | 可选，实际有权且明确允许时加入 |
| `auto` | 可见 | 可见 | 自动路由无固定提供方，排除 |

1. Worker 从受信安装或配置读取 Magpie 地址。用 `magpie status --json` 定位，核对回环地址和 `/api/hello`，读取 `/v1/models`。本机发现端口 `3425` 仅作为样本。拒绝重定向到其他主机、非回环地址及 Renderer 传来的 URL。限制探测响应大小和耗时。
2. Host 计算“发布版允许集合 ∩ 实际目录 ∩ 当前主体授权”，再叠加健康、访问错误和冷却。保留不可用原因。绝不拼接未发现的路由。启用新 Provider 时无需改表单或复制 Agent。
3. 首次只发现目录时显示“可尝试，权限未验证”。在 Pi 版本、无工具、精确选模等硬条件通过后，用户可主动发送。已知拒绝、冷却中或能力未知时禁止相应提交。缺少 Magpie 时给出启动与刷新入口，刷新目录不触发推理。
4. Provider 改变时清除失效 Model，用户确认新选择后才能发送。提交和投递前各复核一次。若队列中的路由已失效则按准备失败结案，不用其他模型替代。快照分别存请求路由和可证实的实际路由，后者可为空。
5. 检查 Magpie 是否对固定路由仍启用了跨提供方回退、重写或重试。已知会改投的配置不可用于固定路由。只有请求证据时标出“实际路由未核实”，不声称已验证真实提供方。不得擅改用户的网关全局配置或自动轮换账号。

### 5.2 访问限制与失败处理

| 信号 | 给用户的信息与动作 | 对任务和队列的影响 |
|---|---|---|
| 网关不可达、目录超时 | 启动或检查 Magpie，刷新目录 | 未受理保留输入，历史可读。已发送时依结束证据判断 |
| 明确的 401、403 | 检查相应提供方登录、授权或套餐 | 标记受影响范围不可用，修复后手动复核，禁止循环重试 |
| 明确的模型不存在、路由下线 | 重新加载目录并显式重选 | 旧任务保留原路由，不推断所有站点下线 |
| 429、速率限制 | 显示冷却截止时间和影响范围 | 如可读取合法 `Retry-After` 则遵循，否则按本地策略短时冷却，不自动重发 |
| 日额度、余额或套餐耗尽 | 展示有依据的重置时间或“待账号恢复” | 无明确恢复信息时不猜测恢复时刻，不通过换账号绕过限制 |
| 5xx、连接中断、响应丢失 | 展示安全错误、最近可信状态和诊断 ID | 明确失败可结案，接收或终止不明时待确认 |
| Pi 仅返回无结构错误 | “模型请求失败，具体原因未确认” | 未拿到原始状态或头时不推断 429、余额或重置时间 |

门槛参数属于 Mofang 初始策略，供实现时验证。目录缓存 60 秒，探测超时 3 秒，启动等待 15 秒，执行预算 120 秒，停止宽限 5 秒，明确限流但无有效重试时间时冷却 60 秒。所有时间使用可注入时钟。按可信信息确定限制作用域，已知共享额度时同组生效，范围不明时暂按网关冷却并解释原因。排队任务到达投递前遇冷却可保持 `Queued`，显示等待原因并允许取消。冷却到期只放行**尚未投递**的任务。

目前没有已核实的固定 RPM、TPM、日额度、模型截止日期或两站权限等价关系。使用真实账号逐条验证。Mofang 不自动重发已投递问题，且记录网关自身重试行为可能无法完全观察的限制。

### 5.3 受限模型的交互示例

| 用户看到的情况 | 输入框与右栏行为 |
|---|---|
| 选择 `agnes-cn` 后切到 `agnes`，原来选的是 2.5 | 清空失效的模型选择，显示“当前提供方未列出 2.5 Flash”，等待用户主动选择 3.0 |
| 已选择 3.0，但推理返回明确的权限拒绝 | 当前任务显示“该账号无权使用所选模型”。对应选项标为受限，给出检查 Magpie 授权与刷新入口 |
| 2.5 请求返回已证实的 429 且可读重试时间为 90 秒 | 按实际返回时间显示冷却，到期解除禁用。该失败任务不会自动再执行 |
| Magpie 离线，用户查看旧结果 | 发送区提示先启动 Magpie。旧结果仍可预览和另存 |

## 6. 公共操作与契约演进

沿用 [API 目录](../../architecture/06-API-Architecture.md) 和 [Schema 架构](../../architecture/08-Schema-and-Contracts-Architecture.md)。Zod 定义字段和输入输出类型，`PlatformClient` 使用推导类型，`DesktopBridge` 通过 `Pick` 选取同名能力。订阅和文件传输单独管理生命周期。

| 使用位置 | 本版操作 | 关键输入及返回 |
|---|---|---|
| 启动 | `getStatus()`、新增 `getCapabilities()` | 保留现有严格状态结构，单独声明是否支持绑定选择和事件版本 |
| 左栏 | `workspaces.list/create/rename` | 创建只传名称，改名带 ID 和修订号，返回当前主体的空间 |
| 输入框 | `agents.list`、`agents.runSummary` | 手动刷新仅重新探测目录。返回预置版本、候选绑定 ID、显示名称、可用性、原因、冷却截止、限制和必交项。成员无权读取管理端 `models.list` |
| 发送与查询 | `tasks.submit/list/get/cancel`、新增 `tasks.inspect` | 受理回执、按空间分页摘要、带快照的详情、停止进展和待确认执行的只读核查 |
| 核对丢失的回执 | 新增 `requests.lookup` | 按当前主体、原操作和幂等键查询，只返回获准读取的原资源引用或未找到 |
| 时间线 | `sessions.events/watch` | 按会话和游标回放、订阅，支持显式取消订阅、快照与缺口 |
| 右栏 | `deliveries.list`、`artifacts.issueTicket` | 获取清单和成果 ID。Main 内部取得短效票据，预览返回安全文本，保存只回传操作结果 |

### 6.1 提交示例

以下为计划新增 `model_binding_id` 后的请求。ID 仅示意，实际由服务端生成。

```json
{
  "schema_version": 1,
  "operation": "tasks.submit",
  "request_id": "req-42",
  "idempotency_key": "intent-7",
  "input": {
    "workspace_id": "ws-1",
    "agent_id": "pi",
    "expected_agent_version_id": "pi-v1",
    "model_binding_id": "binding-2",
    "goal": "列出三个访谈问题，每行一个。",
    "input_refs": []
  }
}
```

- [现有提交 Schema](../../../packages/contracts/src/public/tasks.ts) 为 `strictObject`。新增可选字段并保留原 v1 样本。新客户端确认 Host 支持后才发送。旧请求只有在发布版本固定了唯一默认选择时才能省略该字段，否则提示重新选模。禁止把不受支持的选择静默丢弃。
- [数据库设计 §3](../../data/01-Database-Schema.md) 的 `single_binding` 限制每个 AgentVersion 只有一个 `model` 引用。保留唯一约束。v0.1 采用**一份版本化模型选择策略**，在该 `model` 配置的 `spec_json` 内保存多个 `{id, provider, model, route}` 候选。`model_binding_id` 是其中的候选 ID。Host 以发布版与候选 ID 联合解析。实施时给该结构独立 Schema 和版本，避免与旧单模型配置混读。
- `goal` 去除首尾空白后建议 1–8000 字符，空间名 1–64 字符。首版 `input_refs` 必须为空。只接受受控字段，拒绝主机路径、凭证、任意 URL、命令行参数和覆盖引擎配置的字段。既有 `instructions` 作为用户文本处理。
- 每次单次请求新建 `request_id`，同一意图保留 `idempotency_key`。Host 先校验身份与资源可见性，再按键查重。相同规范输入返回原资源的当前授权视图，跨版本重送也不重新创建。异义返回 `KEY_CONFLICT`。新意图才校验活动发布版与可用性，变更返回 `VERSION_CHANGED`。
- 客户端关闭写请求自动重试。发送前只持久化待核对的意图键和空间引用。响应丢失先查 `requests.lookup`，找到即打开原任务。未找到时保留原键供用户核对后重送同一内容。修改输入创建新意图，原意图未决时提示重复成本。

## 7. 本机身份、数据与调度

### 7.1 本机身份

本版面向一个 Windows 用户的私有数据目录。首次使用仅在明确的本机模式与空库中初始化。Main 通过系统保护的 `safeStorage` 保管随机本机凭据，Host 仅持有校验材料和引用。新库事务创建 `users`、`user_roles`、`platform_state` 和默认空间。`credential_ref` 指向真实的本机凭据记录，`first_admin_id` 对应初始化主体。日常业务按成员及空间所有者权限检查。

每次启动由受信 Main 与 Host 在私有连接验证本机身份，业务 IPC 从已验证窗口会话取得主体。Renderer 无权传 `owner_id` 或切换用户。凭据缺失、已初始化库不匹配、用户被停用或系统加密不可用时停止业务访问，保留诊断。禁止取库中首个用户自动登录或覆盖旧实例。这一模式不开放远程访问，同一 Windows 账号下其他进程的风险需在安装说明中说明。

### 7.2 SQLite 最小持久化范围

沿用 [数据设计](../../data/01-Database-Schema.md) 中的主外键、状态和查询约定。以下按实际用例建表，已发布的 `0000_identity.sql` 保持不变。

| 领域 | 本版使用的表 | 必须保证的关系或简化 |
|---|---|---|
| 身份与空间 | 已有 `users`、`platform_state`，新增 `user_roles`、`workspaces` | 本机凭据校验材料单独受保护保存。每个 owner 最多一个默认空间，空间 ID 与 owner 组合约束任务归属 |
| 预置 Agent | `agents`、`agent_versions`、`catalog_entries`、`catalog_versions`、`agent_bindings` | 种子幂等。单一 Profile 加一个版本化模型策略。探测历史先以环境快照记录 |
| 受理 | `requests`、`tasks`、`sessions`、`executions`、`snapshots` | 唯一受理键、一个任务一个会话和一个初始执行。快照按 `spec/context/policy/environment` 保存不可变信息 |
| 调度和证据 | `commands`、`receipts`、`events` | 命令 ID 唯一，记录代际、发送阶段和来源键。`(session_id, sequence)` 唯一。原生身份随回执保留，无法取得时明确标记 |
| 交付 | `delivery_items`、`delivery_attempts`、`artifacts` | 执行、来源事件、尝试与必交项同属一个任务。受限文件引用、大小、摘要和可用性可追溯 |

这是一组裁剪后的迁移，不能直接复制引用了未创建表的完整 DDL。单 Host 用单实例锁和执行表条件唯一索引代替多级租约表。命令、回执保留必要的执行外键及代际值，省去独立实例表。已提交事件可回放，暂不建独立通知表。下载票据为 Host 维护的短效一次性内存凭据，重启即失效。以后扩展多 Worker 前再引入租约、名额和持久通知。

### 7.3 受理与投递顺序

1. Host 预检主体、工作空间、版本、绑定和限制。将网络探测放在事务外，事务内复查所引用版本和有效期。
2. 单个事务写入受理记录、Task、Session、Execution、快照、`result.md` 必交项、首条事件和 `start` 命令。任一失败全部回滚。提交后返回 `TaskReceipt`，此时仅表示已受理。
3. 按 `created_at, id` 选择可运行任务。使用条件更新与唯一索引防止双领。`Preparing` 至终态之前占用唯一名额，`Unknown` 和 `NeedsAttention` 保留名额。请求取消与发送意图在同一修订号上竞争。
4. 重新验证主体、固定路由、工具限制和 Worker 代际。先持久化可能发送的意图，再向 Worker 投递。收到同一命令的回执按来源键去重。若两步之间崩溃，按可能已发送处理。只有确定从未投递的任务才可继续调度。
5. 状态、任务修订、事件序号和回执在同一事务内提交，之后才通知订阅者。客户端按快照高水位补历史再订阅，订阅建立时补齐期间发生的事件。乱序、缺口或重连可用 `sessions.events` 和 `tasks.get` 修复。

## 8. Pi 运行与状态裁决

### 8.1 Worker 适配

本机 `@earendil-works/pi-coding-agent` `1.10.0` 已做离线 RPC 检查。隔离目录中使用无推理服务的回环地址，`get_state` 返回精确的 `agnes-cn/agnes-2.5-flash`，`set_auto_retry` 可关闭自动重试，`set_model` 可切至 `agnes/agnes-3.0-flash`。实际执行每个任务固定模型，不在运行中切换。复核以对应安装包 `docs/rpc.md`、`docs/rpc-commands.md`、`docs/models-configuration.md`、`docs/settings.md` 及 T01 证据为准。

```text
<node> <pi-cli-entry> --mode rpc --no-session --agent-dir <private-dir>
  --no-tools --no-extensions --no-mcp --no-skills --no-prompt-templates
  --no-themes --no-context-files --no-approve --offline
  --provider mofang-magpie --model <exact-route>
```

- Worker 使用已验证的 Node 可执行文件和 Pi 包入口，以参数数组、`shell: false` 启动。独立 cwd、agent-dir、临时目录、环境白名单，排除全局鉴权、代理注入、Node 启动选项与项目上下文。`--offline` 不能提供网络沙箱。禁用工具也不等于操作系统隔离。
- 私有 `models.json` 只生成当前绑定，使用 `openai-completions`、网关 `/v1` 与完整模型 ID。Provider 密钥由 Magpie 管理。网关自身需要认证时只允许受信本地凭据通道，无法安全传递则提示未配置。能列模型不代表推理免认证。
- 限制一次提问只发一个 `prompt`。禁用自动重试、provider 级重试和自动压缩，依据已验证的版本配置并用故障注入统计真实出站请求数。逐行解析 stdout，stderr 只做脱敏诊断，先装事件监听再发命令。限制行长、累计消息大小和超时。
- `prompt` 成功且 `disposition=started` 可进入 `Running`。`handled` 表示未启动，`queued` 需等真实启动证据。`agent_end` 不能单独触发交付。等待 `agent_settled`，核对未中止、同次运行的最终 assistant `message_end` 和正常 `stopReason`。截断、错误、工具请求和空回答均不能登记为已交付。事件先于命令响应时按同一执行归并。

### 8.2 状态与恢复表

| 可证实的情况 | `execution_state` | `task_result` 与后续操作 |
|---|---|---|
| 受理、已取得名额、投递中、已启动 | `Queued → Preparing → Starting → Running` | `pending`，展示当前进度 |
| 投递前取消获胜 | `Cancelled` | `cancelled`，禁止生成调用 |
| 已投递后用户停止或超时 | `Interrupting` | `pending`，发送一次 `abort` 并等待证据 |
| 确认中断或确认超时停止 | `Interrupted` / `TimedOut` | `interrupted` / `timed_out`，无有效交付 |
| 原生自然完成先被证实 | `Finalizing` | `pending`，注明停止未生效，开始校验文件 |
| 明确准备或执行失败 | `Failed` | `execution_failed`，标记 `preparation` 或 `execution` |
| 原生正常，必交项校验失败 | `Failed` | `delivery_failed`，保留 `runtime_outcome=normal` 和 `failure_phase=delivery` |
| 必交项已通过 | `Succeeded` | `delivered`，允许读取成果 |
| 接收、停止、重启后运行事实不明 | `Recovering → Unknown / NeedsAttention` | 保持 `pending`，显示最近可信时间、诊断 ID 和核查入口 |

关闭窗口时停止新领取，对活动执行请求受控停止，宽限期后保存待核查记录。只处理该执行确实拥有的进程，禁止按进程名批量终止。重启时先扫未完成的命令与交付，再开放调度。已确认未投递的队列继续运行，可能已投递的任务只做 `inspect`。核对启动代际、原生身份、回执与受控进程退出证据。确认异常退出可按失败结案，缺乏证据则保留待确认并提示名额被占用。PID、超时或断连单独都不足以证明终止。核对不触发第二次模型调用。

## 9. 结果、存储与另存

1. 仅使用本次 Pi 返回、通过消息结构和结束证据校验的最终 assistant 文本。结果仍按不可信内容处理。排除推理片段、工具消息、stderr、指令和元数据。初始文件上限取 1 MiB，按 UTF-8 字节数计算，禁止静默截断。
2. Host 先把候选内容写到执行专属的受控暂存区，随后持久化 `runtime.finished`、来源事件、候选摘要和交付尝试，进入 `Finalizing`。文件操作在事务外进行。只使用服务端生成的对象键，忽略模型声称的路径和链接。
3. 在同一文件系统内原子落到执行专属的 `result.md`，拒绝路径逃逸和符号链接替换。重新打开并核对非空、UTF-8、大小和 SHA-256。事务内登记 `artifact_id`、来源、`verified` 和终态。重复收尾不得产生第二份成果。
4. 重启时按已登记尝试和摘要核对临时或正式对象。只恢复同一份文件，缺失或不匹配时明确失败。无来源的残留对象隔离，禁止从任意目录捡取同名文件。禁止为了修复交付而重新调用 Pi。
5. 通过 `packages/client/src/host-files.ts` 定义 `previewArtifact` 和 `saveArtifactAs`，入参只接受成果 ID。中栏预览和复制读取同一核验对象。首版用纯文本安全显示 Markdown，禁止执行 HTML、脚本或加载远端资源。另存由 Main 打开系统对话框，用户选好位置后按成果 ID 取一次性票据，Host 在签发和取流时均复核授权及文件可用性。用户取消、目标只读或磁盘满仅影响另存结果。

## 10. 验收、风险与结论

### 10.1 最小验收矩阵

| 编号 | 验收动作 | 可核查结果 | 负责开发任务 |
|---|---|---|---|
| A01 | 全新启动、重启、断开 Magpie | 默认三栏、唯一默认空间、离线历史可读 | T03、T04、T10 |
| A02 | 创建两个空间，在同空间连续创建两个任务，来回切换 | 归属、草稿、会话、事件和同名文件均隔离 | T04、T06、T10、T11 |
| A03 | 展开 Agent，切换 Provider、模型及失效选项 | 只有 Pi，模型按目录过滤，快照与选择一致 | T01、T02、T05、T11 |
| A04 | 双击、丢回执、同键改内容、排队取消 | 原意图只有一条初始执行，异义冲突，取消未投递任务零调用 | T06、T08 |
| A05 | 注入拒绝、限流、断流、停止竞态、Host 或 Worker 重启 | 原因可辨、无静默切换、无自动重发、未知无假成功 | T05、T07、T08 |
| A06 | 正常结果、空答、截断、磁盘满、另存取消、文件损坏 | 可信成功才可交付，失败分阶段，另存不改变交付事实 | T07、T09、T11 |
| A07 | 跨主体查询、伪造路由、撤权、恶意文本和路径 | 不泄露正文或凭证，无越权读取和外部执行 | T02–T05、T07–T09 |
| A08 | 打包应用运行真实问题，逐个核对模型与提供方 | 成果可读，保留脱敏证据，分别报告两模型和多 Provider 覆盖 | T01、T12 |

### 10.2 真实路由的验证顺序

| 计划样例 | 要验证的能力 | 没有权限时 |
|---|---|---|
| `agnes-cn/agnes-2.5-flash` | 2.5 的真实访问与文件交付 | 记录拒绝事实。经用户明确选择，可另测授权的同模型路由 |
| `agnes/agnes-3.0-flash` | 3.0 的真实访问与跨 Provider 选择 | 记录权限或目录差异，不能用别的站点冒充 |
| `agnes-cn/agnes-3.0-flash` | 同一 Provider 下切模型的验证 | 可离线测级联，真实运行状态单列 |

每个样例记录版本、时间、预期与可核实的实际路由、脱敏错误、原生结束事实、任务结论、文件大小与摘要。不要在探测中批量压测限额。优先以最少真实请求覆盖两个模型和两个 Provider。若前两条已满足覆盖，第三条可选。

- **离线通过**需要自动化测试与桌面替身链路通过，不能据此判定真实访问成功。
- **受限演示**需要至少一条真实 Pi → Magpie → Agnes → 文件 → 另存成功，同时列出缺少的模型、Provider 或打包证据。
- **v0.1 完整通过**需要 A01–A08 通过、打包应用成功覆盖两个目标模型及至少两个明确 Provider、无越权、重复执行或虚假交付。未核实项保留为未验证，不能用别名补足覆盖。

关键残余风险是外部 Pi 与 Magpie 版本变化、账号权限和网关实际路由不可见，以及异常断电后无法证实执行是否终止。分别通过兼容性探测、逐路由证据和保守恢复处理。完整 V1.0 的验收仍按[测试与验收方案](../../product/05-Test-and-Acceptance.md)单独执行。

## 11. 实施入口与参考

任务依赖和当前进度见[任务索引](README.md)。业务分解参考[业务流程与核心概念](../../product/06-Business-Flows-and-Concepts.md)、[产品模块设计](../../product/07-Product-Modules-and-Features.md)、[平台架构](../../architecture/02-Platform-Architecture.md)、[技术架构](../../architecture/03-Technical-Architecture.md)。开发和检查遵循[工程指南](../../../DEVELOPMENT.md)与[编码规范](../../ai/react-typescript-style-guide.md)。外部协议以 T01 所记录的安装版本和实际行为为准。

> 文档名称：Multi-Agent Platform Architecture V1  
> 文档类型：核心技术架构与领域模型规范  
> 文档版本：V1.0  
> 状态：Architecture Baseline / Draft  
> 编写日期：2026-12-04  
> 适用范围：Multi-Agent Platform Agent Platform 核心模块  
> 首批 Runtime：OpenAI Codex App Server、Pi Coding Agent（优先 Pi RPC，SDK 作为可选接入模式）  
> 推荐技术栈：Python、FastAPI、Pydantic、PostgreSQL、Redis/任务队列、Object Storage  
> 架构策略：模块化单体 + 独立 Runtime Worker + 可插拔 Runtime Adapter  
> 上位文档：  
>
> - 《Multi-Agent Platform Product Requirements V1》  
> - 《Multi-Agent Platform：三阶段开发路线图与五大自研核心实现方案 V1》  
> - 《Multi-Agent Runtime Adapter Architecture V1》

---

## 文档说明

本文定义 Multi-Agent Platform 中 Agent Platform 的领域模型、模块边界、核心数据结构、状态机、接口和实现约束。重点覆盖：

- Agent Definition
- Agent Registry
- Agent Version
- Agent Profile
- Capability Registry
- Runtime / Model / Tool / Skill Binding
- Agent Lifecycle
- Agent Session
- Runtime Session Binding
- Agent 与 Task、Execution、Harness、Runtime Adapter 的协作关系

本文是 Agent Platform 专项架构，不重新定义 Codex/Pi 的底层协议，不替代 Runtime Adapter Architecture，也不实现 Multi-Agent Orchestrator 的任务规划和 DAG 调度。

### 设计依据标记

本文使用以下标记区分设计来源：

- **[基线]**：来自三份上位文档已经明确的产品或架构决策。
- **[补充]**：为形成可实施架构而增加的技术设计，需在评审时确认。
- **[预留]**：为 V1.1 / V1.2 预留的数据结构或扩展点，V1.0 不要求完整实现。

---

# 1. 建设目标与架构结论

## 1.1 建设目标

Agent Platform 是 Multi-Agent Platform 的 Agent 管理与控制层，负责定义 Agent 是谁、承担什么职责、具备哪些能力、绑定哪些执行资源，以及如何在平台中注册、发布、发现、调用和管理。

Agent Platform 需要提供以下能力：

1. **统一 Agent Definition**：建立平台自己的规范化 Agent 定义，不直接把 Codex 或 Pi 的配置文件作为平台唯一数据源。
2. **Agent Registry**：统一管理 Agent 的注册、查询、分类、启停和发现。
3. **Agent Version**：支持草稿编辑、不可变版本发布、历史追溯和版本回滚。
4. **Capability 管理**：描述 Agent 的业务能力，并区分 Agent 声明能力与 Runtime 原生能力。
5. **资源绑定**：管理 Agent 与 Runtime Profile、Model Profile、Tools、Skills、Context 和 Policy Profile 的引用关系。
6. **生命周期管理**：管理 Agent 从 Draft 到 Active、Disabled、Deprecated、Archived 的状态变化。
7. **Agent Session 管理**：维护平台级会话，并与 Runtime 原生 Thread/Session 建立映射。
8. **执行配置固定**：每次 Execution 固定 Agent Version、Runtime、模型、工具、技能、策略和上下文快照。
9. **多 Agent 扩展**：为 V1.1 的 Router、Dispatcher、Supervisor 提供稳定的 Agent 元数据与 Capability 查询接口。
10. **可审计和可追溯**：Agent 创建、修改、发布、停用、归档、版本回滚和会话操作均可追踪。

## 1.2 非目标

Agent Platform 不负责：

- 实现 LLM 推理循环或 Agent Loop。
- 实现 Codex Thread、Pi Session 等 Runtime 原生会话内部机制。
- 直接启动和管理 Runtime 子进程。
- 执行 Shell、文件编辑、浏览器或业务工具调用。
- 决定每个 Mission 应拆解成哪些 Task。
- 承担 Planner、Supervisor、Router、Dispatcher 和 Task DAG 的完整编排职责。
- 代替 Harness 做工具授权、审批、Sandbox、恢复和审计决策。
- 代替 Tool Registry、Skill Registry、Model Provider 或 Runtime Control Plane 成为资源本身的管理方。

## 1.3 核心架构决策

| 主题 | 架构决策 | 依据/阶段 |
|---|---|---|
| Agent 定义 | 平台维护规范化 AgentDefinition | [基线] V1.0 |
| Agent 注册 | Agent Registry 管理 Agent 主记录和检索 | [基线] V1.0 |
| Agent 版本 | 发布后生成不可变 AgentVersion | [基线] V1.0 |
| 版本固定 | Execution 固定引用 agent_version_id | [基线] V1.0 |
| Runtime 绑定 | Agent 引用 RuntimeProfile，由 Adapter 执行协议适配 | [基线] V1.0 |
| Model 绑定 | Agent 引用 ModelProfile，不保存明文密钥 | [基线] V1.0 |
| Tool/Skill 绑定 | Definition 声明可申请使用的资源，执行时仍由 Policy 授权 | [基线] V1.0 |
| Session | 平台 AgentSession 与 Runtime Native Session 分离 | [基线] V1.0 |
| 多 Agent | V1.0 管理多个 Agent 和独立任务；V1.1 才实现自动分工协作 | [基线] |
| 部署 | 模块化单体 + 独立 Runtime Worker | [基线] |
| 数据库 | PostgreSQL 保存核心业务状态 | [基线] |
| 企业治理 | RBAC/ABAC、Delegation、完整发布治理在 V1.2 | [基线] |

## 1.4 Agent Platform 在整体架构中的位置

```text
┌──────────────────────────────────────────────────────────────┐
│                    Application & API                         │
│ Agent Center / Workspace / Task Center / REST / SSE          │
└──────────────────────────────┬───────────────────────────────┘
                               │
┌──────────────────────────────▼───────────────────────────────┐
│                 Multi-Agent Orchestrator                     │
│ Mission / Planner / Router / Dispatcher / Supervisor         │
│ V1.0：单任务入口；V1.1：多 Agent 协作                          │
└──────────────────────────────┬───────────────────────────────┘
                               │ Agent Resolve / Assignment
┌──────────────────────────────▼───────────────────────────────┐
│                       Agent Platform                          │
│                                                              │
│  Agent Registry       Agent Definition       Agent Version   │
│  Agent Profile        Capability Registry    Lifecycle       │
│  Runtime Binding      Model Binding           Tool/Skill      │
│  Agent Session        Runtime Session Binding                 │
└──────────────────────────────┬───────────────────────────────┘
                               │ Resolved Agent + Version
┌──────────────────────────────▼───────────────────────────────┐
│                     Harness Governance                        │
│ Execution Spec / Context / Policy / Approval / Recovery       │
└──────────────────────────────┬───────────────────────────────┘
                               │ Runtime Contract
┌──────────────────────────────▼───────────────────────────────┐
│                  Runtime Control Plane                        │
│ Runtime Manager / Adapter Registry / Capability Resolver      │
└──────────────────────────────┬───────────────────────────────┘
                               │
┌──────────────────────────────▼───────────────────────────────┐
│                     Runtime Adapter                           │
│                  Codex Adapter / Pi Adapter                    │
└──────────────────────────────┬───────────────────────────────┘
                               │
                    Native Agent Runtime
```

横向支撑：

- Event System：执行事件、Agent 管理事件、Session 事件。
- Artifact System：保存 Agent 执行产生的正式交付物。
- Database：保存 Agent、Version、Binding、Session 和审计数据。
- Secrets：保存 Provider 凭据和敏感配置。
- Observability：日志、指标、Trace 和操作审计。

## 1.5 Agent Platform 内部模块

| 模块 | 核心职责 | 主要实体/服务 |
|---|---|---|
| Agent Registry | Agent 注册、查询、过滤、启停入口 | Agent、AgentRegistry |
| Definition Manager | Definition 创建、校验、草稿编辑 | AgentDefinition |
| Profile Manager | 展示信息和分类元数据 | AgentProfile |
| Version Manager | 版本生成、发布、历史、回滚 | AgentVersion |
| Capability Registry | 能力声明、分类、检索 | Capability、AgentCapability |
| Binding Manager | 管理 Runtime/Model/Tool/Skill 引用 | AgentBinding |
| Lifecycle Manager | Agent 状态迁移和生命周期操作 | LifecycleState |
| Session Manager | 平台会话创建、查询、关闭、归档 | AgentSession |
| Session Binding Manager | 平台 Session 与 Runtime Session 映射 | RuntimeSessionBinding |
| Agent Resolver | 根据 ID、版本、能力和状态解析 Agent | ResolvedAgent |
| Audit Integration | 记录 Agent 管理和生命周期操作 | AuditRecord |

---

# 2. 核心领域模型与概念边界

## 2.1 核心对象定义

| 对象 | 所属模块 | 定义 | 生命周期特征 |
|---|---|---|---|
| Agent | Agent Platform | Agent 的稳定身份和主记录 | 长期存在，可停用和归档 |
| AgentDefinition | Agent Platform | Agent 的角色、指令、能力和执行配置规范 | 草稿可编辑，发布后冻结为版本 |
| AgentProfile | Agent Platform | 面向用户展示的名称、描述、图标、分类等信息 | 可随草稿更新并随版本快照 |
| AgentVersion | Agent Platform | 一份不可变的 Agent 配置快照 | 创建后不可修改 |
| Capability | Capability Registry | 平台统一的能力标识和说明 | 可治理、可扩展 |
| AgentCapability | Agent Platform | Agent 声明具备的业务能力 | 随 AgentVersion 固定 |
| RuntimeProfile | Runtime Control | Runtime 类型、连接方式、启动参数和能力配置 | 独立管理 |
| RuntimeBinding | Agent Platform | Agent 对 RuntimeProfile 的引用及要求 | 随 AgentVersion 固定 |
| ModelProfile | Model Management | 模型供应商、模型标识和参数配置引用 | 独立管理 |
| ModelBinding | Agent Platform | Agent 对 ModelProfile 的引用 | 随 AgentVersion 固定 |
| Tool | Tool Registry | 工具元数据、输入输出 Schema 和风险级别 | 独立管理 |
| AgentTool | Agent Platform | Agent 对 Tool 的声明式绑定 | 随 AgentVersion 固定 |
| Skill | Skill Registry | 可复用的专业操作说明和工作方法 | 独立版本化 |
| AgentSkill | Agent Platform | Agent 对 Skill 版本的绑定 | 随 AgentVersion 固定 |
| AgentSession | Agent Platform | 平台级连续交互会话 | 可包含多个 Execution |
| RuntimeSessionBinding | Runtime Control / Agent Platform | 平台 Session 与 Runtime 原生 Session 的映射 | 可失效、重建或归档 |
| Execution | Harness | Task 的一次具体执行尝试 | 独立状态机 |
| ExecutionSpec | Harness | 本次执行实际使用的不可变配置快照 | 创建后不可变 |

## 2.2 关键概念区别

### Agent 与 AgentDefinition

- `Agent` 是稳定的身份实体，拥有 `agent_id`。
- `AgentDefinition` 是描述 Agent 行为和配置的规范化文档。
- Agent 可以有多个 Definition 草稿修订，但每次正式发布都生成独立的 AgentVersion。
- Agent ID 不因名称、Prompt 或 Runtime 配置修改而改变。

### Agent 与 AgentVersion

- Agent 表示“这是哪个 Agent”。
- AgentVersion 表示“本次执行使用的是这个 Agent 的哪一份配置”。
- Agent 可以有多个历史版本，但同一时刻只有一个默认 Current Published Version。
- 已运行的 Execution 必须固定版本，不跟随 Current Version 自动变化。

### Agent Capability 与 Runtime Capability

| 类型 | 表达内容 | 示例 | 管理方 |
|---|---|---|---|
| Agent Capability | Agent 能完成的业务工作 | company_research、code_review、report_writing | Agent Platform |
| Runtime Capability | Runtime 支持的执行机制 | stream_events、interrupt、resume_session、workspace_binding | Runtime Adapter |
| Tool Capability | 可调用的具体操作 | web_search、file_write、erp_query | Tool Registry |
| Skill Capability | 可复用的专业工作方法 | competitor_analysis、financial_analysis | Skill Registry |

Agent 声明 `company_research` 不代表 Runtime 原生支持某项能力；Agent 绑定 `web_search` 也不代表执行时自动获准调用该工具。能力匹配、Runtime 能力检查和 Policy 授权是三个独立步骤。

## 2.3 Agent 与 Task / Execution / Session 的关系

```text
Agent
  │
  ├── 1:N AgentVersion
  │       │
  │       ├── Runtime Binding
  │       ├── Model Binding
  │       ├── Capability Declarations
  │       ├── Tool Bindings
  │       └── Skill Bindings
  │
  └── 1:N AgentSession
          │
          ├── 1:N Execution
          │       ├── Task
          │       ├── AgentVersion (pinned)
          │       ├── ExecutionSpec
          │       ├── RuntimeInstance
          │       ├── Events
          │       ├── Approvals
          │       └── Artifacts
          │
          └── 0:N RuntimeSessionBinding
                    ├── Runtime Type
                    ├── Native Session ID
                    └── Runtime Instance
```

核心关系：

| 关系 | 定义 | 约束 |
|---|---|---|
| Agent 1:N AgentVersion | 一个 Agent 有多个配置版本 | 版本内容不可变 |
| Agent 1:N AgentSession | 一个 Agent 可以拥有多个平台 Session | Session 归属一个 Agent |
| AgentVersion 1:N AgentSession | 一个版本可被多个 Session 使用 | Session 创建时固定版本 |
| AgentSession 1:N Execution | 一个 Session 可包含多次执行 | 每次执行有独立 Execution ID |
| Execution N:1 AgentVersion | 一次执行使用一个固定版本 | 不允许运行中切换 |
| AgentSession 1:N RuntimeSessionBinding | 一个平台 Session 可关联原生会话映射 | 不将 Native ID 当平台主键 |
| Task 1:N Execution | 一个 Task 可有多次尝试 | 每次重试创建新的 Execution |

## 2.4 Agent 与 Workspace 的边界

Workspace 是任务组织、文件边界和上下文共享资源空间，不是 Agent 容器，也不是 Runtime Session 容器。

- 一个 Workspace 可以包含多个 Task。
- 每个 Task 可以指定不同 Agent。
- Agent Definition 不应保存某个 Workspace 的绝对宿主机路径。
- Execution 启动时由 Workspace/Sandbox 服务提供受控目录。
- Agent Version 可声明 Workspace 访问要求，但不能自行扩大访问权限。

---

# 3. Agent Definition 设计

## 3.1 设计目标

Agent Definition 是平台自己的规范化配置契约。它应具备以下特点：

1. 与具体 Runtime 配置格式解耦。
2. 结构化、可校验、可版本化。
3. 支持 Runtime、Model、Capability、Tool、Skill 和 Policy 引用。
4. 能够转换为不同 Runtime 所需的配置或输入。
5. 不保存明文密钥、用户私有路径或运行时对象。
6. 支持执行时生成不可变的 Effective Definition / Execution Spec。

## 3.2 Definition 结构

推荐采用 YAML/JSON 作为可导入导出的 Definition 表达形式，数据库内部使用 JSONB 保存规范化结构。

```yaml
api_version: platform/v1
kind: AgentDefinition

metadata:
  id: company_researcher
  name: Company Researcher
  description: Researches companies, products and competitors
  tags:
    - research
    - analysis
  category: research
  visibility: private

spec:
  role:
    title: Company Research Analyst
    responsibility:
      - Collect company and product information
      - Analyze market positioning
      - Produce evidence-based reports

  runtime:
    profile_ref: codex-default
    required_capabilities:
      - stream_events
      - workspace_binding

  model:
    profile_ref: research-model
    parameters:
      temperature: 0.2

  instructions:
    system_prompt_ref: prompt://company-researcher/v1
    instruction_version: "1"

  capabilities:
    - company_research
    - product_analysis
    - competitor_analysis
    - report_writing

  tools:
    allow:
      - web_search
      - browser
      - document_writer

  skills:
    - skill_ref: company-research@1.2.0
    - skill_ref: competitor-analysis@1.0.0

  context:
    sources:
      - project
      - knowledge
    include_session_memory: true

  execution:
    timeout_seconds: 1800
    max_tool_calls: 100
    max_retries: 2
    max_parallel_tasks: 3

  governance:
    policy_profile_ref: research-default
    approval_profile_ref: standard

  input:
    schema_ref: schema://company-research-input/v1

  output:
    schema_ref: schema://research-report/v1
    expected_artifacts:
      - type: document
        format: markdown
```

说明：

- 上述 YAML 是平台规范示例，不是 Codex 或 Pi 的原生配置文件。
- `profile_ref`、`skill_ref`、`schema_ref` 等均为平台资源引用，不应直接携带密钥。
- 具体字段由 Pydantic Schema 校验。
- 未知扩展字段应通过受控 `extensions` 命名空间管理，不能让 Runtime 私有字段污染平台公共契约。

## 3.3 Definition 字段规范

| 字段 | 类型 | 必填 | 说明 |
|---|---|---:|---|
| api_version | string | 是 | Definition Schema 版本，如 platform/v1 |
| kind | string | 是 | 固定为 AgentDefinition |
| metadata.id | string | 是 | Agent 稳定标识，创建后不随名称变化 |
| metadata.name | string | 是 | 展示名称 |
| metadata.description | string | 是 | Agent 职责描述 |
| metadata.tags | string[] | 否 | 检索标签 |
| metadata.category | string | 否 | Agent 分类 |
| metadata.visibility | enum | 是 | private / project / shared（V1.0 可先支持 private） |
| spec.role | object | 是 | 角色、职责和工作边界 |
| spec.runtime | object | 是 | Runtime Profile 引用和 Required Capabilities |
| spec.model | object | 是 | Model Profile 引用和允许参数 |
| spec.instructions | object | 是 | 系统指令引用及版本 |
| spec.capabilities | string[] | 否 | Agent 业务能力声明 |
| spec.tools | object | 否 | 工具绑定声明 |
| spec.skills | object[] | 否 | Skill 及其版本引用 |
| spec.context | object | 否 | 上下文来源和装配要求 |
| spec.execution | object | 否 | 超时、工具调用数、重试等默认限制 |
| spec.governance | object | 否 | Policy / Approval Profile 引用 |
| spec.input | object | 否 | 输入 Schema |
| spec.output | object | 否 | 输出 Schema 和预期产物 |
| spec.extensions | object | 否 | 有命名空间的扩展配置 |

## 3.4 Definition 与运行时配置分离

Agent Definition 只保存平台级声明和资源引用。Runtime Adapter 将其转换为目标 Runtime 可消费的配置。

```text
AgentDefinition
      │
      ▼
Agent Resolver
      │
      ├── Resolve RuntimeProfile
      ├── Resolve ModelProfile
      ├── Resolve Tool Bindings
      ├── Resolve Skill Versions
      ├── Resolve Context Requirements
      └── Resolve Policy Profile
      │
      ▼
Effective Agent Configuration
      │
      ▼
Harness Execution Spec Builder
      │
      ▼
Runtime Adapter
      │
      ├── Codex-specific configuration
      └── Pi-specific configuration
```

禁止：

- 在公共 Definition 中写入 Codex 私有 Thread ID。
- 在公共 Definition 中写入 Pi 私有 Session 文件路径。
- 在 Agent Definition 中保存 Provider API Key。
- 让前端直接提交 Runtime 私有参数并绕过平台 Schema。
- 将 Tool Binding 当作最终授权结果。

## 3.5 Definition 校验

Definition 发布前必须执行以下校验：

| 校验类别 | 校验内容 | 失败处理 |
|---|---|---|
| Schema Validation | 字段类型、必填字段、枚举、格式 | 阻止发布 |
| Reference Validation | Runtime/Model/Tool/Skill/Policy 引用存在 | 阻止发布 |
| Runtime Capability | Required Capabilities 满足 | 阻止发布或明确降级（按策略） |
| Permission Validation | 资源引用在发布者授权范围内 | 阻止发布 |
| Secret Validation | Definition 不包含明文密钥 | 阻止发布 |
| Version Compatibility | Skill、Prompt、Schema 版本兼容 | 阻止发布或警告 |
| Resource Limit Validation | Timeout、并发、调用上限处于允许范围 | 阻止发布或规范化 |

校验结果应形成 `ValidationReport`，包含错误、警告、引用检查结果和兼容性结果。

## 3.6 Definition 的草稿修订

[补充] Agent 主记录可以维护一个可编辑 Draft 指针：

- `draft_definition`：当前草稿内容。
- `draft_revision`：草稿修订号，每次保存递增。
- `current_version_id`：当前正式发布版本。
- `latest_version_id`：最新生成的版本（若与当前激活版本不同）。
- `published_version_id`：当前供新任务默认使用的发布版本。

草稿保存不创建正式 AgentVersion；发布操作才创建不可变 AgentVersion。

---

# 4. Agent Registry 设计

## 4.1 职责

Agent Registry 是 Agent 的统一注册与发现入口，负责：

- Agent 创建和唯一标识分配。
- Agent 主记录和 Profile 管理。
- Agent 列表、详情和检索。
- 根据状态、分类、标签、Capability、Runtime 进行过滤。
- Agent 启用、停用和归档入口。
- 解析 Agent 当前可用版本。
- 为 Task 创建和 Orchestrator 路由提供 Agent 查询服务。

Registry 不负责：

- 直接启动 Runtime。
- 直接执行 Agent。
- 决定 Mission 的 Task 拆解。
- 代替 Policy Engine 判断工具是否允许执行。

## 4.2 Agent 标识

建议采用平台生成的 UUIDv7 作为数据库主键，同时提供稳定的 `slug` 作为可读标识。

| 字段 | 示例 | 约束 |
|---|---|---|
| id | UUIDv7 | 全局唯一、不可变 |
| slug | company-researcher | 同一部署实例内唯一 |
| name | Company Researcher | 可修改 |
| owner_id | user_xxx | 创建者/责任人 |
| status | ACTIVE | 生命周期状态 |
| current_version_id | av_xxx | 当前默认版本 |
| created_at | timestamp | 创建时间 |
| updated_at | timestamp | 更新时间 |

`slug` 不是权限凭证，不应暴露敏感信息。

## 4.3 Registry 查询能力

V1.0 支持：

- 按 ID / slug 精确查询。
- 按名称和描述搜索。
- 按生命周期状态过滤。
- 按分类和标签过滤。
- 按 Runtime Profile 过滤。
- 按 Capability 过滤。
- 按 owner 过滤。
- 分页和稳定排序。

V1.1 扩展：

- 按多项 Capability 做 AND / OR 匹配。
- 按 Runtime Capability 和资源约束过滤。
- 为 Router 提供候选 Agent 集合。
- 根据任务要求返回候选 Agent 的匹配原因。

## 4.4 Agent Resolver

Agent Resolver 将一个 Agent 引用解析为可用于执行的固定配置。

输入：

```python
class ResolveAgentRequest(BaseModel):
    agent_id: UUID
    version_id: UUID | None = None
    required_capabilities: list[str] = []
    runtime_profile_id: UUID | None = None
    project_id: UUID | None = None
```

输出：

```python
class ResolvedAgent(BaseModel):
    agent_id: UUID
    agent_version_id: UUID
    definition: dict
    runtime_profile_id: UUID
    model_profile_id: UUID
    capability_ids: list[str]
    tool_bindings: list[dict]
    skill_bindings: list[dict]
    policy_profile_id: UUID | None
    resolution_digest: str
```

解析规则：

1. 如果请求指定 `version_id`，必须验证该版本属于目标 Agent。
2. 未指定版本时，使用 Agent 当前 Published Version。
3. Agent 必须处于允许接收新任务的状态。
4. Version 必须处于 Published 状态，且未被禁止使用。
5. 检查 Required Capabilities。
6. 检查 Runtime Profile 和 Model Profile 可用性。
7. 检查 Tool / Skill 引用及版本是否有效。
8. 返回规范化结果和摘要，供 Execution Spec 固定引用。

Resolver 只负责解析和验证，不负责实际执行。

## 4.5 Agent 注册流程

```text
Create Agent
    │
    ▼
Generate Agent ID / Slug
    │
    ▼
Create Draft Definition
    │
    ▼
Validate Schema
    │
    ▼
Save Agent + Draft
    │
    ▼
Register in Agent Registry
    │
    ▼
Return Agent Detail
```

注册本身不等于发布。Draft Agent 可以被开发者查看和编辑，但不能作为普通任务的默认执行目标。

---

# 5. Agent Version 设计

## 5.1 版本管理目标

Agent Version 用于保证执行行为可追溯、可复现和可审计。

必须遵守：

1. Agent Definition 发布后生成不可变 AgentVersion。
2. 修改 Agent 配置产生新版本，不覆盖旧版本。
3. Execution 创建时固定 `agent_version_id`。
4. 新版本发布不能影响正在执行的旧版本任务。
5. 回滚通过重新激活旧版本完成，不修改旧版本内容。
6. 版本记录保存配置快照、变更说明、创建者和发布时间。

## 5.2 版本对象

```python
class AgentVersion(BaseModel):
    id: UUID
    agent_id: UUID
    version: str
    version_sequence: int
    definition_json: dict
    definition_digest: str
    changelog: str | None
    status: str
    created_by: UUID
    created_at: datetime
    published_at: datetime | None
    deprecated_at: datetime | None
```

建议采用 SemVer 作为面向用户的版本号，并使用递增的 `version_sequence` 保证数据库排序稳定。

示例：

- `1.0.0`：初始发布。
- `1.1.0`：增加 Capability 或 Skill。
- `1.1.1`：修复 Prompt 或配置错误。
- `2.0.0`：不兼容的输入输出 Schema 或角色契约变更。

版本号策略属于平台约定，不应依赖字符串字典序比较。

## 5.3 Version 状态

| 状态 | 说明 | 是否允许新 Execution 使用 |
|---|---|---:|
| DRAFT | 尚未发布的草稿内容（通常保存在 Agent Draft） | 否 |
| PUBLISHED | 已正式发布 | 是，前提是 Agent Active |
| DEPRECATED | 不推荐新任务使用，但历史引用仍有效 | 默认否，可由策略允许 |
| REVOKED | 因安全或严重缺陷禁止继续使用 | 否 |
| ARCHIVED | 已归档，仅供历史追溯 | 否 |

说明：

- Agent Version 一经发布，不允许原地修改其 Definition Snapshot。
- `REVOKED` 与 `DEPRECATED` 不同：前者是强制禁用，后者是停止推荐。
- 对正在运行的 Execution，是否中止应由明确的安全策略决定，不应仅因 Version 状态变更而隐式中断。

## 5.4 发布流程

```text
Draft Definition
      │
      ▼
Schema Validation
      │
      ▼
Reference Validation
      │
      ▼
Capability Validation
      │
      ▼
Permission / Policy Validation
      │
      ▼
Build Immutable Snapshot
      │
      ▼
Calculate Definition Digest
      │
      ▼
Create AgentVersion
      │
      ▼
Publish Version
      │
      ▼
Update Agent.current_version_id
      │
      ▼
Agent becomes / remains ACTIVE
```

发布事务要求：

- AgentVersion 记录创建成功。
- Version 状态变更为 Published。
- Agent 当前版本指针更新。
- Agent 状态满足 Active 条件。
- 写入 AgentPublished 审计事件。
- 以上数据库写操作应在同一事务内完成；外部通知通过 Outbox 发出。

## 5.5 版本回滚

回滚不是修改旧版本，也不是删除当前版本。

```text
Current Version = 1.2.0
        │
        ▼
Rollback to 1.0.0
        │
        ├── Validate 1.0.0 is still usable
        ├── Check Runtime / Skill / Model references
        ├── Check revoked / archived status
        ├── Update Agent.current_version_id
        └── Write rollback audit record
```

回滚规则：

- 目标版本必须存在且属于同一 Agent。
- 目标版本不能是 REVOKED。
- 目标版本引用的 Runtime、Model、Skill 等资源必须仍可解析。
- 回滚记录操作者、原因、原版本和目标版本。
- 已创建的 Execution 不改变版本引用。

## 5.6 Definition Digest

对规范化后的 Definition Snapshot 计算内容摘要：

- 用于确认快照内容是否变化。
- 用于比较两个版本的配置差异。
- 用于审计和执行追溯。
- 不应将 Digest 当作访问令牌或授权凭证。

建议对 JSON 进行稳定排序和规范化后计算 SHA-256。

## 5.7 Agent Version 与资源依赖固定

Agent Version 至少固定以下引用：

| 资源 | 固定策略 | 说明 |
|---|---|---|
| Runtime Profile | 固定 ID + 配置版本/摘要 | 防止 Runtime 配置变化影响历史解释 |
| Model Profile | 固定 ID + 版本/摘要 | 不在 Agent Version 中保存 Secret |
| Prompt | 固定版本或内容摘要 | 确保指令可追溯 |
| Tool | 固定 Tool ID + Schema Version | Tool 实际授权仍由 Policy 判断 |
| Skill | 固定 Skill Version | 避免 Skill 更新改变旧 Agent 行为 |
| Policy Profile | 固定引用/版本 | 实际执行策略还需保存 Policy Snapshot |
| Input/Output Schema | 固定 Schema Version | 保证输入输出契约可追踪 |

若外部资源暂不支持版本化，至少保存资源 ID、配置摘要和解析时间，并明确这不是完全可复现的版本固定。

---

# 6. Capability Registry 与 Agent 能力管理

## 6.1 Capability 模型

Capability 是平台对 Agent 可承担工作的结构化描述。它用于 Agent 检索、匹配和路由，不等同于 Runtime 的底层能力。

示例：

```yaml
capabilities:
  - id: company_research
    name: Company Research
    description: Research a company and its products
    category: research
    input_schema_ref: schema://company-research/v1
    output_schema_ref: schema://research-report/v1
```

## 6.2 Capability 分类

建议初期按业务能力分类：

| 类别 | 示例 |
|---|---|
| research | web_research、company_research、competitor_analysis |
| coding | code_generation、code_review、debugging |
| writing | report_writing、technical_writing、summarization |
| data | data_analysis、spreadsheet_processing |
| operations | workflow_execution、business_system_query |
| media | image_generation、video_editing（按实际接入能力） |

Capability ID 使用稳定、可治理的标识，不使用自然语言描述作为主键。

## 6.3 Agent Capability 声明

Agent Definition 中的 Capability 是 Agent 的能力声明。发布时校验：

- Capability 是否存在。
- Agent 是否满足声明所需的 Tool / Skill / Runtime 前置条件。
- 输入输出 Schema 是否兼容。
- 是否存在被禁用或不允许使用的资源引用。

## 6.4 Capability 匹配

V1.0：支持按 Capability 精确过滤 Agent。

V1.1：Router 可基于以下因素进行候选 Agent 匹配：

1. Required Capabilities。
2. Runtime Required Capabilities。
3. Agent Active 状态。
4. Project / Workspace 可访问性。
5. Model / Tool / Skill 可用性。
6. 资源限制和并发限制。
7. Policy 约束。

Router 的评分、优先级和动态选择策略属于 Orchestrator，不应塞进 Registry。

---

# 7. Runtime / Model / Tool / Skill Binding

## 7.1 Binding 设计原则

Agent Binding 表示 Agent Version 声明使用或申请使用哪些平台资源。

Binding 不代表最终执行授权。Harness Policy 在每次 Execution 中重新计算实际允许的权限。

## 7.2 Runtime Binding

```python
class RuntimeBinding(BaseModel):
    runtime_profile_id: UUID
    required_capabilities: list[str] = []
    preferred_integration_mode: str | None = None
    fallback_profile_ids: list[UUID] = []
```

要求：

- Runtime Profile 由 Runtime Control Plane 管理。
- Agent Version 只保存 Profile 引用和能力要求。
- Runtime Adapter 的选择由 Runtime Control Plane 完成。
- Runtime 能力不足时必须明确拒绝或降级，不允许静默假装支持。
- V1.0 首批支持 Codex App Server 和 Pi RPC；Pi SDK 作为可选扩展接入方式。

## 7.3 Model Binding

```python
class ModelBinding(BaseModel):
    model_profile_id: UUID
    allowed_parameters: dict = {}
    default_parameters: dict = {}
```

要求：

- Agent Definition 不保存 API Key。
- Model Profile 由模型配置管理模块维护。
- Secret 通过 Secrets Service 注入。
- Runtime 对模型配置的支持存在差异，Adapter 负责映射并报告不支持项。
- V1.0 可使用 Model Profile 引用，不建设完整 Model Gateway。

## 7.4 Tool Binding

```python
class ToolBinding(BaseModel):
    tool_id: UUID
    required: bool = False
    requested_access: str = "invoke"
    configuration_ref: str | None = None
```

规则：

- Tool Binding 只表达 Agent 希望使用的工具集合。
- 最终调用必须经过 Tool Gateway / Policy。
- 高风险工具需要 Approval 或拒绝策略。
- 工具输入输出必须经过 Schema 校验。
- 凭据不能写入 Agent Definition 或 Prompt。

## 7.5 Skill Binding

```python
class SkillBinding(BaseModel):
    skill_id: UUID
    skill_version_id: UUID
    required: bool = False
    mount_mode: str = "runtime_managed"
```

规则：

- Skill 是可复用工作方法、操作说明或指令包，不是安全边界。
- Agent Version 应固定 Skill Version。
- Skill 加载由 Skill Provider 或 Runtime Adapter 适配。
- 不假设所有 Runtime 都通过同一目录结构发现 Skill。
- Skill 内容应进行权限、依赖和完整性检查。

## 7.6 Binding 解析顺序

```text
AgentVersion
    │
    ▼
Resolve Runtime Profile
    │
    ▼
Probe Runtime Capabilities
    │
    ▼
Resolve Model Profile
    │
    ▼
Resolve Tool Bindings
    │
    ▼
Resolve Skill Versions
    │
    ▼
Resolve Policy / Approval Profiles
    │
    ▼
Build Effective Agent Configuration
    │
    ▼
Harness Execution Spec
```

---

# 8. Agent Lifecycle 设计

## 8.1 生命周期与其他状态机的边界

平台至少存在以下独立状态机：

| 状态机 | 管理对象 | 表达内容 | 管理模块 |
|---|---|---|---|
| Agent Lifecycle | Agent | Agent 是否可被新任务使用 | Agent Lifecycle Manager |
| AgentVersion Lifecycle | AgentVersion | 配置版本是否可发布、使用或撤销 | Version Manager |
| AgentSession Lifecycle | AgentSession | 平台会话是否活跃、空闲、关闭或归档 | Session Manager |
| RuntimeInstance Lifecycle | RuntimeInstance | 进程/连接是否启动、就绪、断开或停止 | Runtime Control Plane |
| Execution Lifecycle | Execution | 一次执行是否排队、运行、等待审批、完成或失败 | Harness |
| Task Lifecycle | Task | 业务工作单元是否待执行、阻塞、完成等 | Task / Orchestrator |

禁止用一个 `status` 字段同时表示 Agent、Session、Runtime 和 Execution 的状态。

## 8.2 Agent 状态定义

建议 Agent 状态：

| 状态 | 说明 | 可编辑 Draft | 可创建新 Session/Task | 历史记录 |
|---|---|---:|---:|---|
| DRAFT | 已创建但未发布 | 是 | 否 | 保留 |
| ACTIVE | 已发布且允许使用 | 是（仅 Draft） | 是 | 保留 |
| DISABLED | 暂停接收新任务 | 是 | 否 | 保留 |
| DEPRECATED | 不推荐继续使用 | 是（按策略） | 默认否 | 保留 |
| ARCHIVED | 已归档 | 否 | 否 | 保留 |
| DELETING | 执行清理流程 | 否 | 否 | 保留必要审计和引用 |

`DELETING` 只用于软删除/清理流程；是否物理删除取决于数据保留策略。

## 8.3 Agent 状态机

```text
              Create
                │
                ▼
              DRAFT
                │
          Publish Valid
                │
                ▼
              ACTIVE
             /      \
     Disable        Deprecate
        │                │
        ▼                ▼
    DISABLED         DEPRECATED
        │                │
     Enable          Reactivate
        │                │
        └──────┬─────────┘
               ▼
             ACTIVE

DRAFT / DISABLED / DEPRECATED
               │
             Archive
               ▼
            ARCHIVED

ARCHIVED
   │
   └── Restore（受权限与策略限制）──> DISABLED
```

说明：

- `DRAFT -> ACTIVE` 必须经过发布校验并创建 AgentVersion。
- `ACTIVE -> DISABLED` 仅禁止新任务，不自动停止正在运行的 Execution。
- `ACTIVE -> DEPRECATED` 表示停止推荐使用；默认不允许普通新任务选择。
- `ARCHIVED` 不删除历史 Session、Execution、Event 和 Artifact。
- 恢复归档 Agent 默认回到 `DISABLED`，需显式重新启用。
- Agent 状态迁移必须经过 Lifecycle Manager，不允许业务代码直接更新状态字段。

## 8.4 生命周期操作

| 操作 | 前置条件 | 结果 | 副作用/约束 |
|---|---|---|---|
| Create | 有 Agent 创建权限 | DRAFT | 生成 Agent ID |
| Update Draft | Agent 为 DRAFT 或存在 Draft 修订 | 更新草稿 | 递增 Draft Revision |
| Validate | 有读取和测试权限 | ValidationReport | 不改变 Agent 状态 |
| Publish | Draft 校验通过 | ACTIVE + 新 AgentVersion | 固定版本快照 |
| Disable | Agent 为 ACTIVE | DISABLED | 禁止新任务 |
| Enable | Agent 为 DISABLED 且有可用 Published Version | ACTIVE | 恢复新任务使用 |
| Deprecate | Agent 为 ACTIVE | DEPRECATED | 停止推荐 |
| Archive | 非运行时依赖中的可归档状态 | ARCHIVED | 保留历史引用 |
| Restore | Agent 为 ARCHIVED 且资源仍有效 | DISABLED | 需重新启用 |
| Rollback Version | 目标版本可用 | 更新 Current Version 指针 | 不修改旧版本内容 |

## 8.5 停用 Agent 的执行语义

停用 Agent 时：

1. 阻止新 Task 将该 Agent 作为新分配目标。
2. 阻止新 Session 默认使用该 Agent。
3. 已创建的 Session 保留。
4. 已经运行的 Execution 默认继续执行。
5. 已有 Artifact、Event 和 Audit 不删除。
6. 若需要强制停止正在运行的任务，必须使用独立的 Execution 中断/取消操作，并记录原因。

## 8.6 生命周期事件

建议产生以下 Domain Event：

- `agent.created`
- `agent.draft.updated`
- `agent.validated`
- `agent.published`
- `agent.disabled`
- `agent.enabled`
- `agent.deprecated`
- `agent.archived`
- `agent.restored`
- `agent.version.rolled_back`
- `agent.version.revoked`

事件至少包含：

```json
{
  "event_id": "evt_xxx",
  "event_type": "agent.published",
  "agent_id": "agt_xxx",
  "agent_version_id": "agv_xxx",
  "actor_type": "user",
  "actor_id": "usr_xxx",
  "occurred_at": "2026-12-04T00:00:00Z",
  "correlation_id": "corr_xxx",
  "payload": {
    "previous_version_id": null,
    "new_version": "1.0.0"
  }
}
```

---

# 9. Agent Session 设计

## 9.1 Session 的定义

AgentSession 是平台级的连续交互会话，用于关联：

- Agent 和 Agent Version。
- 会话所有者和项目/Workspace。
- Runtime Profile。
- Runtime Native Session Binding。
- 多次 Execution 历史。
- Context Snapshot。
- Event 和 Artifact 引用。

AgentSession 不是 Runtime 进程，也不是一次 Execution。

## 9.2 Session 与 Execution 的关系

- 一个 AgentSession 可以包含多次 Execution。
- 每次 Execution 都有独立的 Execution ID 和状态机。
- 每次 Execution 固定自己的 AgentVersion 和 ExecutionSpec。
- Session 可以持续存在，而单次 Execution 已经完成。
- 同一 Session 是否允许切换 AgentVersion，应由显式的 Session 策略控制。

**V1.0 建议默认固定 Session 的 AgentVersion。** 如果用户需要使用新版本，创建新 Session；不建议在同一 Session 中无提示地切换角色和系统指令。此为补充设计，需评审确认。

## 9.3 Session 核心字段

| 字段 | 类型 | 说明 |
|---|---|---|
| id | UUID | 平台 Session ID |
| agent_id | UUID | Agent 主记录 |
| agent_version_id | UUID | Session 默认绑定的 Agent Version |
| owner_id | UUID | 创建者/所有者 |
| project_id | UUID nullable | 所属项目 |
| workspace_id | UUID nullable | 所属 Workspace |
| runtime_profile_id | UUID | Runtime Profile 引用 |
| status | varchar | 平台 Session 状态 |
| title | varchar nullable | 会话标题 |
| context_snapshot_id | UUID nullable | 最近使用的上下文快照 |
| last_execution_id | UUID nullable | 最近一次 Execution |
| last_active_at | timestamptz | 最近活动时间 |
| created_at | timestamptz | 创建时间 |
| updated_at | timestamptz | 更新时间 |
| archived_at | timestamptz nullable | 归档时间 |
| metadata | JSONB | 扩展元数据 |

不要在 AgentSession 表中仅用一个 `runtime_session_id` 字段表达所有原生会话映射；应使用独立 RuntimeSessionBinding 表。

## 9.4 Session 状态

| 状态 | 说明 |
|---|---|
| CREATED | 平台 Session 已创建，尚未开始执行 |
| ACTIVE | 存在正在进行的交互或 Execution |
| IDLE | 当前没有运行中的 Execution，但可继续使用 |
| INTERRUPTED | 会话中的执行被中断，Session 仍可保留 |
| COMPLETED | 会话被显式标记为完成 |
| FAILED | Session 级初始化或不可恢复错误 |
| CLOSED | 已关闭，不再接受消息 |
| ARCHIVED | 已归档，仅供历史查询 |

注意：`INTERRUPTED` 首先是 Execution 级结果；Session 是否进入 INTERRUPTED，应由平台会话策略决定。不能把一次 Execution 的中断自动等同于整个 Session 结束。

## 9.5 Session 状态机

```text
CREATED
   │ first execution
   ▼
ACTIVE
   │ no running execution
   ▼
IDLE
   │ new message
   └──────────────> ACTIVE

ACTIVE / IDLE
   │ close
   ▼
CLOSED
   │ archive
   ▼
ARCHIVED

CREATED / ACTIVE
   │ unrecoverable session-level failure
   ▼
FAILED
```

状态迁移要求：

- Session 状态由 Session Manager 管理。
- Execution 状态由 Harness Execution State Machine 管理。
- Runtime 状态由 Runtime Control Plane 管理。
- 事件处理器根据事实更新对应状态投影。
- Session 的终止、关闭和归档不应自动删除 Runtime 原生会话数据。

## 9.6 创建 Session 流程

```text
User selects Agent
      │
      ▼
Agent Registry Resolve
      │
      ▼
Check Agent ACTIVE
      │
      ▼
Resolve Current AgentVersion
      │
      ▼
Validate Runtime / Model / Capability
      │
      ▼
Check Owner / Project / Workspace Access
      │
      ▼
Create Platform AgentSession
      │
      ▼
Create Session Context
      │
      ▼
Return session_id
```

平台 Session 可以先于 Runtime Native Session 创建。Native Session 通常在首次 Execution 准备阶段创建或绑定。

## 9.7 Session Binding

平台 Session 与 Runtime 原生 Session 分离。

```text
Platform AgentSession
  ├── agent_id
  ├── agent_version_id
  ├── owner_id
  ├── workspace_id
  ├── execution_history
  └── RuntimeSessionBinding
        ├── runtime_type
        ├── runtime_instance_id
        ├── native_session_id
        ├── native_session_kind
        ├── runtime_version
        └── adapter_version
```

Binding 记录字段：

| 字段 | 类型 | 说明 |
|---|---|---|
| id | UUID | Binding ID |
| agent_session_id | UUID | 平台 Session |
| runtime_instance_id | UUID | Runtime 实例 |
| runtime_type | varchar | codex / pi |
| native_session_id | varchar | Codex Thread ID / Pi Session ID |
| native_session_kind | varchar | thread / session / conversation |
| native_storage_ref | text nullable | 受控原生会话存储引用 |
| runtime_version | varchar | Runtime 版本 |
| adapter_version | varchar | Adapter 版本 |
| status | varchar | active / stale / archived |
| created_at | timestamptz | 创建时间 |
| updated_at | timestamptz | 更新时间 |

唯一性约束需结合 Runtime ID 的作用域确定，建议以 `(runtime_type, native_session_id, runtime_instance_scope)` 建立唯一索引。

## 9.8 Session 恢复

Session 恢复与 Runtime 原生会话恢复不是同一件事。

恢复流程：

1. 读取平台 AgentSession。
2. 检查 Session 状态和资源权限。
3. 查找有效 RuntimeSessionBinding。
4. 检查 Runtime Adapter 的 `resume_session` Capability。
5. 查询 Runtime 原生会话状态。
6. 对账最后确认的 Execution 和事件位置。
7. 如果可安全恢复，调用 Adapter 恢复原生会话。
8. 如果不可恢复，明确提示并按策略创建新的 Native Session 或要求人工处理。
9. 不得把“重新启动一个新 Runtime Session”伪装成“恢复了原会话”。

## 9.9 Session 关闭与归档

- `close`：停止接受新的消息，保留数据和绑定信息。
- `archive`：从默认活跃列表移出，保留历史查询能力。
- `terminate runtime`：属于 Runtime Control 操作，不等同于关闭 Session。
- `interrupt execution`：属于 Execution 操作，不等同于关闭 Session。
- Session 归档不得删除关联的 Artifact、Event 和审计记录。

---

# 10. Agent 与 Execution 的协作流程

## 10.1 单 Agent 任务执行流程

```text
User Request
    │
    ▼
Create / Select Task
    │
    ▼
Resolve Agent + AgentVersion
    │
    ▼
Resolve Runtime / Model / Tools / Skills
    │
    ▼
Check Agent Lifecycle and Capability
    │
    ▼
Create / Reuse AgentSession
    │
    ▼
Create Execution
    │
    ▼
Build Immutable ExecutionSpec
    │
    ▼
Harness Policy / Context / Workspace
    │
    ▼
Runtime Control Plane selects Adapter
    │
    ▼
Create or Resume Native Runtime Session
    │
    ▼
Send Runtime Message
    │
    ▼
Persist Events / Update Projections
    │
    ▼
Capture Artifacts / Validate
    │
    ▼
Complete Execution / Update Session
```

## 10.2 Execution 使用的 Agent 配置快照

ExecutionSpec 至少记录：

```json
{
  "execution_id": "exec_xxx",
  "task_id": "task_xxx",
  "agent_id": "agt_xxx",
  "agent_version_id": "agv_xxx",
  "agent_definition_digest": "sha256:...",
  "agent_session_id": "asess_xxx",
  "runtime_profile_id": "rtp_xxx",
  "runtime_type": "codex",
  "runtime_version": "x.y.z",
  "adapter_version": "1.0.0",
  "model_profile_id": "mdl_xxx",
  "tool_bindings": [],
  "skill_versions": [],
  "workspace_id": "ws_xxx",
  "context_snapshot_id": "ctx_xxx",
  "policy_version": "policy_xxx",
  "limits": {
    "timeout_seconds": 1800,
    "max_tool_calls": 100
  }
}
```

ExecutionSpec 是本次执行的配置快照，不是 Agent Definition 的替代品。

## 10.3 Agent 变更对运行中任务的影响

| 变更 | 新任务 | 已运行 Execution | 已存在 Session |
|---|---|---|---|
| 修改 Draft | 不影响当前发布版本 | 不影响 | 不影响 |
| 发布新 Version | 默认使用新版本 | 继续使用旧版本 | 默认维持原版本 |
| Disable Agent | 不允许新任务 | 默认继续 | 保留但不可创建新任务 |
| Deprecate Agent | 默认不允许新任务 | 默认继续 | 保留 |
| Archive Agent | 不允许新任务 | 默认不自动中断 | 只读/历史查询 |
| Revoke Version | 禁止新任务使用 | 按安全策略决定是否中断 | 不自动删除 |

---

# 11. 数据库模型设计

## 11.1 数据库设计原则

1. PostgreSQL 作为核心业务数据库。
2. Agent、AgentVersion、AgentSession 使用平台生成的主键。
3. AgentVersion 的 Definition Snapshot 不可变。
4. ExecutionSpec 保存实际执行配置快照。
5. Runtime 原生 ID 仅作为映射字段，不作为平台主键。
6. Secret 只保存 Secret Reference，不保存明文。
7. 删除 Agent 采用停用/归档，不能破坏历史执行记录。
8. 重要状态变更写入 Audit / Domain Event。
9. JSONB 保存 Definition、Metadata 和扩展字段；常用查询字段应提升为普通列。
10. 对异步发布和事件通知采用事务 Outbox，避免数据库提交成功但事件丢失。

## 11.2 核心表

### agents

| 字段 | 类型 | 约束/说明 |
|---|---|---|
| id | uuid | PK |
| slug | varchar(120) | UNIQUE |
| name | varchar(200) | NOT NULL |
| description | text | |
| category | varchar(80) | |
| status | varchar(30) | DRAFT / ACTIVE / DISABLED / DEPRECATED / ARCHIVED |
| owner_id | uuid | 创建者 |
| current_version_id | uuid nullable | 当前版本指针 |
| draft_definition | jsonb nullable | 当前草稿 |
| draft_revision | integer | 默认 1 |
| visibility | varchar(30) | private / project / shared |
| metadata | jsonb | 默认 `{}` |
| created_at | timestamptz | |
| updated_at | timestamptz | |
| archived_at | timestamptz nullable | |

### agent_versions

| 字段 | 类型 | 约束/说明 |
|---|---|---|
| id | uuid | PK |
| agent_id | uuid | FK agents.id |
| version | varchar(40) | |
| version_sequence | integer | Agent 内递增 |
| status | varchar(30) | PUBLISHED / DEPRECATED / REVOKED / ARCHIVED |
| definition_json | jsonb | 不可变快照 |
| definition_digest | varchar(128) | SHA-256 |
| changelog | text nullable | |
| created_by | uuid | |
| created_at | timestamptz | |
| published_at | timestamptz nullable | |
| deprecated_at | timestamptz nullable | |
| revoked_at | timestamptz nullable | |
| UNIQUE(agent_id, version) | | 版本唯一 |

### agent_capabilities

| 字段 | 类型 | 说明 |
|---|---|---|
| id | uuid | PK |
| agent_version_id | uuid | FK agent_versions.id |
| capability_id | varchar(120) | Capability 标识 |
| capability_version | varchar(40) nullable | 可选契约版本 |
| created_at | timestamptz | |

### agent_sessions

| 字段 | 类型 | 说明 |
|---|---|---|
| id | uuid | PK |
| agent_id | uuid | FK agents.id |
| agent_version_id | uuid | FK agent_versions.id |
| owner_id | uuid | Session 所有者 |
| project_id | uuid nullable | 项目 |
| workspace_id | uuid nullable | Workspace |
| runtime_profile_id | uuid | Runtime Profile |
| status | varchar(30) | Session 状态 |
| title | varchar(300) nullable | 标题 |
| context_snapshot_id | uuid nullable | 最近上下文快照 |
| last_execution_id | uuid nullable | 最近执行 |
| last_active_at | timestamptz nullable | 最近活动时间 |
| metadata | jsonb | 默认 `{}` |
| created_at | timestamptz | |
| updated_at | timestamptz | |
| archived_at | timestamptz nullable | |

### runtime_session_bindings

| 字段 | 类型 | 说明 |
|---|---|---|
| id | uuid | PK |
| agent_session_id | uuid | FK agent_sessions.id |
| runtime_instance_id | uuid | Runtime Instance |
| runtime_type | varchar(50) | codex / pi |
| native_session_id | varchar(255) | 原生 Session ID |
| native_session_kind | varchar(50) | thread / session / conversation |
| native_storage_ref | text nullable | 受控存储引用 |
| runtime_version | varchar(100) nullable | |
| adapter_version | varchar(50) | |
| status | varchar(30) | active / stale / archived |
| metadata | jsonb | 默认 `{}` |
| created_at | timestamptz | |
| updated_at | timestamptz | |

## 11.3 建议索引与约束

```sql
CREATE UNIQUE INDEX uq_agents_slug
    ON agents (slug);

CREATE INDEX idx_agents_status_updated
    ON agents (status, updated_at DESC);

CREATE INDEX idx_agents_owner_status
    ON agents (owner_id, status);

CREATE UNIQUE INDEX uq_agent_versions_number
    ON agent_versions (agent_id, version);

CREATE UNIQUE INDEX uq_agent_versions_sequence
    ON agent_versions (agent_id, version_sequence);

CREATE INDEX idx_agent_versions_agent_created
    ON agent_versions (agent_id, created_at DESC);

CREATE INDEX idx_agent_capabilities_lookup
    ON agent_capabilities (capability_id, agent_version_id);

CREATE INDEX idx_agent_sessions_owner_status
    ON agent_sessions (owner_id, status, last_active_at DESC);

CREATE INDEX idx_agent_sessions_agent
    ON agent_sessions (agent_id, created_at DESC);

CREATE INDEX idx_runtime_session_bindings_session
    ON runtime_session_bindings (agent_session_id);

CREATE INDEX idx_runtime_session_bindings_native
    ON runtime_session_bindings (runtime_type, native_session_id);
```

补充约束：

- `agents.current_version_id` 应通过事务维护，必要时使用延迟外键或服务层一致性校验。
- `agent_versions.definition_json` 发布后禁止 UPDATE。
- 删除 Agent 时使用软删除或归档流程。
- 对 `runtime_session_bindings` 的 Native ID 唯一性按 Runtime 的实际作用域确定。

## 11.4 关系总览

```text
agents 1 ───── N agent_versions
agents 1 ───── N agent_sessions
agent_versions 1 ───── N agent_sessions
agent_versions 1 ───── N agent_capabilities

agent_sessions 1 ───── N runtime_session_bindings
agent_sessions 1 ───── N executions
tasks 1 ───── N executions
executions N ───── 1 agent_versions
executions 1 ───── N events
executions 1 ───── N artifacts
```

---

# 12. API 设计

## 12.1 API 设计原则

- REST API 使用 `/api/v1` 前缀。
- 所有写操作进行身份和资源权限校验。
- 长时间运行的操作返回资源 ID，不等待 Runtime 执行完成。
- 发布、回滚、停用等生命周期操作使用显式 Action Endpoint。
- 对创建、发布、回滚等重要写操作支持幂等键。
- API 返回平台规范化数据，不暴露 Runtime 私有协议。
- 列表 API 支持分页、过滤和稳定排序。
- 错误返回稳定错误码、可读消息和 correlation_id。

## 12.2 Agent API

| 方法 | 路径 | 功能 |
|---|---|---|
| POST | `/api/v1/agents` | 创建 Agent |
| GET | `/api/v1/agents` | Agent 列表 |
| GET | `/api/v1/agents/{agent_id}` | Agent 详情 |
| PATCH | `/api/v1/agents/{agent_id}` | 更新 Draft |
| POST | `/api/v1/agents/{agent_id}/validate` | 校验 Definition |
| POST | `/api/v1/agents/{agent_id}/publish` | 发布新版本 |
| POST | `/api/v1/agents/{agent_id}/enable` | 启用 Agent |
| POST | `/api/v1/agents/{agent_id}/disable` | 停用 Agent |
| POST | `/api/v1/agents/{agent_id}/deprecate` | 标记弃用 |
| POST | `/api/v1/agents/{agent_id}/archive` | 归档 Agent |
| POST | `/api/v1/agents/{agent_id}/restore` | 恢复归档 Agent |
| GET | `/api/v1/agents/{agent_id}/versions` | 版本列表 |
| GET | `/api/v1/agents/{agent_id}/versions/{version_id}` | 版本详情 |
| POST | `/api/v1/agents/{agent_id}/versions/{version_id}/rollback` | 回滚到指定版本 |
| GET | `/api/v1/agents/{agent_id}/capabilities` | Agent 能力列表 |

## 12.3 Agent Resolve API

| 方法 | 路径 | 功能 |
|---|---|---|
| POST | `/api/v1/agents/resolve` | 根据 Agent ID、Version 和 Capability 解析 Agent |
| POST | `/api/v1/agents/capability-search` | 按 Capability 查找候选 Agent |

`capability-search` 在 V1.0 可实现基础过滤，复杂评分与自动路由属于 V1.1 Orchestrator。

## 12.4 Session API

| 方法 | 路径 | 功能 |
|---|---|---|
| POST | `/api/v1/sessions` | 创建平台 AgentSession |
| GET | `/api/v1/sessions` | Session 列表 |
| GET | `/api/v1/sessions/{session_id}` | Session 详情 |
| PATCH | `/api/v1/sessions/{session_id}` | 更新标题等可编辑元数据 |
| POST | `/api/v1/sessions/{session_id}/messages` | 发送消息并创建 Execution |
| POST | `/api/v1/sessions/{session_id}/close` | 关闭 Session |
| POST | `/api/v1/sessions/{session_id}/archive` | 归档 Session |
| POST | `/api/v1/sessions/{session_id}/resume` | 请求恢复会话 |
| GET | `/api/v1/sessions/{session_id}/executions` | 查询执行历史 |
| GET | `/api/v1/sessions/{session_id}/events` | 查询事件 |
| GET | `/api/v1/sessions/{session_id}/events/stream` | SSE 事件流 |

## 12.5 API 请求示例

### 创建 Agent

```json
{
  "slug": "company-researcher",
  "name": "Company Researcher",
  "description": "Research companies and products",
  "definition": {
    "api_version": "platform/v1",
    "kind": "AgentDefinition",
    "metadata": {},
    "spec": {}
  }
}
```

### 发布 Agent

```json
{
  "expected_draft_revision": 4,
  "version": "1.0.0",
  "changelog": "Initial release"
}
```

### 创建 Session

```json
{
  "agent_id": "agt_xxx",
  "agent_version_id": null,
  "workspace_id": "ws_xxx",
  "project_id": "prj_xxx",
  "title": "Company product research"
}
```

`agent_version_id` 为空时，服务端解析当前 Published Version；解析结果必须写入 Session 记录。

---

# 13. 核心服务接口

## 13.1 AgentRegistry

```python
from typing import Protocol
from uuid import UUID

class AgentRegistry(Protocol):
    async def create_agent(self, command: "CreateAgentCommand") -> "Agent":
        ...

    async def get_agent(self, agent_id: UUID) -> "Agent":
        ...

    async def list_agents(self, query: "AgentQuery") -> "Page[Agent]":
        ...

    async def update_draft(
        self,
        agent_id: UUID,
        command: "UpdateAgentDraftCommand",
    ) -> "Agent":
        ...

    async def resolve_agent(
        self,
        query: "ResolveAgentQuery",
    ) -> "ResolvedAgent":
        ...
```

## 13.2 AgentVersionService

```python
class AgentVersionService(Protocol):
    async def validate_draft(
        self, agent_id: UUID
    ) -> "ValidationReport":
        ...

    async def publish(
        self,
        agent_id: UUID,
        command: "PublishAgentCommand",
    ) -> "AgentVersion":
        ...

    async def list_versions(
        self, agent_id: UUID
    ) -> list["AgentVersion"]:
        ...

    async def rollback(
        self,
        agent_id: UUID,
        version_id: UUID,
        reason: str,
    ) -> "Agent":
        ...
```

## 13.3 AgentLifecycleManager

```python
class AgentLifecycleManager(Protocol):
    async def enable(self, agent_id: UUID, actor_id: UUID) -> "Agent":
        ...

    async def disable(
        self, agent_id: UUID, actor_id: UUID, reason: str
    ) -> "Agent":
        ...

    async def deprecate(
        self, agent_id: UUID, actor_id: UUID, reason: str
    ) -> "Agent":
        ...

    async def archive(
        self, agent_id: UUID, actor_id: UUID
    ) -> "Agent":
        ...

    async def restore(
        self, agent_id: UUID, actor_id: UUID
    ) -> "Agent":
        ...
```

## 13.4 AgentSessionManager

```python
class AgentSessionManager(Protocol):
    async def create_session(
        self, command: "CreateAgentSessionCommand"
    ) -> "AgentSession":
        ...

    async def get_session(
        self, session_id: UUID
    ) -> "AgentSession":
        ...

    async def list_sessions(
        self, query: "AgentSessionQuery"
    ) -> "Page[AgentSession]":
        ...

    async def close_session(
        self, session_id: UUID, actor_id: UUID
    ) -> "AgentSession":
        ...

    async def archive_session(
        self, session_id: UUID, actor_id: UUID
    ) -> "AgentSession":
        ...
```

## 13.5 RuntimeSessionBindingService

```python
class RuntimeSessionBindingService(Protocol):
    async def create_binding(
        self, command: "CreateRuntimeSessionBindingCommand"
    ) -> "RuntimeSessionBinding":
        ...

    async def get_active_binding(
        self, session_id: UUID
    ) -> "RuntimeSessionBinding | None":
        ...

    async def mark_stale(
        self, binding_id: UUID, reason: str
    ) -> None:
        ...

    async def archive_binding(
        self, binding_id: UUID
    ) -> None:
        ...
```

---

# 14. 权限、安全与审计

## 14.1 权限原则

1. 用户身份与 Agent 身份必须区分。
2. Agent 不自动继承创建者的全部权限。
3. Agent Definition 中的 Tool Binding 不等于授权。
4. 所有资源读取和写操作均在服务端鉴权。
5. Secret 通过 Secret Reference 管理。
6. Runtime 原生工具必须受 Workspace / Sandbox 限制。
7. V1.0 采用单部署实例下的基础角色和资源所有者权限；完整 RBAC/ABAC 在 V1.2。

## 14.2 角色权限范围

| 角色 | Agent 查看 | 创建/编辑 Draft | 发布 | 启停/归档 | 查看 Session |
|---|---:|---:|---:|---:|---:|
| Platform Owner | 全部 | 是 | 是 | 是 | 按平台授权 |
| Platform Admin | 全部元数据 | 是 | 按授权 | 是 | 不自动获得业务内容权限 |
| Agent Developer | 授权范围 | 是 | 是或申请发布 | 按授权 | 测试会话 |
| Agent User | 可用 Agent | 否 | 否 | 否 | 自己有权访问的 Session |
| Auditor | 授权范围 | 否 | 否 | 否 | 只读授权范围 |

具体权限由 PRD 权限矩阵与 IAM 模块最终确定。

## 14.3 Agent Identity

Agent 是执行主体，但不是用户。V1.2 可引入独立 Agent Identity 和 Delegation Scope。

建议模型：

```text
User Identity
    │ authorizes
    ▼
Agent Identity
    │ executes under
    ▼
Delegation Scope
    │ constrained by
    ▼
Policy / Tool Gateway / Sandbox
```

不能因为用户有权访问某个业务系统，就默认 Agent 可以使用用户全部权限。每次执行应依据调用者、Agent、Project、Workspace 和具体工具策略计算有效权限。

## 14.4 审计事件

必须记录：

- Agent Created / Draft Updated。
- Agent Validated / Published。
- Version Deprecated / Revoked / Rollback。
- Agent Enabled / Disabled / Archived / Restored。
- Session Created / Closed / Archived。
- Runtime Session Binding Created / Marked Stale。
- Agent Tool / Skill Binding Changes。
- Definition Validation Failure。
- 权限拒绝和敏感配置变更。

审计记录至少包括 Actor、Action、Resource、Before/After 摘要、Result、Reason、Timestamp 和 Correlation ID。不得将密钥写入审计日志。

---

# 15. 错误模型与一致性要求

## 15.1 Agent Platform 错误码

| 错误码 | 含义 | 处理方式 |
|---|---|---|
| AGENT_NOT_FOUND | Agent 不存在 | 返回 404 |
| AGENT_NOT_ACTIVE | Agent 当前不可用 | 阻止新任务 |
| AGENT_VERSION_NOT_FOUND | 版本不存在 | 返回 404 |
| AGENT_VERSION_NOT_PUBLISHED | 版本尚未发布 | 阻止执行 |
| AGENT_VERSION_REVOKED | 版本已撤销 | 阻止执行 |
| AGENT_DEFINITION_INVALID | Definition 校验失败 | 返回字段级错误 |
| AGENT_REFERENCE_INVALID | 资源引用无效 | 阻止发布 |
| AGENT_CAPABILITY_UNSUPPORTED | Required Capability 不满足 | 返回能力差异 |
| AGENT_RUNTIME_UNAVAILABLE | Runtime Profile 不可用 | 提示稍后重试或选择其他 Agent |
| AGENT_SESSION_NOT_FOUND | Session 不存在 | 返回 404 |
| AGENT_SESSION_CLOSED | Session 已关闭 | 禁止发送消息 |
| AGENT_SESSION_BINDING_STALE | Native Binding 已失效 | 进入恢复/重建判断 |
| AGENT_VERSION_CONFLICT | Draft Revision 或版本并发冲突 | 返回 409 |
| AGENT_LIFECYCLE_CONFLICT | 当前状态不允许该操作 | 返回 409 |
| AGENT_PERMISSION_DENIED | 无资源权限 | 返回 403 |

## 15.2 并发更新与乐观锁

Agent Draft 更新建议使用 `draft_revision` 做乐观锁：

- 客户端提交 `expected_draft_revision`。
- 服务端仅在当前 Revision 相同时更新。
- 更新成功后 Revision + 1。
- 不匹配返回 `AGENT_VERSION_CONFLICT`。
- 发布时也必须指定预期 Draft Revision，避免发布过期内容。

## 15.3 发布幂等

发布请求支持 `Idempotency-Key`：

- 相同幂等键、相同请求返回同一发布结果。
- 相同幂等键、不同请求内容返回冲突。
- Version Number 在数据库唯一约束下生成或校验。
- Agent 当前版本指针和 Version 状态更新必须事务一致。

## 15.4 状态一致性

- Agent Lifecycle Manager 是 Agent 状态迁移的唯一入口。
- Version Manager 是 Version 状态迁移的唯一入口。
- Session Manager 是 Session 状态迁移的唯一入口。
- Runtime Adapter 只提交 Runtime 事实，不直接修改 Agent Platform 数据库状态。
- Event Handler / Domain Service 负责校验事件并更新投影。
- 对迟到事件、重复事件和乱序事件使用幂等键及序号处理。

---

# 16. 可观测性与运维

## 16.1 关键日志字段

Agent Platform 相关日志应尽可能包含：

- `agent_id`
- `agent_version_id`
- `agent_session_id`
- `task_id`
- `execution_id`
- `runtime_instance_id`
- `runtime_session_binding_id`
- `actor_id`
- `correlation_id`
- `trace_id`

## 16.2 关键指标

| 指标 | 说明 |
|---|---|
| agent_total | Agent 总数 |
| agent_active_total | Active Agent 数量 |
| agent_publish_total | Agent 发布次数 |
| agent_publish_failure_total | 发布失败次数 |
| agent_validation_failure_total | Definition 校验失败次数 |
| agent_resolve_latency | Agent Resolve 延迟 |
| agent_resolve_failure_total | Agent Resolve 失败次数 |
| agent_session_created_total | Session 创建量 |
| agent_session_active_total | 活跃 Session 数 |
| agent_session_binding_stale_total | 失效 Native Binding 数 |
| agent_version_usage_total | 不同 Agent Version 的执行使用量 |

## 16.3 追踪链路

建议 Trace 关系：

```text
HTTP Request
   │
   ▼
Agent Resolve
   │
   ▼
Session Create / Lookup
   │
   ▼
Task / Execution Create
   │
   ▼
Execution Spec Build
   │
   ▼
Runtime Adapter Start
   │
   ▼
Runtime Events
   │
   ▼
Artifact Capture / Acceptance
```

---

# 17. 分阶段实施范围

## 17.1 V1.0：Agent 管理与单 Agent 执行底座

必须完成：

- Agent Registry。
- Agent Definition Schema。
- Agent Profile 基础字段。
- Agent Draft 编辑和校验。
- AgentVersion 不可变快照。
- Agent 发布、启停和归档。
- Runtime Binding。
- Model Binding。
- Capability 声明与基础检索。
- Tool / Skill Binding。
- Agent Resolver。
- AgentSession。
- RuntimeSessionBinding。
- Agent Session 与 Execution 关联。
- Codex / Pi Runtime 端到端验证。
- Agent 生命周期和 Session 的基础审计。

V1.0 不要求：

- 自动 Agent 路由和动态评分。
- Agent 自动协商能力。
- 多 Agent 组织和团队。
- 自动生成 Agent。
- Agent 自我修改、自我发布。
- 完整灰度发布与流量分配。
- 完整 RBAC/ABAC。

## 17.2 V1.1：多 Agent 协作扩展

扩展：

- Agent Capability 多条件匹配。
- Agent Router 查询接口。
- Agent 协作角色（Planner / Worker / Reviewer / Supervisor）。
- Task 与 Agent Assignment。
- Agent 间任务交接和结果引用。
- 多 Agent 并行 Session / Execution 关联。
- Agent 候选匹配原因和路由结果记录。
- Session 与 Mission / Task 的更完整关联。

注意：Agent Platform 提供 Agent 元数据、能力和可用性；Planner、Router、Dispatcher、Supervisor 的决策和调度仍属于 Orchestrator。

## 17.3 V1.2：企业级 Agent 治理

扩展：

- Organization / Department / Team / Project Scope。
- RBAC / ABAC。
- Agent Identity / Delegation。
- Agent 发布审批。
- Agent Version 灰度、回滚和兼容性治理。
- Agent Evaluation Dataset / Evaluation Run。
- Agent 成本、配额和用量归集。
- 完整审计与保留策略。
- Agent 模板、共享和权限治理。

## 17.4 开发顺序

| Sprint | 工作内容 | 交付物 |
|---|---|---|
| Sprint 0 | Agent 领域模型、Schema、数据库迁移 | Agent 核心模型 |
| Sprint 1 | Registry、Definition、Draft CRUD | 可创建和编辑 Agent |
| Sprint 2 | Definition Validation、Capability、Binding | 可校验 Agent 配置 |
| Sprint 3 | Version、Publish、Rollback 基础 | 不可变 Agent Version |
| Sprint 4 | Lifecycle Manager、Audit | Agent 状态管理 |
| Sprint 5 | Session Manager、Session Binding | 平台会话模型 |
| Sprint 6 | Agent Resolver、Execution Spec 集成 | Agent 可被任务执行 |
| Sprint 7 | Codex / Pi 集成测试和端到端验收 | V1.0 Agent Platform |

---

# 18. 测试策略与验收标准

## 18.1 单元测试

- Agent Definition Schema 校验。
- Agent Draft Revision 乐观锁。
- Agent Registry 查询过滤。
- Agent Version 不可变约束。
- Version Number 生成和唯一性。
- Publish / Rollback 事务。
- Agent Lifecycle 状态迁移。
- Session Lifecycle 状态迁移。
- Agent Resolver 的引用与能力检查。
- RuntimeSessionBinding 唯一性和失效处理。

## 18.2 集成测试

- 创建 Agent -> 编辑 Draft -> Validate -> Publish。
- Agent 发布后创建 Session。
- Session 创建后创建 Execution。
- Execution 固定 Agent Version。
- 发布新版本后旧 Execution 不变。
- Disable Agent 后不能创建新任务，但旧 Execution 可按规则继续。
- Agent 归档后历史 Session / Execution / Artifact 可追溯。
- Codex Native Thread 与 Platform Session 正确映射。
- Pi Native Session 与 Platform Session 正确映射。
- Runtime Binding 失效时不会错误显示 Session 已恢复。

## 18.3 验收清单

### Agent Definition / Registry

- [ ] 可以创建 Agent 并生成稳定 Agent ID。
- [ ] 可以保存和编辑 Draft。
- [ ] Definition Schema 校验能够返回字段级错误。
- [ ] Agent 列表支持状态、分类、Capability 和 Runtime 过滤。
- [ ] Agent Resolver 能解析 Agent 当前发布版本。
- [ ] Agent 不可用时阻止新任务创建。

### Agent Version

- [ ] 发布后生成不可变 AgentVersion。
- [ ] 每个 Execution 固定引用 AgentVersion。
- [ ] 修改 Draft 不影响已发布版本。
- [ ] 发布新版本不影响运行中的 Execution。
- [ ] 可以查看版本历史和变更说明。
- [ ] 可以回滚到可用的历史版本。
- [ ] 被撤销的版本不能被新任务使用。

### Binding / Capability

- [ ] Agent 可绑定 Codex 或 Pi Runtime Profile。
- [ ] Runtime Required Capabilities 发布前校验。
- [ ] Agent Capability 可检索。
- [ ] Tool Binding 不绕过 Policy。
- [ ] Skill Version 在发布时固定。
- [ ] Model Profile 不包含明文密钥。

### Agent Lifecycle

- [ ] Agent 状态只能通过 Lifecycle Manager 迁移。
- [ ] Disable 后阻止新任务。
- [ ] Disable 不自动中断已有 Execution。
- [ ] Archive 不删除历史 Session、Execution、Event 和 Artifact。
- [ ] 生命周期操作有审计记录。

### Agent Session

- [ ] Session 与 Agent、AgentVersion、Owner、Runtime Profile 关联。
- [ ] Platform Session 与 Native Session ID 分离。
- [ ] 一个 Session 可以关联多次 Execution。
- [ ] 每次 Execution 都有独立状态和 ID。
- [ ] Session 关闭后不再接受新消息。
- [ ] Session 归档后仍可查询历史记录。
- [ ] Runtime 原生会话无法恢复时，不得伪装为恢复成功。

## 18.4 V1.0 出口标准

- Agent 管理闭环可用。
- Agent Version 不可变约束有效。
- Codex 和 Pi 均可通过平台 Agent Definition 启动任务。
- AgentSession 和 Runtime Native Session 映射完整。
- Agent、Version、Session、Execution、Event、Artifact 关联可追溯。
- Agent 停用、版本发布和权限变更有审计记录。
- 前端和业务 API 不依赖 Runtime 原生协议。

---

# 19. Monorepo 模块与依赖建议

建议 Agent Platform 作为模块化单体中的独立业务模块，不在 V1.0 过早拆成微服务。

```text
apps/
  api/
    app/
      modules/
        agents/
          domain/
            entities/
            value_objects/
            events/
            state_machines/
          application/
            commands/
            queries/
            services/
          infrastructure/
            repositories/
            persistence/
          interfaces/
            http/
              routes/
              schemas/
        sessions/
          domain/
          application/
          infrastructure/
          interfaces/
        runtimes/
          ...

  runtime-worker/
    app/
      adapters/
        codex/
        pi/
      runtime_control/
      session_bindings/
      event_ingestion/

packages/
  contracts/
    agents/
    sessions/
    runtime/
    events/
  database/
  security/
  observability/
```

## 19.1 依赖约束

```text
interfaces -> application -> domain
infrastructure -> domain/application ports

Agent Platform -> Runtime Control interfaces
Agent Platform -X-> Codex/Pi SDK internals

Agent Platform -X-> Orchestrator implementation details
Agent Platform -X-> Runtime process objects
```

- Domain 不依赖 FastAPI、SQLAlchemy 或 Runtime SDK。
- Application 通过 Repository / Service Port 访问基础设施。
- Infrastructure 实现数据库和外部服务适配。
- Runtime Worker 持有真实 Runtime Process / SDK 对象。
- API 进程不直接持有 Runtime 子进程句柄。
- Agent Platform 只依赖 Runtime Control 的抽象接口。

---

# 20. 技术决策记录（ADR）

## ADR-001：平台维护自己的 Agent Definition

**决策：** Agent Definition 采用平台规范化 Schema，不将 Codex 或 Pi 配置文件作为唯一事实来源。

**原因：**

- 保证多 Runtime 统一管理。
- 避免业务层依赖某个 Runtime 的私有字段。
- 支持 Agent 版本和跨 Runtime 迁移。
- 可以在平台层进行 Schema、权限和引用校验。

## ADR-002：Agent 与 AgentVersion 分离

**决策：** Agent 是稳定身份，AgentVersion 是不可变配置快照。

**原因：**

- 确保执行可追溯。
- 避免 Agent 编辑影响运行中任务。
- 支持版本回滚和质量评估。

## ADR-003：Agent Session 与 Runtime Session 分离

**决策：** 平台使用 AgentSession，Native Session 通过 RuntimeSessionBinding 映射。

**原因：**

- Codex Thread/Turn/Item 与 Pi AgentSession/事件模型不同。
- 原生 ID 可能在不同 Runtime 或实例中重复。
- 平台必须维护自己的会话生命周期和权限边界。

## ADR-004：Agent Lifecycle 与 Execution Lifecycle 分离

**决策：** Agent Disable 不自动中断运行中的 Execution。

**原因：**

- Agent 状态表达可用性和分配策略。
- Execution 状态表达一次具体执行事实。
- 避免管理操作意外破坏正在执行的任务。

## ADR-005：Agent Binding 不等于最终授权

**决策：** Definition 中的 Tool / Skill Binding 仅表达资源声明，最终权限由 Harness Policy 决定。

**原因：**

- Agent 配置不能绕过平台策略。
- 工具权限必须结合用户、项目、Workspace、任务和风险等级动态判断。
- 高风险工具需要独立审批和审计。

## ADR-006：V1.0 先模块化单体

**决策：** Agent Platform 先作为模块化单体中的独立模块，配合独立 Runtime Worker。

**原因：**

- 当前阶段核心是稳定领域模型和执行闭环。
- 过早拆分服务会增加一致性、部署和调试成本。
- 后续可以依据真实负载拆分 Agent Control Plane。

---

# 21. 待评审事项

以下事项在三份基线文档中没有完全定稿，建议在进入数据库/API 详细规范前确认。

| 编号 | 待决策事项 | 建议默认方案 | 影响 |
|---|---|---|---|
| ADR-Q01 | Agent Definition 是否支持多个 Draft 分支 | V1.0 每个 Agent 仅一个当前 Draft | 编辑协作和版本控制 |
| ADR-Q02 | Session 是否允许切换 AgentVersion | 默认固定版本；新版本创建新 Session | 对话连续性和行为一致性 |
| ADR-Q03 | 一个 Agent 是否允许多个 Runtime Binding | V1.0 一个默认 Runtime Profile；预留候选列表 | Runtime 路由和故障切换 |
| ADR-Q04 | Agent 是否允许跨 Project 共享 | V1.0 默认私有或按显式授权共享 | 权限模型 |
| ADR-Q05 | Agent Version 是否冻结所有外部资源版本 | 尽量固定；未版本化资源记录摘要 | 可复现性 |
| ADR-Q06 | DEPRECATED Agent 是否允许显式执行 | 默认禁止普通新任务，管理员可例外 | 兼容和迁移 |
| ADR-Q07 | Session 是否允许绑定多个 Native Session | 数据模型允许多个 Binding，V1.0 默认单活跃 Binding | Runtime 切换和恢复 |
| ADR-Q08 | Agent 物理删除策略 | 默认只归档，物理删除需满足无引用和保留策略 | 数据治理 |
| ADR-Q09 | Agent Definition 扩展字段治理 | 使用命名空间 extensions 并维护 Schema | Runtime 扩展兼容性 |
| ADR-Q10 | Agent 发布是否需要审批 | V1.0 基础角色权限；V1.2 完整发布审批 | 企业治理 |

---

# 22. 与三份上位文档的对应关系

## 22.1 与 Product Requirements V1 的对应

| PRD 章节/需求 | 本文对应章节 | 落实内容 |
|---|---|---|
| 0.1 需求基线 | 1、17 | V1.0 / V1.1 / V1.2 边界 |
| 0.2 术语表 | 2 | Agent、Runtime、Session、Capability 等概念 |
| 3.1 产品范围 | 17 | Agent 管理分阶段范围 |
| 4 用户角色与权限 | 14 | Agent 管理权限与 Agent Identity |
| 6.1 业务对象 | 2、11 | Agent、AgentVersion、Session 数据模型 |
| 6.2 关键对象关系 | 2 | Agent 与 Task、Execution、Session 关系 |
| 8.1 Agent 创建与发布流程 | 3、4、5、8 | Definition、Registry、Version、Lifecycle |
| 9.2 Agent 管理 | 3、4、5、6、7、8 | AG-001 至 AG-012 |
| 9.4 Session 与 Execution | 9、10 | Session、Binding 和 Execution 关联 |
| 10.1 Agent 管理规则 | 5、8、14 | 版本固定、停用、权限和历史保留 |

## 22.2 与三阶段路线图的对应

| 路线图内容 | 本文对应章节 |
|---|---|
| 3.4 Agent Platform 建设目标 | 1 |
| 3.4.2 核心模块 | 1 |
| 3.4.3 Agent Definition | 3 |
| 3.4.4 版本管理 | 5 |
| 3.4.5 Session 管理 | 9 |
| 6 数据模型 | 11 |
| 7 Agent / Session API | 12 |
| 4.1 V1.0 开发顺序 | 17 |
| 4.2 多 Agent 协作 | 17.2 |
| 4.3 企业治理 | 17.3 |

## 22.3 与 Runtime Adapter Architecture V1 的对应

| Runtime Adapter 章节 | 本文对应章节 | 责任边界 |
|---|---|---|
| 2 Adapter 职责边界 | 1、7、19 | Agent Platform 不实现底层协议 |
| 3 总体分层 | 1 | Agent Platform 与 Runtime Control 分层 |
| 4 领域模型与 ID | 2、9、11 | 平台 ID 与 Native ID 分离 |
| 5 Runtime Contract | 7、10、13 | 通过规范化契约交接执行配置 |
| 6 Capability | 6、7 | Agent Capability 与 Runtime Capability 分离 |
| 9 生命周期与状态机 | 8、9 | Agent、Session、Runtime、Execution 状态机独立 |
| 15 Session 映射 | 9 | RuntimeSessionBinding |
| 18 数据库模型 | 11 | 复用 Runtime Binding 数据模型原则 |
| 21 Adapter Registry | 1、7、19 | Runtime Adapter Registry 不等于 Agent Registry |

---

# 23. 最终架构结论

Multi-Agent Platform 的 Agent Platform 应围绕以下核心模型建设：

```text
Agent
  ├── AgentDefinition (Draft)
  ├── AgentVersion (Immutable)
  ├── AgentProfile
  ├── Capability Declarations
  ├── Runtime / Model Bindings
  ├── Tool / Skill Bindings
  ├── Lifecycle State
  │
  └── AgentSession
        ├── RuntimeSessionBinding
        ├── Execution History
        ├── Context Snapshot References
        └── Artifact References
```

关键原则：

1. Agent 是稳定身份，AgentVersion 是不可变配置快照。
2. Registry 负责注册和发现，Resolver 负责将 Agent 解析成可执行配置。
3. Definition 只保存平台规范化配置和资源引用，不保存 Runtime 私有会话数据或明文密钥。
4. Capability 声明、Runtime 能力检查和 Policy 授权必须分离。
5. Agent Lifecycle、AgentVersion Lifecycle、AgentSession Lifecycle、RuntimeInstance Lifecycle 和 Execution Lifecycle 必须独立。
6. AgentSession 是平台会话，RuntimeSessionBinding 是平台会话与原生会话之间的映射。
7. 一个 AgentSession 可以有多次 Execution；每次 Execution 固定 AgentVersion 和 ExecutionSpec。
8. Agent Disable 不自动中断运行中的 Execution；Agent Archive 不删除历史数据。
9. V1.0 先完成 Agent 管理和单 Agent 执行闭环；V1.1 再通过 Orchestrator 实现多 Agent 自动协作；V1.2 再补齐企业级身份、权限、发布和评估治理。
10. Agent Platform 不应成为一个庞大的 Runtime 管理器或 Orchestrator；保持清晰模块边界，才能长期扩展 Codex、Pi、Claude Code、Agno 和自研 Runtime。

**V1.0 的最终验收目标：用户可以创建和发布一个 Agent，选择 Codex 或 Pi Runtime，基于固定 Agent Version 创建平台 Session，提交 Task 并产生 Execution；平台能够追踪 Runtime 原生 Session、事件和 Artifact，且 Agent 配置变更不会影响已经启动的执行。**

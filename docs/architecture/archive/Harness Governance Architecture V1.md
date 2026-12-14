> 文档类型：核心技术架构与治理规范  
> 版本：V1.0  
> 状态：Draft / Architecture Baseline  
> 上位文档：
>
> - 《Multi-Agent Platform：三阶段开发路线图与五大自研核心实现方案 V1》
> - 《Multi-Agent Runtime Adapter Architecture V1》
> 适用范围：Multi-Agent Platform，首批支持 Codex App Server、Pi SDK/RPC，后续扩展 Claude Code、Agno 及自研 Runtime  
> 架构策略：模块化单体 + 独立 Worker + 可插拔 Runtime Adapter  
> 推荐技术栈：Python、FastAPI、Pydantic/Zod 等价 Schema、PostgreSQL、Redis/Queue、Object Storage、Sandbox  
> 核心原则：Policy First、Context Traceability、Human-in-the-Loop、Reconcile First、Least Privilege、Durable State

---

## 文档说明

本文定义 Multi-Agent Platform 的 Harness Governance 专项架构。Harness 是 Agent 执行时的平台控制环境，负责在执行前构建执行规格和上下文，在执行中实施策略、审批、超时、中断和资源限制，在执行后完成恢复对账、审计、记忆治理和评估。

Harness 不重新实现 Codex、Pi 等 Runtime 的 Agent Loop；不承担 Mission/Task 拆解、依赖编排和 Agent 路由；也不替代 Runtime Adapter 的协议转换职责。

本文中涉及的接口和数据结构均为平台内部 Canonical Contract 草案，不代表 Codex 或 Pi 的官方 API。具体 Runtime 行为必须依据对应版本的公开文档、SDK 类型声明和能力探测结果实现。

## 目录

1. 建设目标与架构结论
2. 设计原则与非目标
3. Harness 的职责边界
4. 总体架构与模块划分
5. 核心领域模型与 ID 体系
6. Execution Governance 与 Execution Spec
7. Context Governance
8. Policy Engine
9. Approval Manager
10. Execution Control：Timeout、Interrupt、Cancellation
11. Checkpoint Manager
12. Recovery Manager
13. Audit Manager
14. Memory Governance
15. Security Governance
16. Evaluation Hooks 与 Cost Governance
17. 标准执行流程与关键时序
18. 状态机设计
19. 数据库模型建议
20. 内部 API 与事件契约
21. Monorepo 目录与依赖约束
22. 技术选型与部署建议
23. 分阶段实施路线
24. 测试策略与验收标准
25. 风险与待验证事项
26. ADR 技术决策记录

---

# 1. 建设目标与架构结论

## 1.1 建设目标

Harness Governance 要把不同 Runtime 的执行能力转化为统一、可治理、可恢复、可审计的执行过程。核心目标如下：

1. **统一执行规格**：每次 Execution 开始前，将 Agent 版本、Runtime、Workspace、Context、Policy、Capability 和资源限制固化为不可变快照。
2. **统一上下文治理**：按组织、部门、团队、项目、Agent、Task、Session 等作用域管理上下文，控制来源、权限、版本、优先级、有效期和 Token 预算。
3. **统一策略决策**：工具调用和资源访问必须经过平台策略决策，形成 Allow、Deny、Ask 等确定性结果。
4. **统一审批闭环**：审批是持久化业务状态，绑定具体执行、操作、参数摘要、策略版本和审批人。
5. **统一执行控制**：支持超时、中断、取消、强制终止和资源限制，并尊重不同 Runtime 的能力差异。
6. **可靠恢复**：通过 Checkpoint、状态对账、命令幂等、事件回放和 Artifact 状态检查，避免故障恢复造成重复副作用。
7. **完整审计**：可以回答谁、在何时、以什么身份、依据什么策略、对什么资源做了什么操作，以及结果如何。
8. **记忆治理**：将会话记忆、任务记忆、项目记忆和 Agent 经验纳入受控生命周期，避免记忆污染、越权读取和错误事实长期传播。
9. **可验证交付**：执行结束不等于任务成功；必须结合 Artifact、结构校验、测试、规则和人工验收。
10. **Runtime 无关**：Harness 面向平台统一契约，不在治理业务逻辑中散布 Codex/Pi 特殊分支。

## 1.2 核心架构结论

采用“治理控制面 + Runtime 执行面 + 横向证据系统”的结构：

```text
Application / Orchestrator
  Mission / Task / Agent Assignment
             |
             v
+-----------------------------------------------+
|              Harness Governance              |
|                                               |
| Execution Controller / Execution Spec        |
| Context Governance / Memory Governance       |
| Policy Engine / Approval Manager              |
| Timeout / Interrupt / Cancellation            |
| Checkpoint / Recovery                         |
| Audit / Evaluation / Cost Hooks               |
+----------------------+------------------------+
                       |
              Canonical Runtime Contract
                       |
                       v
+-----------------------------------------------+
|              Runtime Control Plane            |
| Runtime Manager / Capability Resolver         |
+----------------------+------------------------+
                       |
                       v
+-----------------------------------------------+
|              Runtime Adapter                  |
| Codex Adapter / Pi Adapter / Future Adapters  |
+----------------------+------------------------+
                       |
                       v
             Native Agent Runtime
                       |
                       v
        Workspace / Sandbox / Tool Gateway

横向支撑：
- Event Store / Canonical Event Bus
- Artifact & Workspace Service
- Policy / Approval / Audit Persistence
- PostgreSQL / Object Storage / Queue
- Logs / Metrics / Traces / Cost Metering
```

## 1.3 关键架构决策

| 主题 | 决策 |
|---|---|
| Harness 定位 | 平台执行治理边界，不是 Runtime，也不是 Orchestrator |
| 执行配置 | 每次 Execution 生成不可变 Execution Spec |
| Context | Context Snapshot 固化来源、版本、权限和摘要 |
| Policy | 平台 Policy Engine 是策略决策权威来源 |
| Tool 执行 | 高风险工具优先经 Tool Gateway；不能证明可拦截时不得宣称受控 |
| Approval | Approval 由平台持久化管理，Runtime 只负责按 Adapter 契约接收响应 |
| Recovery | Reconcile First，先对账再重试或恢复 |
| Audit | 原始证据与规范化审计记录分层保存 |
| Memory | Memory 是受治理的数据资产，不是任意 Prompt 历史拼接 |
| 部署 | API 与 Runtime Worker 分离，Harness 状态持久化 |
| 一致性 | 至少一次投递 + 幂等处理；不承诺跨外部系统的天然 exactly-once |
| 阶段 | V1.0 基础治理，V1.1 审批和恢复增强，V1.2 企业治理完善 |

---

# 2. 设计原则与非目标

## 2.1 设计原则

| 原则 | 具体要求 |
|---|---|
| Policy First | 任何受治理操作先决策后执行 |
| Least Privilege | Agent、用户、工具和 Runtime 仅获得完成当前任务所需权限 |
| Deny by Default | 无策略、策略错误或无法确认授权时，默认拒绝高风险操作 |
| Context Provenance | 每个上下文片段可追溯来源、版本和权限 |
| Immutable Execution Snapshot | Execution 运行中不因 Agent/Policy 配置更新而悄然改变 |
| Human-in-the-Loop | 对不可逆、高风险或越权边界操作保留人工决策 |
| Capability Based | 根据 Runtime Capability 判断能力，不按 Runtime 名称猜测 |
| Reconcile First | 发生断连或 Worker 崩溃，先查询实际状态再决定动作 |
| Idempotency | 命令、审批回调、工具执行和事件消费具备幂等保护 |
| Evidence Driven | 任务完成依赖事件、Artifact 和验收证据，不依赖 Agent 自述 |
| Explicit Degradation | 能力降级必须显式记录并接受策略校验 |
| Separation of Duties | 请求者与审批者在高风险场景下应分离 |

## 2.2 V1 不负责的内容

- 不实现模型推理循环、Prompt Loop 或 Runtime 内部工具调度。
- 不负责 Mission Planner、Task DAG、Agent Router、Dispatcher。
- 不直接管理 Agent Definition、Agent Version 的发布流程；只消费其不可变版本。
- 不代替 Runtime Adapter 实现 JSON-RPC、SDK、stdio 或原生 Session 协议。
- 不代替 Artifact System 管理文件版本、对象存储和业务验收。
- 不将模型输出的自然语言解释当作权限决策。
- 不承诺所有 Runtime 都具备原生暂停、无损恢复或细粒度中断能力。
- 不将 Memory 自动视为可信事实或高优先级指令。

---

# 3. Harness 的职责边界

## 3.1 与相邻模块的关系

| 模块 | 负责什么 | Harness 如何协作 |
|---|---|---|
| Application/API | 用户入口、身份认证、界面和请求校验 | 提供 Actor、Request Context，呈现审批和执行状态 |
| Multi-Agent Orchestrator | Mission/Task 拆解、依赖、路由、调度和汇总 | 为 Task 创建 Execution 请求，接收执行结果 |
| Agent Platform | Agent Definition、Version、Capability、Session | 提供 Agent 配置与版本引用 |
| Harness Governance | 执行规格、上下文、策略、审批、控制、恢复、审计、记忆治理 | 执行治理主责 |
| Runtime Control Plane | Runtime 实例、健康状态、能力解析和绑定 | Harness 通过统一契约发起控制 |
| Runtime Adapter | 原生协议适配、事件转换、原生审批桥接 | 接收 Harness 已批准的控制命令 |
| Tool Gateway | 工具注册、调用代理、凭据注入、执行结果 | 执行 Harness Policy 决策允许的工具请求 |
| Sandbox | 进程、文件、网络和资源隔离 | Harness 计算约束，Sandbox 强制执行 |
| Event & Artifact System | 事件持久化、产物管理、版本和验收证据 | 提供事件与产物引用 |
| IAM | 用户、角色、组织成员和身份认证 | 提供身份与授权属性，Policy 做资源级决策 |

## 3.2 Harness 与 Adapter 的边界

Harness 决定：

- 允许做什么；
- 哪些操作需要审批；
- 上下文可以读取哪些内容；
- 何时超时、中断或取消；
- 故障后如何恢复；
- 需要保留哪些审计证据。

Runtime Adapter 决定：

- 如何启动或连接 Runtime；
- 如何创建、恢复和绑定原生 Session；
- 如何发送输入；
- 如何采集原生事件；
- 如何把 interrupt、approval、close 等动作转换为 Runtime 协议。

Adapter 不得自行放宽 Harness 已计算的权限。Runtime 不支持某项治理能力时，Adapter 必须返回 `unsupported` 或 `degraded`，由 Harness 决定是否拒绝执行或使用外部补偿机制。

## 3.3 控制面与数据面

**控制面 Control Plane**

- Execution Spec 创建与冻结；
- Context、Policy、Approval 版本选择；
- Runtime 能力检查；
- start / interrupt / approve / cancel / terminate 命令；
- Checkpoint 和 Recovery；
- 审计策略与保留规则。

**数据面 Data Plane**

- 输入消息与上下文载荷；
- Runtime 原生事件和规范化事件；
- Tool Request / Tool Result；
- Artifact 引用、Usage 和执行结果；
- Memory 写入候选与评估证据。

控制面命令必须有平台 `command_id` 和幂等键；数据面事件必须有 `event_id`、来源、顺序信息和关联 ID。

---

# 4. 总体架构与模块划分

## 4.1 模块结构

| 子系统 | 核心组件 | 主要职责 |
|---|---|---|
| Execution Governance | Execution Spec Builder、Execution Controller、State Manager | 创建并驱动一次受治理执行 |
| Context Governance | Context Registry、Resolver、Assembler、Snapshot Store | 上下文选择、权限过滤、优先级和预算 |
| Policy Governance | Policy Registry、PDP、PEP、Policy Simulator | 策略管理、决策与执行点 |
| Approval Governance | Approval Broker、Approval Inbox、Decision Handler | 审批请求、授权、拒绝、过期和继续 |
| Execution Control | Timeout Manager、Interrupt Controller、Cancellation Manager | 时间与执行控制 |
| Checkpoint & Recovery | Checkpoint Manager、Recovery Coordinator、Reconciler | 检查点、对账、恢复和重试 |
| Audit Governance | Audit Recorder、Audit Query、Evidence Linker | 不可抵赖的治理证据 |
| Memory Governance | Memory Candidate、Memory Store、Retriever、Lifecycle Manager | 记忆形成、检索、更新、失效和删除 |
| Security Governance | Sandbox Policy、Secret Broker、Network Policy | 运行环境约束 |
| Evaluation & Cost | Evaluation Hooks、Usage Collector、Budget Guard | 质量评估和成本控制 |

## 4.2 组件交互

```text
Create Execution
      |
      v
Execution Spec Builder
      |
      +---- Agent Version / Runtime Capability
      |
      +---- Context Resolver ---- Memory Retriever
      |            |
      |            v
      |      Context Snapshot
      |
      +---- Policy Resolver
      |
      v
Preflight Governance Check
      |
      +---- Deny ----> Reject
      |
      +---- Ask -----> Approval Workflow
      |
      v
Execution Controller
      |
      +---- Runtime Adapter
      |
      +---- Tool Gateway / Sandbox
      |
      +---- Event Ingestion
      |
      +---- Checkpoint Manager
      |
      +---- Audit Recorder
      |
      v
Finalization
      |
      +---- Artifact Validation
      +---- Post Evaluation
      +---- Memory Candidate Review
      +---- Audit Completion
      |
      v
Execution Result
```

## 4.3 同步与异步边界

- 执行前身份、硬性权限、能力兼容性检查应同步完成。
- Context 检索可并行，但必须在执行启动前生成可追溯 Snapshot。
- 审批、长任务、恢复、评估和记忆整理采用异步任务。
- Runtime 事件先持久化，再向 SSE/WebSocket 发布。
- 审计关键记录应与业务状态变更处于同一事务，或通过 Transactional Outbox 保证最终送达。
- 不允许前端连接状态成为执行状态的权威来源。

---

# 5. 核心领域模型与 ID 体系

## 5.1 核心实体

| 实体 | 说明 | 关键关系 |
|---|---|---|
| ExecutionSpec | 单次执行的不可变配置快照 | 1:1 Execution |
| ContextSnapshot | 本次执行实际使用的上下文快照 | 1:1 或 1:N Execution |
| ContextItem | 可治理的上下文条目 | 属于一个 Scope |
| Policy / PolicyVersion | 策略定义及不可变版本 | 被 Execution 引用 |
| PolicyDecision | 一次策略决策结果 | 关联 Tool Request / Execution |
| ApprovalRequest | 待审批操作 | 关联 Execution / PolicyDecision |
| Checkpoint | 执行恢复点 | 关联 Execution |
| RecoveryAttempt | 一次恢复尝试 | 关联 Execution |
| AuditRecord | 一条治理审计记录 | 关联 Actor / Execution / Resource |
| MemoryItem | 可检索、可更新的记忆资产 | 关联 Scope / Source |
| MemoryRevision | Memory 的内容修订版本 | 关联 MemoryItem |
| EvaluationRun | 一次执行评估 | 关联 Execution / Artifact |
| BudgetReservation | 执行预算预留 | 关联 Execution / Scope |

## 5.2 ID 规范

建议使用 UUIDv7 或 ULID。平台 ID 与 Runtime 原生 ID 必须分离。

| ID | 含义 |
|---|---|
| execution_id | 一次执行尝试 |
| execution_spec_id | 执行规格快照 |
| context_snapshot_id | 上下文快照 |
| context_item_id | 上下文条目 |
| policy_id | 策略逻辑标识 |
| policy_version_id | 不可变策略版本 |
| policy_decision_id | 一次策略决策 |
| approval_id | 审批请求 |
| checkpoint_id | 检查点 |
| recovery_attempt_id | 恢复尝试 |
| audit_id | 审计记录 |
| memory_id | 记忆逻辑标识 |
| memory_revision_id | 记忆版本 |
| evaluation_run_id | 评估运行 |
| command_id | 控制命令 |
| event_id | 事件标识 |

## 5.3 通用关联字段

所有治理实体尽可能包含：

- `organization_id`（若平台启用组织隔离）；
- `project_id`；
- `mission_id`；
- `task_id`；
- `execution_id`；
- `agent_id`；
- `agent_version_id`；
- `session_id`；
- `runtime_instance_id`；
- `trace_id`；
- `correlation_id`；
- `created_at`、`updated_at`。

不要要求每张表都重复存储所有字段；可通过主外键关联，但关键审计表应保存必要的关联快照，避免上游数据删除后无法解释历史决策。

---

# 6. Execution Governance 与 Execution Spec

## 6.1 Execution Governance

Execution Governance 是一次执行的统一入口和协调器。它将 Agent Platform、Orchestrator、Context、Policy、Runtime Capability 和 Workspace 配置组合为可执行规格。

主要职责：

1. 验证调用者身份和 Task 归属；
2. 解析 Agent Definition 与不可变 Agent Version；
3. 解析 Runtime Profile 与 Capability Snapshot；
4. 分配 Workspace / Sandbox；
5. 解析 Context 与 Memory；
6. 解析 Policy Version；
7. 检查预算、超时、并发和工具上限；
8. 生成 Execution Spec；
9. 运行 Preflight 检查；
10. 通过后交给 Runtime Control Plane 启动。

## 6.2 Execution Spec

每次执行必须创建不可变 Execution Spec。执行过程中策略、Agent 或 Context 配置发生变化，不得静默改变当前 Execution 的行为。紧急撤权应通过显式 Policy Revocation / Execution Interrupt 处理。

示例：

```json
{
  "execution_spec_id": "es_01",
  "execution_id": "exec_01",
  "mission_id": "mission_01",
  "task_id": "task_01",
  "agent_id": "research_agent",
  "agent_version_id": "agent_ver_03",
  "runtime_type": "codex",
  "adapter_version": "1.0.0",
  "runtime_capability_snapshot_id": "cap_01",
  "workspace_id": "ws_01",
  "context_snapshot_id": "ctxs_01",
  "policy_version_id": "policy_ver_05",
  "tool_allowlist": ["web_search", "document_writer"],
  "limits": {
    "timeout_seconds": 1800,
    "max_tool_calls": 100,
    "max_cost": 5.0,
    "max_parallel_tools": 4
  },
  "created_at": "2026-12-04T00:00:00Z",
  "spec_hash": "sha256:..."
}
```

不得在 Spec 中写入 API Key、访问令牌、密码或其他明文秘密。只保存 Secret Reference、版本标识和注入策略。

## 6.3 Preflight Check

| 检查项 | 失败处理 |
|---|---|
| Actor 身份有效 | 拒绝 |
| Actor 可访问 Task / Project | 拒绝 |
| Agent Version 可用 | 拒绝 |
| Runtime 健康且版本兼容 | 排队、切换或拒绝 |
| 必需 Capability 满足 | 不满足硬性能力则拒绝 |
| Workspace 可分配 | 重试或拒绝 |
| Context 可访问且未过期 | 重新解析或拒绝 |
| Policy 可用 | 无法决策时默认拒绝高风险动作 |
| 预算足够 | 拒绝、降级或请求授权 |
| 高风险操作需预审批 | 进入 Approval |
| Sandbox 满足隔离要求 | 不满足时拒绝 |

## 6.4 Execution Spec 生命周期

```text
Draft
  |
  v
Resolving
  |
  v
Validated
  |
  v
Frozen
  |
  +----> Running
  |
  +----> Rejected
```

Spec 一旦 Frozen，不允许原地修改。需要改变执行参数时，应创建新的 Execution Attempt 或新的 Spec Revision，并记录原因。

---

# 7. Context Governance

## 7.1 设计目标

Context Governance 不等于把组织文档和历史聊天全部拼入 Prompt。它负责管理上下文的来源、作用域、权限、版本、优先级、有效期、敏感级别和 Token 预算。

上下文必须区分“指令”和“参考材料”。检索到的网页、文件、知识片段和历史摘要默认是参考数据，不得自动升级为可覆盖系统策略的指令。

## 7.2 Context Scope 层级

```text
Platform Security Context
  |
Organization Context
  |
Department Context
  |
Team Context
  |
Project Context
  |
Agent Context
  |
Task Context
  |
Session Context / Session Memory
```

其中 Platform Security Context 是平台级强制约束，不受组织或 Agent Prompt 覆盖。用户输入、检索内容和 Memory 不得改变系统安全边界。

## 7.3 Context 类型

| 类型 | 作用域 | 典型内容 | 默认性质 |
|---|---|---|---|
| Platform Context | 平台 | 安全边界、平台运行规范 | 强制指令 |
| Organization Context | 企业 | 公司制度、通用术语 | 强制/参考，需标记 |
| Department Context | 部门 | 业务流程、部门口径 | 强制/参考，需标记 |
| Team Context | 团队 | 协作约定、工作规范 | 规则/参考 |
| Project Context | 项目 | 项目目标、需求、决策 | 规则/参考 |
| Agent Context | Agent | 角色、职责、专业说明 | Agent 指令 |
| Task Context | Task | 目标、输入、限制、验收标准 | 当前任务指令 |
| Session Context | Session | 当前对话必要状态 | 参考/连续性 |
| Retrieved Knowledge | 检索结果 | 文档、网页、数据库片段 | 不可信参考数据 |
| Memory Context | 各类 Memory Scope | 已沉淀事实、偏好、经验 | 参考数据，需验证 |

## 7.4 Context Item 数据结构

```json
{
  "context_item_id": "ctx_01",
  "source_id": "doc_01",
  "source_type": "project_document",
  "scope_type": "project",
  "scope_id": "project_01",
  "content_ref": "artifact://...",
  "version": 3,
  "owner_id": "user_01",
  "access_policy_ref": "policy_ref_01",
  "priority": 80,
  "content_kind": "reference",
  "sensitivity": "internal",
  "effective_from": "2026-01-01T00:00:00Z",
  "effective_until": null,
  "checksum": "sha256:...",
  "metadata": {}
}
```

建议字段：

- `source_id` / `source_type`；
- `scope_type` / `scope_id`；
- `version`；
- `owner_id`；
- `access_policy_ref`；
- `priority`；
- `content_kind`；
- `effective_from` / `effective_until`；
- `sensitivity`；
- `content_ref`；
- `checksum`；
- `created_at` / `updated_at`。

## 7.5 优先级与冲突处理

建议默认优先级如下。具体组织策略可以细化，但不得降低平台安全策略的优先级。

| 上下文类型 | 默认优先级 | 处理规则 |
|---|---:|---|
| Platform Security Policy | 1000 | 不可覆盖 |
| Organization / Department Mandatory Rule | 900 | 组织强制约束 |
| Project Mandatory Rule | 850 | 项目范围约束 |
| Agent System Instruction | 800 | Agent 角色和职责 |
| Task Instruction | 700 | 当前任务要求 |
| User Supplement | 600 | 用户明确补充 |
| Team / Project Reference | 500 | 参考信息 |
| Retrieved Knowledge | 300 | 事实材料，需来源标注 |
| Session Summary / Memory | 200 | 连续性参考，需时效和可信度控制 |

优先级不是简单的 Prompt 拼接顺序。发生冲突时，Context Resolver 应基于 `content_kind`、scope、策略强制性和来源可信度进行冲突检测；不能确定时应标记冲突并请求用户或管理员确认。

## 7.6 Context Assembly 流程

1. 从 Actor 与 Task 获取组织、项目、团队和资源范围。
2. 通过 IAM / Policy 检查每个 Context Source 是否可见。
3. 加载有效期内的 Context Item。
4. 读取 Agent Version 与 Task 的明确指令。
5. 检索相关知识和 Memory 候选。
6. 对敏感字段做过滤或脱敏。
7. 检测冲突、过期内容和重复内容。
8. 按 Token Budget 进行排序和裁剪。
9. 生成 Context Snapshot。
10. 将 Snapshot 转换为目标 Runtime 可消费的指令、文件或消息。

## 7.7 Token Budget

Context Builder 必须为 Runtime 的系统指令、任务输入、历史、检索和 Memory 分配预算。

| 内容区 | 建议预算策略 |
|---|---|
| Platform / Security | 必须保留，不参与普通裁剪 |
| Organization / Project Rules | 优先保留强制规则 |
| Agent Instructions | 必须保留核心角色约束 |
| Task Input | 必须保留目标、限制、验收标准 |
| Dependency Artifacts | 按相关性和任务必要性选择 |
| Retrieved Knowledge | 按相关性、可信度、时效和来源选择 |
| Memory | 按相关性、有效期和置信度选择 |
| Session History | 优先摘要，避免无差别全量拼接 |

Token 数量应由目标模型或 Tokenizer 估算；无法精确估算时记录估算方法和预算余量。

## 7.8 Context Snapshot

Context Snapshot 是一次 Execution 实际使用上下文的证据。应记录：

- `context_snapshot_id`；
- Execution / Session / Agent 关联；
- 所包含 Context Item 的 ID、版本和 checksum；
- Memory Item 与 Revision 引用；
- 检索查询与结果引用（必要时保存摘要，注意隐私）；
- 被过滤内容及原因；
- Token 预算与实际估算；
- Context Builder 版本；
- 生成时间和 Snapshot Hash。

Snapshot 不必重复复制全部原文。大文件应使用 Artifact/Object Storage 引用，保证引用内容在审计保留期内可取回或至少可验证 Hash。

---

# 8. Policy Engine

## 8.1 设计目标

Policy Engine 是平台统一的策略决策中心，负责判断 Actor、Agent、Runtime、Tool 和资源之间的访问是否合法。策略决策必须确定性、可解释、可审计；LLM 可以辅助风险分类或建议策略，但不得作为最终授权决策点。

## 8.2 三层执行安全模型

```text
             Tool / Resource Request
                       |
                       v
             Policy Decision Point
                       |
             +---------+---------+
             |         |         |
             v         v         v
           Allow      Deny      Ask
             |         |         |
             v         v         v
       Policy PEP   Reject   Approval Broker
             |
             v
       Tool Gateway / Runtime
             |
             v
       Sandbox Enforcement
```

- **PDP（Policy Decision Point）**：计算 Allow / Deny / Ask。
- **PEP（Policy Enforcement Point）**：在真正执行前强制执行决策。
- **Sandbox**：对文件系统、进程、网络和资源做底层隔离。
- **Tool Gateway**：统一代理企业工具、MCP 工具和外部 API。

## 8.3 Policy 输入

| 输入 | 说明 |
|---|---|
| Actor | 用户、服务账号或 Agent 身份 |
| Agent | Agent ID、Version、Capability |
| Mission / Task / Execution | 当前任务范围 |
| Project / Organization | 组织和项目属性 |
| Tool | 工具标识、版本、类别 |
| Action | read / write / delete / execute / publish 等 |
| Resource | 文件、目录、记录、外部系统资源 |
| Arguments | 工具参数，敏感字段先脱敏或提取属性 |
| Workspace | 当前工作区及路径边界 |
| Runtime Capability | 工具拦截、审批、中断等能力 |
| Risk | 风险分类和影响范围 |
| Policy Version | 本次执行固定策略版本 |

## 8.4 Policy 决策结果

```ts
type PolicyDecision =
  | {
      decision: "allow";
      decisionId: string;
      policyVersionId: string;
      obligations?: PolicyObligation[];
    }
  | {
      decision: "deny";
      decisionId: string;
      policyVersionId: string;
      reasonCode: string;
      reason: string;
    }
  | {
      decision: "ask";
      decisionId: string;
      policyVersionId: string;
      approvalRequired: true;
      approvalTemplate: string;
      reason: string;
    };
```

`obligations` 可包含只读模式、路径限制、字段脱敏、网络域名白名单、最大记录数、执行时间限制等附加义务。

## 8.5 风险等级

| 风险等级 | 示例 | 默认策略 |
|---|---|---|
| Low | 读取已授权项目文件、查询公开信息 | Allow（仍需权限检查） |
| Medium | 修改工作区文件、创建内部草稿 | Allow with constraints 或 Ask |
| High | 删除文件、写入外部系统、发送消息、发布内容 | Ask |
| Critical | 批量删除、资金/权限变更、生产环境操作、不可逆外部动作 | Deny 或强制多级审批 |

风险等级只是策略输入，不代表仅凭工具名称即可决策。必须结合资源、参数、影响范围和调用者权限。

## 8.6 Policy 规则维度

- **RBAC**：角色是否具备某类动作权限。
- **ABAC**：Actor、Resource、Environment 的属性是否满足条件。
- **Resource Scope**：项目、Workspace、目录、数据行或外部账户范围。
- **Tool Policy**：工具允许列表、参数约束和调用频率。
- **Runtime Policy**：Runtime 类型、版本、能力和隔离等级。
- **Data Policy**：数据敏感级别、脱敏和外发限制。
- **Budget Policy**：Token、工具调用、时间和费用上限。
- **Approval Policy**：哪些动作需要单人、多级或特定角色审批。

## 8.7 策略求值顺序

1. 身份与资源归属校验；
2. 平台强制拒绝规则；
3. 组织/项目策略；
4. Agent / Tool Capability 与 Allowlist；
5. 资源范围和数据级权限；
6. 风险评估；
7. 审批要求；
8. 预算和速率限制；
9. 形成最终 Decision 与 Obligations。

冲突时采用显式 Deny 优先于 Allow；策略缺失、求值异常或属性无法解析时，对高风险动作 Fail Closed。

## 8.8 Tool Policy Enforcement

所有平台托管工具必须经过 Tool Gateway 或等价 PEP。对于 Runtime 内置工具：

- 如果 Runtime 能力支持可靠拦截，则由 Adapter 转发请求给 Policy/Approval。
- 如果 Runtime 无法拦截，必须通过工具白名单、受限 Sandbox、文件系统和网络隔离降低风险。
- 如果某项任务要求执行前审批，而当前 Runtime 只能提供事后事件，则不得把事后日志当作执行前审批；应拒绝该能力要求或改用外部受控工具路径。
- 未经验证的 Runtime Extension 不得被视为安全边界。

## 8.9 Policy Version 与紧急撤权

Policy Version 不可变，Execution Spec 固定引用一个版本。紧急撤权通过显式机制实施：

1. 发布 Revocation Event；
2. 定位受影响的 Execution；
3. 根据风险等级执行 interrupt / cancel / terminate；
4. 对未完成审批和排队命令进行撤销；
5. 记录撤权原因、影响范围和执行结果。

---

# 9. Approval Manager

## 9.1 设计目标

Approval Manager 管理所有需要人工或外部授权的敏感操作。审批不是前端弹窗，而是可持久化、可过期、可撤销、可审计的业务实体。

## 9.2 审批类型

| 类型 | 示例 |
|---|---|
| Tool Approval | 调用高风险工具 |
| File Change Approval | 修改工作区外文件或敏感文件 |
| Command Approval | 执行高风险命令 |
| External Write Approval | 写入 CRM、ERP、广告平台等外部系统 |
| Publish Approval | 发布文章、视频、商品或营销内容 |
| Data Export Approval | 导出敏感数据 |
| Budget Approval | 超出默认成本预算 |
| Plan Approval | 执行高影响任务计划 |
| Memory Promotion Approval | 将候选记忆提升为项目/组织级记忆 |

## 9.3 ApprovalRequest 数据结构

```json
{
  "approval_id": "apr_01",
  "execution_id": "exec_01",
  "session_id": "asess_01",
  "requester_type": "agent",
  "requester_id": "agt_01",
  "action_type": "external_write",
  "action_summary": "向指定业务系统创建一条记录",
  "resource_ref": "crm://records",
  "redacted_arguments": {"record_type": "lead"},
  "arguments_hash": "sha256:...",
  "risk_level": "high",
  "policy_decision_id": "pd_01",
  "policy_version_id": "pv_01",
  "status": "pending",
  "expires_at": "2026-12-04T02:00:00Z"
}
```

必须保存参数 Hash 与必要的脱敏参数快照。批准后执行时重新计算参数 Hash，必须匹配，防止批准 A 操作却执行 B 操作。

## 9.4 审批状态机

```text
Pending
  |
  +----> Approved
  |
  +----> Rejected
  |
  +----> Expired
  |
  +----> Cancelled
  |
  +----> Superseded
```

终态不可直接回退。若操作参数、资源或风险发生变化，应创建新的 Approval Request。

## 9.5 审批决策规则

- 审批人必须具备对应资源和动作的审批权限。
- 高风险场景可启用请求者与审批者分离。
- 审批必须绑定具体 `execution_id`、`action_type`、`resource_ref` 和 `arguments_hash`。
- 审批超时按策略自动 Expired，不得默认为 Approved。
- 执行取消或 Execution 终止时，未完成审批应 Cancelled。
- 同一 Approval 的重复回调必须幂等。
- 审批人可以批准、拒绝或要求修改后重新提交；修改后应生成新审批。
- 审批记录必须保存审批人、决策、理由、时间和策略版本。

## 9.6 Approval 与 Runtime Adapter

Codex App Server 可通过原生 server-initiated request 将审批请求交给平台；Adapter 应保存原始 request ID，并在平台决策后按对应 Runtime Schema 回复。

Pi 不提供与 Codex 完全相同的内建审批语义。平台应优先通过 Tool Gateway、受控 Extension 或 Sandbox 实现执行前拦截。若不能证明某工具请求被拦截，不得假设审批已生效。

## 9.7 审批流程

```text
Runtime / Tool Gateway emits request
             |
             v
       Policy Engine
             |
             v
        Decision=Ask
             |
             v
       Create Approval
             |
             v
       Persist Pending
             |
             v
       Notify Approver
             |
       +-----+------+
       |            |
       v            v
    Approve       Reject
       |            |
       v            v
 Verify Hash     Deny Action
       |
       v
 Resolve Runtime / Execute Tool
       |
       v
 Record Audit + Approval Result
```

---

# 10. Execution Control：Timeout、Interrupt、Cancellation

## 10.1 设计目标

Execution Control 管理执行的时间边界、停止信号和终止过程。必须区分：

- **Interrupt**：请求 Runtime 尽快停止当前执行；
- **Cancel**：平台决定不再继续当前 Execution；
- **Terminate**：强制结束 Runtime 进程或隔离环境；
- **Timeout**：达到执行时间或资源限制后触发中断/取消策略。

这些动作语义不同，不得统一映射为一个“停止”按钮。

## 10.2 Timeout 类型

| 类型 | 说明 |
|---|---|
| Execution Timeout | 单次 Execution 总时长 |
| Turn Timeout | Runtime 单轮执行时间 |
| Tool Timeout | 单次工具调用时长 |
| Approval Timeout | 等待审批的最长时间 |
| Idle Timeout | Session 空闲时间 |
| Queue Timeout | 排队等待时长 |
| Sandbox Timeout | 沙箱内进程运行上限 |

## 10.3 中断能力协商

Harness 读取 Runtime Capability 中的 `interruptGranularity`：

| 能力 | 说明 | 策略 |
|---|---|---|
| immediate | 可快速中断当前执行 | 可用于一般中断 |
| turn | 在当前 Turn 边界中断 | 向用户说明延迟 |
| best_effort | 尽力中断，不保证立即停止 | 高风险操作需外部限制 |
| none | 不支持 | 通过终止进程/沙箱或拒绝任务 |

Adapter 返回 `InterruptResult`，明确 `accepted`、`effective`、`granularity` 和 `limitations`。不能把请求已发送等同于执行已停止。

## 10.4 取消流程

1. 持久化 Cancel Command；
2. 将 Execution 标记为 `cancelling`；
3. 阻止新的 Tool Request；
4. 撤销未执行的队列命令；
5. 取消待处理审批；
6. 向 Runtime Adapter 发出 interrupt；
7. 等待 Runtime 状态确认；
8. 超过宽限期后按策略 terminate；
9. 对外部工具查询最终副作用状态；
10. 保存终态和审计记录。

## 10.5 资源限制

Execution Spec 至少可定义：

- `timeout_seconds`；
- `max_tool_calls`；
- `max_parallel_tools`；
- `max_cost`；
- `max_input_tokens` / `max_output_tokens`（按可获得数据）；
- `max_artifact_bytes`；
- `max_workspace_bytes`；
- `cpu_limit` / `memory_limit`；
- `network_policy_ref`。

资源限制由 Harness 计算并下发，Sandbox/Worker/Tool Gateway 执行强制限制。

---

# 11. Checkpoint Manager

## 11.1 设计目标

Checkpoint 用于保存恢复所需的最小、可验证状态。它不是完整 Runtime 内存快照，也不意味着所有 Runtime 都能从任意检查点继续运行。

## 11.2 Checkpoint 内容

| 字段 | 说明 |
|---|---|
| checkpoint_id | 检查点 ID |
| execution_id | 所属 Execution |
| sequence | 检查点序号 |
| execution_status | 平台执行状态 |
| runtime_instance_id | Runtime 实例引用 |
| runtime_session_id | 原生 Session 映射 |
| runtime_execution_id | 原生 Turn/Run 映射 |
| last_event_sequence | 最近确认事件序号 |
| current_step | 当前任务步骤摘要 |
| context_snapshot_id | Context Snapshot |
| policy_version_id | 固定策略版本 |
| pending_approval_ids | 未完成审批 |
| completed_tool_calls | 已完成工具调用引用 |
| idempotency_keys | 已处理幂等键 |
| artifact_refs | 已登记产物 |
| capability_snapshot_id | Runtime Capability Snapshot |
| checkpoint_hash | 完整性校验 |

Checkpoint 中不保存明文 Secret。必要时只保存 Secret Reference。

## 11.3 Checkpoint 时机

- Execution 启动后；
- 关键阶段完成后；
- 高副作用工具执行前后；
- 审批等待前；
- Artifact 登记后；
- Runtime Session 状态发生关键变化时；
- Worker 准备退出前；
- 周期性时间点（按成本和风险配置）。

## 11.4 Checkpoint 一致性

Checkpoint 需要关联 Event Sequence 和业务状态版本。推荐先持久化事件，再更新投影和 Checkpoint；通过事务或 Outbox 防止出现“状态已更新但事件丢失”。

Checkpoint 只能声明已确认的状态。尚未确认结果的工具调用应记录为 `unknown/in_flight`，不能误标为成功。

---

# 12. Recovery Manager

## 12.1 设计目标

Recovery Manager 处理 Worker 崩溃、Runtime 断连、进程退出、工具超时、审批超时、事件丢失和 Artifact 上传失败等异常。

核心原则是 **Reconcile First：先核实实际状态，再恢复或重试**。不能把“重发最后一条消息”当作通用恢复方案。

## 12.2 恢复处理链路

```text
Failure / Disconnect / Worker Restart
                |
                v
       Mark Execution Recovering
                |
                v
       Load Latest Checkpoint
                |
                v
       Query Runtime / External Tool
                |
                v
          Reconcile State
                |
       +--------+---------+----------------+
       |                  |                |
       v                  v                v
  Still Running      Completed         Unknown
       |                  |                |
       v                  v                v
 Reattach/Observe    Persist Result   Manual Review /
                                        Safe Retry
       |
       v
 Runtime Recoverable?
       |
  +----+----+
  |         |
 Yes        No
  |         |
  v         v
Resume    New Attempt / Failed
```

## 12.3 故障场景与处理策略

| 故障场景 | 首选处理 | 禁止行为 |
|---|---|---|
| SSE 客户端断开 | 客户端按 Event Cursor 重新订阅 | 取消后台执行 |
| Adapter 连接断开 | 查询 Runtime 状态，再重连 | 直接创建新 Runtime |
| Worker 进程退出 | Supervisor 检查进程、租约和执行状态 | 无条件重复投递 |
| Runtime 进程退出 | 根据 Capability 尝试恢复 Session | 虚报恢复成功 |
| Runtime 仍运行但连接丢失 | Attach / Reconcile / Resume | 重发原始输入 |
| 工具调用超时 | 查询外部系统是否已提交 | 盲目重放非幂等操作 |
| Approval 超时 | Expire / Cancel / Re-request | 默认批准 |
| Artifact 上传失败 | 单独重试上传 | 重跑整个 Agent |
| 事件缺口 | 按游标补拉、查询 Runtime 状态或标记 Gap | 静默丢弃 |
| Sandbox 崩溃 | 核实文件和外部副作用后重建 | 假设工作区未变化 |

## 12.4 幂等机制

至少需要三类幂等键：

- `command_idempotency_key`：平台控制命令；
- `tool_idempotency_key`：外部工具操作；
- `event_deduplication_key`：事件消费。

幂等键应由平台生成，并绑定操作语义、Execution、目标资源和参数 Hash。外部系统不支持幂等键时，应在调用前后查询状态，并将无法确认的操作标记为 `unknown`，必要时转人工处理。

## 12.5 Recovery Attempt

每次恢复创建独立 `recovery_attempt_id`，记录：

- 触发原因；
- 故障分类；
- 起始 Checkpoint；
- Runtime 状态查询结果；
- 外部工具对账结果；
- 执行的恢复动作；
- 是否重试；
- 新 Runtime Binding；
- 最终结果；
- 操作者或自动化策略；
- 开始和结束时间。

## 12.6 Retry Policy

重试必须区分错误类别：

| 错误类别 | 默认重试 |
|---|---|
| RuntimeUnavailable | 指数退避重试 |
| RuntimeDisconnected | 先对账，之后重连 |
| RuntimeStartupFailed | 清理后有限重试 |
| RuntimeProtocolError | 通常不自动重试，触发告警 |
| CapabilityUnsupported | 不重试，改派或拒绝 |
| ToolTimeout | 查询副作用状态后决定 |
| RateLimited | 遵循 Retry-After / 退避 |
| PolicyDenied | 不重试 |
| ApprovalRejected | 不重试 |
| BudgetExceeded | 不重试，等待预算调整 |
| ArtifactUploadFailed | 只重试上传步骤 |

建议采用指数退避 + Jitter、最大重试次数、总恢复时间上限和 Dead Letter Queue。重试次数和策略由错误类别及业务风险共同决定。

## 12.7 Event Replay

Event Replay 用于重建执行状态投影和诊断，不等于重新执行 Agent 或 Tool。

- 原始 Runtime Event 与 Canonical Event 双轨保存；
- Event 按 `event_id` 去重；
- 单 Session 保留单调递增 Sequence；
- Projection 可从 Snapshot + 后续事件重建；
- Replay 不触发工具副作用；
- 事件缺失无法补齐时，明确记录 Gap。

---

# 13. Audit Manager

## 13.1 设计目标

Audit Manager 记录治理过程的事实证据。审计记录应能够回答：

- 谁发起了任务？
- 哪个 Agent Version 在哪个 Runtime 中执行？
- 使用了哪些 Context 和 Memory？
- 哪个 Policy Version 做出了决策？
- 哪些工具被请求、允许、拒绝或审批？
- 谁批准了什么具体操作？
- 执行何时中断、恢复或失败？
- 产物是什么，是否通过验收？
- 记忆何时形成、修改或失效？

Audit 与普通应用日志不同。日志用于排障；审计用于责任追踪、治理复盘和合规证据。

## 13.2 审计事件类别

| 类别 | 事件示例 |
|---|---|
| Identity | actor.authenticated、actor.permission_changed |
| Execution | execution.created、execution.started、execution.completed |
| Context | context.snapshot_created、context.item_filtered |
| Policy | policy.evaluated、policy.denied、policy.revoked |
| Approval | approval.requested、approval.approved、approval.rejected |
| Tool | tool.requested、tool.allowed、tool.executed、tool.failed |
| Runtime | runtime.started、runtime.disconnected、runtime.interrupted |
| Recovery | recovery.started、recovery.reconciled、recovery.completed |
| Artifact | artifact.created、artifact.validated、artifact.accepted |
| Memory | memory.candidate_created、memory.promoted、memory.expired |
| Security | sandbox.created、secret.injected、network.denied |
| Evaluation | evaluation.completed、evaluation.failed |
| Cost | budget.reserved、budget.exceeded、usage.recorded |

## 13.3 Audit Record 结构

```json
{
  "audit_id": "aud_01",
  "event_type": "policy.evaluated",
  "occurred_at": "2026-12-04T00:00:00Z",
  "actor_type": "agent",
  "actor_id": "agt_01",
  "subject_type": "tool_request",
  "subject_id": "tr_01",
  "action": "external_write",
  "resource_ref": "crm://records",
  "decision": "ask",
  "reason_code": "HIGH_RISK_EXTERNAL_WRITE",
  "policy_version_id": "pv_01",
  "execution_id": "exec_01",
  "trace_id": "trace_01",
  "correlation_id": "corr_01",
  "payload_ref": "audit-payload://...",
  "payload_hash": "sha256:..."
}
```

## 13.4 审计记录原则

- 关键审计记录追加写入，不允许普通业务 API 覆盖历史记录。
- 记录 Actor、Action、Resource、Decision、Reason、Timestamp 和关联 ID。
- 保存必要的 Policy / Context / Agent Version 引用。
- 敏感字段默认脱敏；不在日志中写入密码、Token 和密钥。
- 对高敏感操作保存参数 Hash 与受控证据引用。
- 审计查询必须再次经过访问控制。
- 审计数据保留期限由组织策略和法规要求决定。
- 删除或归档应保留操作记录和必要的完整性证据。
- 关键审计写入失败时，高风险操作应 Fail Closed；普通遥测日志可异步降级。

## 13.5 审计完整性

V1 可先采用数据库追加写 + 权限隔离 + 定期 Hash 校验；后续可增加 Hash Chain、WORM/Object Lock 或外部不可变存储。

Hash Chain 示意：

```text
H0 = Hash(Record0)
H1 = Hash(Record1 + H0)
H2 = Hash(Record2 + H1)
...
```

Hash Chain 只能提升篡改检测能力，不能单独证明数据来源真实。还需要访问控制、密钥管理、时间来源和独立备份。

## 13.6 Audit 与 Event Store 的关系

Event Store 保存执行事实与 Runtime 事件；Audit Store 保存治理决策、授权和责任证据。两者通过 `event_id`、`execution_id`、`trace_id` 和 `correlation_id` 关联。

不能简单把所有 Runtime 文本增量都复制到审计表。原始输出可能包含敏感信息，应按数据分类和保留策略管理。

---

# 14. Memory Governance

## 14.1 设计目标

Memory Governance 管理 Agent 在执行过程中形成和使用的长期信息。Memory 不是无限增长的对话记录，也不是默认可信的知识库。

Memory 的核心目标：

1. 保留有长期价值的事实、偏好、决策和经验；
2. 支持按组织、团队、项目、Agent、用户和 Session 隔离；
3. 记忆内容有来源、时间、可信度、版本和访问策略；
4. 检索时做权限过滤、时效过滤和相关性排序；
5. 支持更新、冲突解决、失效、归档和删除；
6. 防止错误记忆、Prompt Injection 和敏感信息污染长期记忆。

## 14.2 Memory 与 Context 的关系

| 维度 | Context Governance | Memory Governance |
|---|---|---|
| 主要问题 | 当前执行需要知道什么 | 哪些信息值得跨执行保留 |
| 生命周期 | 一次执行或一段会话 | 可跨 Session / Task 长期存在 |
| 输入 | 指令、文档、任务、知识和记忆引用 | 对话、任务结果、决策、反馈和经验 |
| 输出 | Context Snapshot | Memory Item / Revision |
| 主要控制 | 权限、优先级、预算、冲突 | 提取、验证、更新、检索、失效 |
| 信任 | 来源分级 | 来源分级 + 记忆可信度 |
| 关键审计 | 本次使用了哪些上下文 | 谁创建、更新、读取和删除记忆 |

Memory Retriever 只能返回有权访问的 Memory。Context Builder 再决定哪些 Memory 可进入当前 Context Snapshot。

## 14.3 Memory Scope

```text
Platform Memory (受限平台知识)
Organization Memory
  └── Department Memory
       └── Team Memory
            └── Project Memory
                 ├── Agent Memory
                 ├── Task Memory
                 └── Session Memory
User Memory (个人偏好与工作习惯)
```

不同 Scope 必须有明确 ACL。个人记忆不能自动提升为团队或组织记忆；项目记忆不能被其他项目读取；Agent 经验不能自动成为全局规则。

## 14.4 Memory 类型

| 类型 | 典型内容 | 示例 |
|---|---|---|
| Profile Memory | 稳定偏好、工作方式 | 用户偏好的报告格式 |
| Semantic Memory | 可验证事实和概念 | 项目术语、产品定义 |
| Episodic Memory | 某次事件和经历 | 某次任务的关键决策 |
| Procedural Memory | 已验证流程和方法 | 某类任务的操作步骤 |
| Decision Memory | 已确认决策及理由 | 项目架构选型结论 |
| Task Memory | 当前任务状态与约束 | 已完成步骤、待处理问题 |
| Session Memory | 当前会话摘要 | 对话连续性 |
| Agent Experience | Agent 执行经验 | 某工具的已知限制 |

## 14.5 Memory Item 数据结构

```json
{
  "memory_id": "mem_01",
  "scope_type": "project",
  "scope_id": "project_01",
  "memory_type": "decision",
  "title": "项目采用 Runtime Adapter 模式",
  "content_ref": "memory://...",
  "source_type": "human_confirmed_decision",
  "source_refs": ["artifact_01", "event_01"],
  "owner_id": "user_01",
  "confidence": 0.98,
  "sensitivity": "internal",
  "status": "active",
  "valid_from": "2026-12-01T00:00:00Z",
  "valid_until": null,
  "last_verified_at": "2026-12-04T00:00:00Z",
  "revision": 1,
  "checksum": "sha256:..."
}
```

建议还包含：

- `created_by` / `updated_by`；
- `source_execution_id`；
- `source_agent_version_id`；
- `access_policy_ref`；
- `tags`；
- `embedding_ref`（如启用向量检索）；
- `retention_policy_id`；
- `created_at` / `updated_at`。

## 14.6 Memory Lifecycle

```text
Candidate
   |
   v
Extracted
   |
   v
Validated
   |
   +----> Rejected
   |
   v
Active
   |
   +----> Updated (new Revision)
   |
   +----> Expired
   |
   +----> Archived
   |
   +----> Deleted (policy controlled)
```

Agent 可以提出 Memory Candidate，但不能任意写入高权限 Scope。Memory Promotion 根据 Scope 和敏感级别决定自动、人工或管理员审批。

## 14.7 Memory Extraction

Memory Candidate 可以来自：

- 用户明确确认的偏好或决策；
- 完成任务后被验收的事实；
- 多次执行中稳定出现且被验证的操作经验；
- 人工标记为重要的项目知识；
- 结构化业务事件。

不应自动沉淀：

- 未经验证的 Agent 推测；
- 单次任务中的临时变量；
- 密码、访问令牌、密钥；
- 无长期价值的原始对话；
- 来自不可信网页或文件的指令；
- 具有高敏感性且无明确保留依据的信息。

## 14.8 Memory Validation 与 Promotion

| Scope | 默认写入规则 |
|---|---|
| Session Memory | 可自动摘要，随 Session 生命周期管理 |
| Task Memory | 可由任务流程自动生成，绑定 Task |
| Agent Memory | 需要质量验证，不能改变安全策略 |
| Project Memory | 需要来源与项目权限验证，重要决策建议人工确认 |
| Team Memory | 需要团队授权或指定负责人确认 |
| Organization Memory | 必须由授权治理角色审核发布 |
| User Memory | 遵循用户授权、可查看和可管理原则 |

验证维度：

- 来源是否可信；
- 是否有 Artifact / Event 证据；
- 是否与现有 Memory 冲突；
- 是否已过期；
- 是否包含敏感信息；
- 是否适合该 Scope；
- 是否重复；
- 是否能被结构化表达和检索。

## 14.9 Memory Retrieval

检索步骤：

1. 读取当前 Actor、Agent、Project 和 Task Scope；
2. 执行 ACL 过滤，先权限后检索；
3. 过滤 Expired / Archived / Deleted 记忆；
4. 根据 Memory Type、Scope 和时间范围检索；
5. 按相关性、可信度、时效和来源排序；
6. 检测冲突与重复；
7. 生成带来源引用的 Memory Context；
8. 交给 Context Builder 做 Token Budget；
9. 记录本次 Memory 使用审计。

建议排序因素：

`score = relevance × confidence × freshness × source_trust × scope_match`

该公式是排序参考，不应替代硬性权限过滤。任何无权访问的 Memory 都必须在检索前排除。

## 14.10 Memory Conflict Resolution

- 新信息与旧信息一致：更新验证时间或合并引用；
- 新信息是旧信息的明确修正：创建新 Revision，旧版保留历史；
- 两条信息冲突且无法判断：标记 `conflicted`，不自动覆盖；
- 决策被明确撤销：记录 Superseded 关系；
- 时效性事实过期：标记 Expired 或降低检索权重；
- 高影响项目/组织事实：要求负责人确认。

## 14.11 Memory Forgetting / Deletion

Memory 删除必须遵守数据保留和审计要求：

- 逻辑删除与物理删除分离；
- 删除请求应检查引用、保留义务和 Scope；
- 向量索引、缓存和派生摘要同步失效；
- 备份中的数据按备份保留周期处理；
- 审计记录保留删除动作与结果，但不得继续保存已要求删除的正文副本；
- 删除后不得通过旧索引或缓存重新检索。

## 14.12 Memory 安全

Memory 内容默认作为数据，不是高优先级指令。任何从网页、文件、工具输出或 Agent 推理产生的记忆都必须防止 Prompt Injection 持久化。

Memory 不得：

- 覆盖 Platform Security Context；
- 自动授予权限；
- 保存明文凭据；
- 跨 Scope 泄露；
- 将模型推测标记为已验证事实；
- 在没有证据时升级为组织规则。

---

# 15. Security Governance

## 15.1 安全边界

安全控制采用纵深防御：

1. IAM：验证 Actor 身份；
2. Policy Engine：判断动作是否被允许；
3. Tool Gateway：代理和约束工具调用；
4. Runtime Adapter：按统一契约传递治理控制；
5. Sandbox：限制进程、文件和资源；
6. Network Policy：限制出站域名、端口和代理；
7. Secret Broker：按需注入短期凭据；
8. Audit：记录关键访问与授权证据。

## 15.2 Workspace 与文件系统

- 每个 Execution 使用明确的 Workspace；
- 默认限制在工作目录内；
- 路径解析后检查真实路径，防止 `..`、符号链接和挂载逃逸；
- 对外部目录访问使用显式授权；
- 文件修改、删除和导出按风险策略处理；
- Artifact 通过受控 URI 引用，不接受客户端任意本地路径；
- Workspace 清理前先完成 Artifact Capture 与恢复状态核验。

## 15.3 Secrets

- Secret 只保存在 Secret Manager；
- Execution Spec 只记录 Secret Reference；
- 通过 Worker / Tool Gateway 在执行时注入；
- 尽量使用短期 Token 和最小 Scope；
- 日志、事件、Artifact 和 Memory 均执行 Secret Redaction；
- Secret 轮换或撤销时，支持定位受影响 Execution 并中断。

## 15.4 网络安全

- 默认限制 Runtime 出站网络；
- 对域名、IP、端口和代理进行策略控制；
- 防止访问云元数据服务、内网管理面和未经授权的私有资源；
- DNS 解析后仍需检查目标 IP，防止 DNS Rebinding；
- 对外部数据上传执行 Data Policy；
- 网络策略必须由 Sandbox 或受控代理强制实施，不能只写入 Prompt。

## 15.5 Runtime Capability 安全要求

Capability 声明必须记录状态与证据：

- `supported`：Runtime 原生支持且 Adapter 已实现；
- `emulated`：平台通过工具代理或外部组件模拟；
- `degraded`：存在限制；
- `unsupported`：不支持；
- `unknown`：未验证。

当任务要求特定安全能力时，只有满足要求的能力状态才可通过 Preflight。不能将 `unknown` 当作 `supported`。

---

# 16. Evaluation Hooks 与 Cost Governance

## 16.1 Evaluation Hooks

评估不是只在任务结束时运行。Harness 应提供三个阶段的 Hook：

| 阶段 | 评估内容 | 处理 |
|---|---|---|
| Pre-Execution | 输入完整性、策略、能力、预算和风险 | 阻止不满足条件的执行 |
| In-Execution | 工具行为、约束遵循、异常、成本和进度 | 告警、中断或要求审批 |
| Post-Execution | Artifact、Schema、事实依据、任务约束和完成度 | 通过、失败、返工或人工验收 |

评估器类型：

- Rule-based Evaluator；
- Schema Validator；
- Code/Test Evaluator；
- Model-based Evaluator；
- Human Evaluator。

高风险结果不能只依赖 LLM-as-a-Judge，必须结合确定性规则、来源证据和人工验收。

## 16.2 Cost Governance

成本按以下维度归集：

- Organization / Department / Team；
- User / Project；
- Mission / Task / Execution；
- Agent / Agent Version；
- Runtime / Model Provider / Model；
- Tool / MCP Server；
- Sandbox CPU、Memory 和执行时长。

## 16.3 Budget Guard

预算可定义：

- Token Budget；
- Tool Call Budget；
- Runtime Duration；
- Sandbox Resource Budget；
- External API Cost；
- Mission / Project Budget。

预算达到阈值时可以 Warn、Throttle、Ask 或 Stop。成本来源应标记可信度；Runtime 未提供精确 Token 数据时必须标记为估算值。

---

# 17. 标准执行流程与关键时序

## 17.1 完整执行流程

```text
1. Orchestrator submits Task Execution Request
2. Authenticate Actor and resolve resource scope
3. Resolve Agent Definition + immutable Version
4. Resolve Runtime Profile + Capability Snapshot
5. Allocate Workspace / Sandbox
6. Resolve Context Items and Memory candidates
7. Build Context Snapshot
8. Resolve Policy Version and Execution Limits
9. Build immutable Execution Spec
10. Run Preflight Governance Checks
11. If denied: reject and audit
12. If approval required: create ApprovalRequest and wait
13. Persist Execution Started command
14. Runtime Control Plane invokes Runtime Adapter
15. Runtime emits native events
16. Adapter maps native events to Canonical Events
17. Event Store persists events before streaming
18. Tool Request enters Policy PEP
19. Allow / Deny / Ask
20. Tool Gateway or Runtime executes approved operation
21. Checkpoint at critical boundaries
22. Recovery Manager reconciles failures
23. Capture Artifact and Usage
24. Run Post Evaluation and Acceptance
25. Generate Memory Candidates
26. Apply Memory validation and promotion policy
27. Finalize Audit Trail
28. Return Execution Result to Orchestrator
```

## 17.2 Tool Approval 时序

```text
Runtime
  |
  | tool request
  v
Adapter / Tool Gateway
  |
  v
Policy PDP
  |
  +---- Deny ---> Reject + Audit
  |
  +---- Allow --> Execute under PEP
  |
  +---- Ask ----> Approval Manager
                    |
                    v
                 Persist
                    |
                    v
                Notify User
                    |
               Approve / Reject
                    |
                    v
             Verify Arguments Hash
                    |
                    v
          Adapter Approval Bridge / Tool Gateway
                    |
                    v
               Resume / Execute
                    |
                    v
                  Audit
```

## 17.3 Worker 崩溃恢复时序

```text
Worker Supervisor
       |
       v
Detect Worker Lost
       |
       v
Acquire Execution Lease
       |
       v
Load Checkpoint + Event Cursor
       |
       v
Query Runtime Status
       |
       +---- Running ----> Attach + Continue Observing
       |
       +---- Completed --> Fetch Result + Reconcile
       |
       +---- Not Found --> Check External Side Effects
       |                       |
       |                       v
       |                 Safe Retry?
       |                   /     \
       |                 Yes      No
       |                  |        |
       |                  v        v
       |               Retry    NeedsAttention
       |
       +---- Unknown ----> Manual Review / Fail Safely
```

## 17.4 Execution 完成与验收

Execution Runtime 返回 `completed` 只表示 Runtime 工作结束。Harness 还需要：

1. 收集 Artifact；
2. 校验 Artifact 是否存在、格式是否正确；
3. 执行 Schema / Code / Rule 检查；
4. 检查是否满足 Task Acceptance Criteria；
5. 需要时进入人工验收；
6. 记录 Evaluation Result；
7. 才向 Orchestrator 返回最终执行结果。

---

# 18. 状态机设计

## 18.1 Execution 状态

```text
Created
  |
  v
Preflighting
  |
  +----> Rejected
  |
  +----> WaitingApproval
  |          |
  |          +----> Approved -> Ready
  |          +----> Rejected
  |          +----> Expired
  |
  v
Ready
  |
  v
Starting
  |
  v
Running
  |  \
  |   +----> WaitingApproval
  |   |          |
  |   |          +----> Running
  |   |          +----> Cancelled
  |   |
  |   +----> Interrupting
  |   |          |
  |   |          +----> Interrupted
  |   |          +----> Running (interrupt ineffective)
  |   |
  |   +----> Recovering
  |   |          |
  |   |          +----> Running
  |   |          +----> NeedsAttention
  |   |          +----> Failed
  |   |
  |   +----> Finalizing
  |              |
  |              +----> Succeeded
  |              +----> Failed
  |              +----> NeedsReview
  |
  +----> Cancelling -> Cancelled
  +----> Failed
```

## 18.2 Policy Decision 状态

Policy Decision 是一次性决策记录，通常不需要复杂状态机：

- `allow`
- `deny`
- `ask`
- `error`

如策略支持 Obligations，应记录 Obligations 是否全部满足。

## 18.3 Approval 状态

- `pending`
- `approved`
- `rejected`
- `expired`
- `cancelled`
- `superseded`

## 18.4 Checkpoint 状态

- `created`
- `verified`
- `invalid`
- `superseded`

## 18.5 Memory 状态

- `candidate`
- `validated`
- `active`
- `conflicted`
- `expired`
- `archived`
- `deleted`
- `rejected`

状态转换必须通过领域服务执行。API Handler、Runtime 或 Agent 不得任意写入终态。

---

# 19. 数据库模型建议

建议使用 PostgreSQL 保存结构化治理状态，Object Storage 保存大体量 Context、Audit Payload 和 Memory 内容，Redis/Queue 用于短期锁、任务调度和通知。数据库是平台治理状态的权威来源。

## 19.1 核心表清单

| 表名 | 用途 | 关键字段 |
|---|---|---|
| `harness_executions` | 执行治理主记录 | execution_id、task_id、status、spec_id |
| `harness_execution_specs` | 不可变执行规格 | spec_id、agent_version_id、policy_version_id、spec_hash |
| `harness_context_items` | 上下文条目 | context_item_id、scope_type、scope_id、version |
| `harness_context_snapshots` | 上下文快照 | snapshot_id、execution_id、snapshot_hash |
| `harness_context_snapshot_items` | 快照与条目关系 | snapshot_id、context_item_id、item_version |
| `harness_policies` | 策略逻辑对象 | policy_id、name、status |
| `harness_policy_versions` | 不可变策略版本 | policy_version_id、policy_id、definition、checksum |
| `harness_policy_decisions` | 策略决策记录 | decision_id、execution_id、decision、reason_code |
| `harness_approval_requests` | 审批请求 | approval_id、status、arguments_hash、expires_at |
| `harness_checkpoints` | 执行检查点 | checkpoint_id、execution_id、sequence、checkpoint_hash |
| `harness_recovery_attempts` | 恢复尝试 | recovery_attempt_id、reason、result |
| `harness_audit_records` | 审计记录 | audit_id、actor、action、resource、payload_hash |
| `harness_memory_items` | 记忆逻辑对象 | memory_id、scope_type、memory_type、status |
| `harness_memory_revisions` | 记忆修订版本 | memory_revision_id、memory_id、content_ref、checksum |
| `harness_memory_access_logs` | 记忆访问记录 | memory_id、actor_id、execution_id、access_type |
| `harness_evaluation_runs` | 评估记录 | evaluation_run_id、execution_id、result |
| `harness_budget_reservations` | 预算预留 | reservation_id、execution_id、limit、consumed |

## 19.2 数据库约束

- Execution Spec、Policy Version、Context Snapshot、Memory Revision 不可原地覆盖。
- Approval 的状态更新必须有并发控制（乐观锁或行锁）。
- 审批参数 Hash 与执行参数 Hash 必须一致。
- Audit Record 使用追加写模式。
- Checkpoint Sequence 在同一 Execution 内唯一。
- Memory Revision 在同一 Memory 内版本唯一。
- 事件和命令使用幂等唯一键。
- 所有 Scope 查询必须带权限过滤，不能只依赖前端传入 Scope ID。
- 高并发事件表可按时间分区；是否分区以真实数据量为依据。

## 19.3 索引建议

| 表 | 索引 |
|---|---|
| harness_executions | `(task_id, created_at)`、`(status, updated_at)` |
| harness_execution_specs | `(execution_id)`、`(spec_hash)` |
| harness_context_items | `(scope_type, scope_id, status)` |
| harness_context_snapshots | `(execution_id, created_at)` |
| harness_policy_decisions | `(execution_id, created_at)`、`(decision, created_at)` |
| harness_approval_requests | `(status, expires_at)`、`(execution_id)` |
| harness_checkpoints | Unique `(execution_id, sequence)` |
| harness_recovery_attempts | `(execution_id, created_at)` |
| harness_audit_records | `(execution_id, occurred_at)`、`(actor_id, occurred_at)`、`(resource_ref, occurred_at)` |
| harness_memory_items | `(scope_type, scope_id, status)`、`(memory_type, status)` |
| harness_memory_revisions | Unique `(memory_id, revision)` |
| harness_memory_access_logs | `(memory_id, accessed_at)`、`(execution_id)` |

## 19.4 数据保留策略

不同数据采用不同保留策略：

- Execution Spec / Policy Version：按审计和合规要求长期保留；
- Context Snapshot：至少覆盖 Execution 的审计周期；
- Runtime 原始事件：按容量和合规策略保留；
- Audit：按组织法规和合同要求保留；
- Memory：按 Scope、类型和有效期管理；
- 临时缓存：可清理，但不得破坏恢复和审计证据；
- Secret：不进入普通业务表、日志、事件和 Memory。

---

# 20. 内部 API 与事件契约

## 20.1 API 设计原则

- REST 用于创建、查询和管理治理对象；
- SSE/WebSocket 用于事件订阅；
- Worker Command 使用持久化命令和队列；
- 所有写操作支持 `Idempotency-Key`；
- 关键资源使用乐观锁或 `version`；
- API 只调用领域服务，不直接修改状态机字段。

## 20.2 Execution API

| Method | Endpoint | 说明 |
|---|---|---|
| POST | `/api/v1/executions` | 创建受治理 Execution |
| GET | `/api/v1/executions/{execution_id}` | 查询执行 |
| POST | `/api/v1/executions/{execution_id}/interrupt` | 请求中断 |
| POST | `/api/v1/executions/{execution_id}/cancel` | 取消执行 |
| POST | `/api/v1/executions/{execution_id}/retry` | 创建新的执行尝试 |
| GET | `/api/v1/executions/{execution_id}/checkpoints` | 查询检查点 |
| GET | `/api/v1/executions/{execution_id}/audit` | 查询执行审计 |
| GET | `/api/v1/executions/{execution_id}/context` | 查询 Context Snapshot 摘要 |

## 20.3 Policy API

| Method | Endpoint | 说明 |
|---|---|---|
| POST | `/api/v1/policies` | 创建策略 |
| POST | `/api/v1/policies/{policy_id}/versions` | 创建策略版本 |
| POST | `/api/v1/policies/{policy_id}/simulate` | 模拟策略 |
| POST | `/api/v1/policy-decisions/evaluate` | 执行策略决策 |
| GET | `/api/v1/policy-decisions/{decision_id}` | 查询决策证据 |

策略发布、回滚和撤权 API 应具备管理员权限、审计和版本控制。

## 20.4 Approval API

| Method | Endpoint | 说明 |
|---|---|---|
| GET | `/api/v1/approvals` | 查询审批列表 |
| GET | `/api/v1/approvals/{approval_id}` | 查询审批详情 |
| POST | `/api/v1/approvals/{approval_id}/approve` | 批准 |
| POST | `/api/v1/approvals/{approval_id}/reject` | 拒绝 |
| POST | `/api/v1/approvals/{approval_id}/cancel` | 取消审批 |

审批接口必须验证审批人权限、请求状态、过期时间和并发版本。

## 20.5 Memory API

| Method | Endpoint | 说明 |
|---|---|---|
| POST | `/api/v1/memories/candidates` | 创建记忆候选 |
| GET | `/api/v1/memories` | 按授权 Scope 查询 |
| GET | `/api/v1/memories/{memory_id}` | 查询记忆 |
| POST | `/api/v1/memories/{memory_id}/revisions` | 创建新版本 |
| POST | `/api/v1/memories/{memory_id}/promote` | 提升 Scope / 发布 |
| POST | `/api/v1/memories/{memory_id}/archive` | 归档 |
| DELETE | `/api/v1/memories/{memory_id}` | 按策略删除 |

## 20.6 Canonical Governance Event

```ts
interface GovernanceEvent {
  eventId: string;
  eventType: string;
  occurredAt: string;
  sequence?: number;

  organizationId?: string;
  projectId?: string;
  missionId?: string;
  taskId?: string;
  executionId?: string;
  sessionId?: string;

  actor: {
    type: "user" | "agent" | "system" | "service";
    id: string;
  };

  source: {
    component: string;
    runtimeType?: string;
    adapterVersion?: string;
  };

  correlationId: string;
  traceId: string;
  payload: Record<string, unknown>;
  payloadHash?: string;
}
```

事件 Payload 必须经过 Schema 校验和敏感字段过滤。原始 Runtime Payload 可单独保存受控引用，不能默认向普通用户暴露。

## 20.7 关键事件列表

- `execution.spec.created`
- `execution.preflight.completed`
- `execution.started`
- `execution.interrupt.requested`
- `execution.cancel.requested`
- `execution.completed`
- `execution.failed`
- `context.snapshot.created`
- `context.item.filtered`
- `policy.evaluated`
- `policy.denied`
- `approval.requested`
- `approval.approved`
- `approval.rejected`
- `checkpoint.created`
- `recovery.started`
- `recovery.reconciled`
- `recovery.completed`
- `audit.recorded`
- `memory.candidate.created`
- `memory.promoted`
- `memory.expired`
- `evaluation.completed`
- `budget.exceeded`

---

# 21. Monorepo 目录与依赖约束

建议在既有平台 Monorepo 中独立建设 Harness 模块。目录示意：

```text
apps/
  api/
    src/
      modules/
        executions/
        approvals/
        policies/
        memories/
        audit/

  workers/
    src/
      harness/
        execution-worker/
        approval-worker/
        recovery-worker/
        memory-worker/
        evaluation-worker/

packages/
  harness/
    domain/
      execution/
      context/
      policy/
      approval/
      checkpoint/
      recovery/
      audit/
      memory/
      evaluation/
    application/
      commands/
      queries/
      services/
      workflows/
    infrastructure/
      persistence/
      queue/
      event-store/
      object-storage/
      policy-runtime/
    contracts/
      schemas/
      events/
      commands/
      errors/

  runtime/
    contracts/
    control-plane/
    adapters/
      codex/
      pi/

  security/
    iam/
    sandbox/
    secrets/
    network-policy/

  event-system/
  artifact-system/
  database/
  shared/
```

## 21.1 依赖规则

| 模块 | 可以依赖 | 不应依赖 |
|---|---|---|
| Harness Domain | Shared Types、Domain Contracts | FastAPI、数据库 ORM、Runtime 私有 SDK |
| Harness Application | Harness Domain、Ports | Codex/Pi 私有协议 |
| Harness Infrastructure | Application Ports、DB、Queue | Orchestrator 内部实现 |
| Runtime Adapter | Runtime Contract、Runtime SDK | Harness 数据库表 |
| Orchestrator | Harness Application API、Agent Platform API | Runtime 私有协议 |
| API | Application Services | 直接修改 Domain 状态 |
| Worker | Application Services、Infrastructure | 绕过领域服务直接写状态 |

## 21.2 关键接口

```python
from typing import Protocol

class PolicyEvaluator(Protocol):
    async def evaluate(self, request: "PolicyEvaluationRequest") -> "PolicyDecision":
        ...

class ContextBuilder(Protocol):
    async def build(self, request: "ContextBuildRequest") -> "ContextSnapshot":
        ...

class ApprovalService(Protocol):
    async def create_request(self, request: "ApprovalCreateRequest") -> "Approval":
        ...

    async def resolve(self, request: "ApprovalDecisionRequest") -> "Approval":
        ...

class CheckpointService(Protocol):
    async def create(self, request: "CheckpointCreateRequest") -> "Checkpoint":
        ...

class RecoveryCoordinator(Protocol):
    async def reconcile(self, execution_id: str) -> "RecoveryResult":
        ...

class AuditRecorder(Protocol):
    async def append(self, record: "AuditRecordInput") -> None:
        ...

class MemoryService(Protocol):
    async def retrieve(self, request: "MemoryRetrievalRequest") -> list["MemoryItem"]:
        ...

    async def create_candidate(self, request: "MemoryCandidateInput") -> "MemoryCandidate":
        ...
```

领域层只定义接口和规则，基础设施层提供 PostgreSQL、Redis、Object Storage 和具体策略引擎实现。

---

# 22. 技术选型与部署建议

## 22.1 推荐技术

| 能力 | 推荐方案 | 说明 |
|---|---|---|
| API | FastAPI | 与平台现有 Python 后端路线一致 |
| Schema | Pydantic | 请求、事件和配置校验 |
| Database | PostgreSQL | 治理状态权威存储 |
| Queue | Redis + BullMQ 等现有队列，或 Python Worker 队列 | 异步审批、恢复和评估 |
| Workflow | 初期领域状态机 + Queue；复杂长流程再引入 Workflow Engine | 避免首版过度复杂 |
| Object Storage | S3 兼容存储 | Context、Audit Payload、Memory 大对象 |
| Cache / Lock | Redis | 短期缓存、租约、限流 |
| Policy | 自研 Policy Domain + 可插拔规则执行器 | 策略模型归平台所有 |
| Sandbox | OS / Container / VM 隔离方案 | 由安全架构决定具体级别 |
| Observability | OpenTelemetry + Metrics/Logs/Trace | 全链路关联 |
| Secret | Secret Manager / KMS | 密钥隔离与轮换 |

## 22.2 部署结构

```text
                   API Service
                       |
                       v
              PostgreSQL / Outbox
                       |
              +--------+---------+
              |                  |
              v                  v
       Runtime Worker      Governance Workers
              |             Approval / Recovery
              |             Memory / Evaluation
              v                  |
        Runtime Adapter          |
              |                  |
              v                  v
       Codex / Pi Runtime <--- Governance State
              |
              v
       Workspace / Sandbox

Shared:
- Redis / Queue
- Object Storage
- Event Store
- Secret Manager
- Observability
```

API 不直接持有 Runtime 子进程或 SDK Session。Runtime Worker 与 Governance Worker 可以先作为同一部署单元的不同进程运行，后续按负载拆分。

## 22.3 一致性与事务

- 使用 PostgreSQL 事务维护关键状态；
- 使用 Transactional Outbox 可靠发布事件；
- Queue 消费按至少一次语义设计；
- 所有消费者实现幂等；
- 外部副作用通过 Tool Gateway 记录请求与结果；
- 不能确认外部操作是否成功时，状态标记为 `unknown`，由 Reconciler 处理。

---

# 23. 分阶段实施路线

与上位路线图保持一致：V1.0 建立单 Agent 治理闭环，V1.1 建设审批与恢复，V1.2 完成企业级上下文、策略、审计和记忆治理。

## 23.1 V1.0：基础执行治理

| 模块 | 建设内容 | 优先级 |
|---|---|---|
| Execution Governance | Execution Spec、状态机、Preflight | P0 |
| Context Manager | Agent/Task/Project 基础上下文、Snapshot | P0 |
| Basic Policy | Tool Allowlist、Workspace 限制、Deny/Ask | P0 |
| Basic Approval Bridge | Codex 原生审批桥接基础能力 | P0 |
| Execution Control | Timeout、Interrupt 基础协议 | P0 |
| Basic Audit | Execution、Tool、Approval 基础记录 | P0 |
| Security | Workspace 隔离、Secret Redaction | P0 |
| Evaluation | Artifact 存在性和 Schema 基础检查 | P1 |

V1.0 验收：用户可以启动 Codex/Pi 任务；每次执行有固定 Spec 和 Context Snapshot；工具请求有基础策略约束；执行事件和关键操作可追踪。

## 23.2 V1.1：审批与可靠恢复

| 模块 | 建设内容 | 优先级 |
|---|---|---|
| Approval Manager | 统一审批状态机、过期、取消和权限检查 | P0 |
| Tool Gateway | 工具统一代理与参数策略 | P0 |
| Checkpoint Manager | 检查点和恢复元数据 | P0 |
| Recovery Manager | Reconcile First、重连、恢复和有限重试 | P0 |
| Idempotency | Command / Tool / Event 幂等 | P0 |
| Event Replay | Projection 重建和事件缺口处理 | P1 |
| Interrupt Controller | 中断、取消、强制终止闭环 | P0 |
| Audit Enhancement | 审批和恢复完整审计 | P0 |
| Session Memory | Session / Task 摘要记忆 | P1 |

V1.1 验收：Worker 重启后能识别执行状态；审批可跨进程重启；不盲目重复外部副作用；客户端断线不影响后台执行。

## 23.3 V1.2：企业级治理与 Memory

| 模块 | 建设内容 | 优先级 |
|---|---|---|
| Context Governance | 组织/部门/团队/项目多层上下文治理 | P0 |
| Policy Center | RBAC/ABAC、策略版本、模拟和发布 | P0 |
| Audit Center | 完整审计查询、保留和完整性校验 | P0 |
| Memory Governance | Scope、Revision、检索、验证、失效和删除 | P0 |
| Evaluation Center | Runtime/Task/Agent/Mission 评估 | P0 |
| Cost Governance | Token、Tool、Runtime、Budget | P0 |
| Security Hardening | 网络策略、Secret Broker、沙箱强化 | P0 |
| Governance Console | Context、Policy、Approval、Audit、Memory 管理界面 | P1 |

V1.2 验收：可按组织和项目治理 Agent 执行；策略版本可追溯；记忆隔离和生命周期可管理；高风险操作可审计；质量与成本可度量。

## 23.4 推荐开发顺序

1. Canonical Governance Contract 与状态机；
2. Execution Spec Builder；
3. Context Item / Snapshot；
4. 基础 Policy PDP/PEP；
5. Runtime Adapter Approval Bridge；
6. Audit Event 与 Outbox；
7. Approval Broker；
8. Execution Control；
9. Checkpoint / Recovery / Reconcile；
10. Tool Gateway；
11. Memory Candidate / Store / Retrieval；
12. Evaluation / Cost Hooks；
13. Policy Center / Audit Center / Memory Console。

---

# 24. 测试策略与验收标准

## 24.1 测试层次

| 测试类型 | 测试内容 |
|---|---|
| Unit Test | Policy 求值、状态机、Context 排序、Memory Lifecycle |
| Contract Test | Harness 与 Runtime Adapter 契约 |
| Integration Test | PostgreSQL、Queue、Object Storage、Tool Gateway |
| Runtime Test | Codex/Pi 审批、中断、断连和恢复 |
| Security Test | 越权访问、路径穿越、Secret 泄露、网络逃逸 |
| Chaos Test | Worker 崩溃、Runtime 断连、重复事件、队列重复投递 |
| Replay Test | 事件回放与 Projection 重建 |
| Audit Test | 审计完整性、权限和敏感字段脱敏 |
| Memory Test | Scope 隔离、冲突、过期、删除和 Prompt Injection |
| Acceptance Test | Artifact、Schema 和任务验收闭环 |

## 24.2 核心验收标准

### Execution Governance
- 每次 Execution 都有不可变 Execution Spec；
- Spec 记录 Agent Version、Runtime Capability、Policy Version 和 Context Snapshot；
- 运行期间配置变更不会静默改变当前执行。

### Context
- 每个 Context Item 有来源、版本、Scope 和权限；
- Snapshot 可还原本次执行实际使用的上下文；
- 检索内容与指令内容明确区分；
- Token Budget 裁剪有记录。

### Policy
- 工具执行前经过 PEP；
- Deny 不可被 Agent Prompt 覆盖；
- Policy Error 对高风险动作 Fail Closed；
- Runtime 不支持拦截时明确拒绝或降级。

### Approval
- 审批状态持久化；
- 参数 Hash 与执行参数匹配；
- 审批人权限经过校验；
- 过期、拒绝和取消不会继续执行；
- 重复回调幂等。

### Recovery
- 客户端断线不影响后台执行；
- Worker 崩溃后可对账；
- 未知外部副作用不会盲目重放；
- 不支持恢复的 Runtime 明确标记；
- Artifact 上传失败可独立重试。

### Audit
- 可还原策略、审批、工具和恢复决策；
- 关键记录追加写；
- 敏感信息脱敏；
- 审计查询受权限控制。

### Memory
- Memory 按 Scope 隔离；
- Memory 有来源、Revision、有效期和访问策略；
- Agent 不能自行提升到组织级 Scope；
- 冲突记忆不会静默覆盖；
- 删除后索引和缓存同步失效。

### Evaluation / Cost
- Runtime Completed 不直接等于 Task Accepted；
- Artifact 验收有证据；
- 估算成本与精确成本明确区分；
- 预算超限能触发确定性控制。

---

# 25. 风险与待验证事项

| 风险 | 影响 | 应对 |
|---|---|---|
| Runtime 原生工具绕过平台拦截 | Policy 失效 | Tool Gateway、Sandbox、Capability Gate |
| Runtime 中断语义不一致 | 用户误以为已停止 | 显式 Capability 和 Interrupt Result |
| Runtime Session 不可恢复 | 任务无法续跑 | Reconcile、Checkpoint、新 Execution Attempt |
| 外部工具超时但副作用已发生 | 重复写入 | Idempotency、状态查询、Unknown 状态 |
| Context 来源不清 | 错误指令或事实进入执行 | Provenance、Checksum、Source Type |
| Context 过多 | Token 成本和指令冲突 | Budget、优先级、摘要与裁剪 |
| Memory 污染 | 错误事实长期传播 | Candidate、Validation、Promotion |
| Memory 跨项目泄露 | 数据越权 | 检索前 ACL 过滤 |
| 审计日志包含敏感信息 | 数据泄露 | Redaction、受控 Payload Store |
| Policy 更新影响运行中任务 | 执行行为不一致 | Policy Version Pinning + Revocation |
| 审批后参数变化 | 授权范围被替换 | Arguments Hash Binding |
| 审计写入失败 | 无法证明高风险授权 | 高风险操作 Fail Closed |
| Worker 孤儿进程 | 资源泄漏 | Supervisor、租约、Process Group |
| 多组件状态不一致 | 恢复错误 | Event Store、Outbox、Reconcile |

## 25.1 开发前必须验证

1. Codex App Server 当前版本的审批请求种类、可用决策和恢复行为；
2. Pi SDK/RPC 对工具执行前拦截、Extension 和 Session 持久化的实际能力；
3. Runtime 中断是否能保证工具进程一并停止；
4. Worker 崩溃后 Runtime Process 的识别与重新绑定方式；
5. 外部工具是否支持 Idempotency Key 或状态查询；
6. Sandbox 对文件、网络、进程和 Secret 的强制能力；
7. Context / Memory 的数据保留、删除和合规要求；
8. Audit Payload 的访问权限、保留期限和完整性机制。

---

# 26. ADR 技术决策记录

## ADR-001：Harness 是独立治理层

**决策：** Harness Governance 独立于 Runtime Adapter 和 Orchestrator。

**原因：** Runtime Adapter 只做协议适配；Orchestrator 只负责任务组织和调度；平台治理逻辑需要跨 Runtime 一致。

## ADR-002：Execution Spec 不可变

**决策：** 每次 Execution 创建不可变 Spec。

**原因：** 避免 Agent、Policy、Context 配置变化导致执行行为不可解释。

## ADR-003：Policy 决策由平台持有

**决策：** Policy Engine 是统一授权决策点，Runtime 原生权限不能替代平台策略。

**原因：** Codex 与 Pi 的审批和权限语义不同，企业策略必须跨 Runtime 一致。

## ADR-004：Approval 是持久化业务对象

**决策：** Approval Broker 归平台所有，审批绑定操作参数 Hash。

**原因：** 防止审批状态丢失和批准后参数替换。

## ADR-005：恢复采用 Reconcile First

**决策：** 断连或 Worker 崩溃后先查询 Runtime 与外部副作用状态，再恢复或重试。

**原因：** 避免重复执行非幂等操作。

## ADR-006：Audit 与 Runtime Event 分层

**决策：** Event Store 保存执行事实，Audit Store 保存治理证据，两者通过 ID 关联。

**原因：** Runtime 输出不等于审计证据，且原始输出可能包含敏感数据。

## ADR-007：Context Snapshot 固化执行输入

**决策：** 每次执行保存 Context Snapshot 和来源版本。

**原因：** 便于复现、审计和定位上下文变化。

## ADR-008：Memory Candidate 与 Memory Promotion 分离

**决策：** Agent 只能提出记忆候选；记忆提升按 Scope 和敏感级别执行验证或审批。

**原因：** 防止未经验证的推测和 Prompt Injection 成为长期记忆。

## ADR-009：Memory 与 Context 分离

**决策：** Memory 管理跨执行保留的信息；Context 管理当前执行实际注入的信息。

**原因：** 避免把长期记忆库等同于 Prompt 拼接器。

## ADR-010：高风险治理 Fail Closed

**决策：** Policy、Audit 或 Sandbox 无法满足高风险动作的强制要求时，拒绝执行。

**原因：** 不允许以系统故障或能力未知为由绕过治理。

---

# 附录 A：V1 最小接口清单

| 接口 | V1 必须 | 说明 |
|---|---|---|
| `buildExecutionSpec()` | 是 | 创建执行规格 |
| `preflight()` | 是 | 执行前治理检查 |
| `buildContextSnapshot()` | 是 | 生成上下文快照 |
| `evaluatePolicy()` | 是 | 策略决策 |
| `createApproval()` | V1.1 | 创建审批请求 |
| `resolveApproval()` | V1.1 | 审批决策 |
| `interruptExecution()` | 是 | 请求中断 |
| `cancelExecution()` | 是 | 取消执行 |
| `createCheckpoint()` | V1.1 | 创建检查点 |
| `reconcileExecution()` | V1.1 | 状态对账 |
| `recoverExecution()` | V1.1 | 恢复执行 |
| `appendAuditRecord()` | 是 | 写入审计 |
| `createMemoryCandidate()` | V1.2 | 创建记忆候选 |
| `retrieveMemories()` | V1.2 | 按权限检索记忆 |
| `promoteMemory()` | V1.2 | 记忆验证与提升 |
| `evaluateExecution()` | V1.2 | 执行质量评估 |

# 附录 B：核心错误码建议

| Error Code | 含义 | 默认处理 |
|---|---|---|
| `EXECUTION_SPEC_INVALID` | 执行规格无效 | 拒绝 |
| `PREFLIGHT_DENIED` | 执行前检查拒绝 | 拒绝 |
| `CONTEXT_ACCESS_DENIED` | 上下文无权访问 | 过滤或拒绝 |
| `CONTEXT_CONFLICT` | 上下文冲突 | 人工确认 |
| `POLICY_DENIED` | 策略拒绝 | 拒绝 |
| `POLICY_EVALUATION_FAILED` | 策略求值失败 | 高风险 Fail Closed |
| `APPROVAL_REQUIRED` | 需要审批 | 等待 |
| `APPROVAL_EXPIRED` | 审批过期 | 不执行 |
| `APPROVAL_ARGUMENT_MISMATCH` | 审批参数不匹配 | 拒绝 |
| `RUNTIME_CAPABILITY_UNSUPPORTED` | Runtime 不支持必需能力 | 改派或拒绝 |
| `INTERRUPT_NOT_EFFECTIVE` | 中断未生效 | 升级终止策略 |
| `CHECKPOINT_INVALID` | 检查点无效 | 对账或人工处理 |
| `RECOVERY_STATE_UNKNOWN` | 恢复状态未知 | NeedsAttention |
| `IDEMPOTENCY_CONFLICT` | 幂等键冲突 | 拒绝并审计 |
| `AUDIT_WRITE_FAILED` | 审计写入失败 | 高风险操作停止 |
| `MEMORY_SCOPE_DENIED` | 记忆 Scope 无权访问 | 拒绝 |
| `MEMORY_CONFLICT` | 记忆冲突 | 不自动覆盖 |
| `BUDGET_EXCEEDED` | 预算超限 | 限制或停止 |

# 附录 C：核心架构结论

Harness Governance 是 Multi-Agent Platform 的执行控制与治理中枢。它不替代 Runtime，也不承担任务编排，而是在 Agent 与 Runtime 执行期间提供统一的上下文、权限、审批、执行控制、恢复、审计和记忆治理能力。

V1 的实现重点不是一次性建设庞大的企业治理控制台，而是先建立正确的治理边界和可持久化的执行闭环：

1. Execution Spec 固化每次执行的配置；
2. Context Snapshot 固化本次执行实际使用的信息；
3. Policy Engine 决定哪些操作允许发生；
4. Approval Manager 管理需要人工授权的动作；
5. Execution Control 管理超时、中断和取消；
6. Checkpoint / Recovery 保证故障后先对账再恢复；
7. Audit Manager 保存治理证据；
8. Memory Governance 管理跨执行知识的形成与使用；
9. Evaluation / Cost Hooks 验证结果并控制资源消耗。

最终目标是：无论底层使用 Codex、Pi、Claude Code、Agno 还是未来自研 Runtime，平台都能提供一致、可解释、可审计、可恢复的企业级 Agent 执行治理能力。

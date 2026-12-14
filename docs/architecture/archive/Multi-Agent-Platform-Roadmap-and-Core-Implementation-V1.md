# Multi-Agent Platform：三阶段开发路线图与五大自研核心实现方案 V1

> 文档类型：产品技术架构与工程实施规划  
> 版本：V1.0  
> 适用范围：以 Codex Agent、Pi Agent 为首批执行引擎，后续可扩展 Claude Code Agent、Agno Agent 及自研 Runtime 的多 Agent 平台  
> 建设策略：模块化单体 + 独立 Worker + 可插拔 Runtime Adapter  
> 核心目标：建立统一的 Agent 管理、执行治理、多 Agent 编排、事件追踪和产物交付体系

---

## 1. 文档目标与建设结论

本文基于多 Agent 分层架构，给出 V1.0、V1.1、V1.2 三个阶段的开发路线，以及五大自研核心的具体实现方案。目标不是重新开发 Codex、Pi 等 Agent Runtime，而是在它们之上建设一个统一、可治理、可扩展的 Agent 平台。

### 1.1 总体建设目标

平台需要具备以下能力：

1. **多 Runtime 接入**：通过统一 Adapter 接入 Codex、Pi，后续接入 Claude Code、Agno 或自研 Runtime。
2. **统一 Agent 管理**：统一管理 Agent 定义、角色、模型配置、Skills、Tools、权限、版本和生命周期。
3. **统一执行治理**：统一管理上下文装配、工具授权、审批、执行状态、中断、超时、恢复和审计。
4. **多 Agent 协作**：支持任务拆解、Agent 路由、任务分发、并行执行、依赖管理、结果汇总和交接。
5. **完整执行追踪**：统一记录任务、Session、Turn、Runtime 事件、工具调用、审批和产物。
6. **结果可验收**：不仅记录 Agent 是否结束，还要验证交付物是否存在、格式是否正确、内容是否满足任务要求。

### 1.2 五大自研核心及其边界

| 核心 | 核心职责 | 不应该承担的职责 |
| --- | --- | --- |
| Agent Runtime Adapter | 屏蔽不同 Runtime 的接入差异，统一启动、消息、事件、中断和状态查询 | 不负责复杂任务拆解，不重新实现 Runtime 内部 Agent Loop |
| Harness Governance | 管理执行上下文、策略、审批、检查点、恢复、审计和评估钩子 | 不负责决定整个 Mission 的业务拆解策略 |
| Multi-Agent Orchestrator | 管理 Mission、Task、依赖、Agent 路由、并行、交接和结果汇总 | 不直接执行 Shell、文件编辑等 Runtime 工具操作 |
| Agent Platform | 管理 Agent 定义、能力、版本、Session、配置和生命周期 | 不直接实现 Codex/Pi 的底层执行机制 |
| Event & Artifact System | 统一事件模型、事件持久化、产物存储、版本、引用和验收证据 | 不代替业务数据库和 Workflow 状态机 |

### 1.3 三阶段建设目标

| 阶段 | 阶段定位 | 核心建设内容 | 阶段结束时的能力 |
| --- | --- | --- | --- |
| V1.0 | 多 Runtime 单任务执行底座 | Agent Registry、Definition、Codex/Pi Adapter、Session、Tools、Skills、Event、Artifact、基础权限 | 用户可以选择不同 Agent，执行任务、查看事件并获得产物 |
| V1.1 | 多 Agent 协作执行系统 | Mission、Planner、Supervisor、Router、Dispatcher、依赖管理、并行执行、审批、重试和恢复 | 一个复杂任务可以拆成多个子任务，由不同 Agent 协作完成 |
| V1.2 | 企业级 Agent 治理平台 | Context Governance、Policy、Evaluation、成本中心、审计、组织与团队、版本治理 | Agent 可以在企业组织、项目和权限约束下长期稳定运行 |

**阶段边界：** V1.0 不追求复杂自治协作；V1.1 不追求完整企业组织治理；V1.2 在前两期稳定的执行协议和数据模型上补齐治理能力。不要把三期所有能力一次性堆进首版。

---

## 2. 总体架构与关键执行链路

### 2.1 逻辑架构

```text
┌──────────────────────────────────────────────────────────────┐
│                    Application & API                         │
│  Workspace / Agent Center / Task Center / REST / SSE          │
└──────────────────────────────┬───────────────────────────────┘
                               │
┌──────────────────────────────▼───────────────────────────────┐
│                  Multi-Agent Orchestrator                     │
│ Mission / Planner / Supervisor / Router / Dispatcher          │
│ Dependency / Parallel Executor / Handoff / Aggregator         │
└──────────────────────────────┬───────────────────────────────┘
                               │
┌──────────────────────────────▼───────────────────────────────┐
│                      Agent Platform                            │
│ Registry / Definition / Version / Capability / Session        │
│ Lifecycle / Configuration / Runtime Binding                   │
└──────────────────────────────┬───────────────────────────────┘
                               │
┌──────────────────────────────▼───────────────────────────────┐
│                   Harness Governance                           │
│ Context / Policy / Approval / Execution / Recovery / Audit    │
└──────────────────────────────┬───────────────────────────────┘
                               │
┌──────────────────────────────▼───────────────────────────────┐
│                 Agent Runtime Adapter                           │
│       Codex Adapter       Pi Adapter       Future Adapters      │
└──────────────────────────────┬───────────────────────────────┘
                               │
┌──────────────────────────────▼───────────────────────────────┐
│                  External Runtime Processes                     │
│       Codex App Server       Pi SDK/RPC       Other Runtime     │
└──────────────────────────────────────────────────────────────┘

横向支撑：
- Event & Artifact System：贯穿任务、Session、Runtime、审批和交付全过程
- Database / Object Storage：保存结构化状态、事件、产物
- Queue / Workflow：异步调度、重试、延迟任务和持久化工作流
- Sandbox / Security：进程、文件系统、网络和资源隔离
- Observability：日志、指标、Trace、成本和告警
```

### 2.2 运行时与平台的责任边界

| 对象 | 归属 | 说明 |
| --- | --- | --- |
| AgentDefinition | Agent Platform | 平台自己的 Agent 配置模型 |
| RuntimeAdapter | Runtime Integration | 将平台命令映射为 Runtime 协议 |
| Runtime Thread/Session | Runtime | Runtime 自己的原生会话标识 |
| Platform AgentSession | Agent Platform | 平台统一会话记录，可关联 Runtime 原生会话 |
| Mission / Task | Orchestrator | 平台级目标和任务状态 |
| Turn / Runtime Event | Runtime + Event System | Runtime 原生概念经 Adapter 转换为平台事件 |
| Approval | Harness Governance | 平台统一审批对象 |
| Artifact | Event & Artifact System | 平台统一产物记录和版本 |
| Sandbox | Infrastructure / Harness | 提供隔离环境，执行策略由 Harness 决策 |

重要原则：

- 平台对象与 Runtime 原生对象分开保存，不要把 Codex Thread 或 Pi Session 直接当作平台 Session。
- Runtime Adapter 负责协议适配，不应将 Runtime 私有字段泄漏到 Orchestrator。
- 平台状态是业务治理状态；Runtime 状态是执行引擎状态。两者需要映射，但不能假设完全相同。
- 事件是事实记录；任务状态是根据命令和事件维护的当前状态。不能只靠前端内存保存执行状态。

### 2.3 标准执行链路

```text
User Request
    |
    v
Create Mission / Task
    |
    v
Resolve Agent Definition + Version
    |
    v
Build Execution Context
    |
    v
Check Policy / Permissions
    |
    v
Create Platform Session
    |
    v
Select Runtime Adapter
    |
    v
Start Runtime Session / Turn
    |
    +------ Runtime Events ------> Normalize Event
    |                                  |
    |                                  v
    |                            Persist Event
    |                                  |
    |                                  v
    |                            Update Projection
    |                                  |
    |                                  v
    |                              Push SSE
    |
    +------ Tool / Approval ------> Policy Decision
    |                                  |
    |                           Allow / Deny / Ask
    |                                  |
    |                           Approval Workflow
    |
    +------ Output / Files ------> Artifact Capture
                                       |
                                       v
                              Validation / Acceptance
                                       |
                                       v
                              Complete Task / Mission
```

### 2.4 必须统一的核心 ID

| ID | 含义 | 生命周期 |
| --- | --- | --- |
| mission_id | 一次用户目标或业务目标 | 整个目标任务 |
| task_id | Mission 中的一个可执行工作单元 | 一个子任务 |
| execution_id | Task 的一次执行尝试 | 一次运行/重试 |
| agent_id | Agent 定义标识 | Agent 定义生命周期 |
| agent_version_id | Agent 定义的不可变版本 | 一个配置版本 |
| session_id | 平台 Agent 会话 | 一段连续会话 |
| runtime_session_id | Runtime 原生会话 ID | Runtime 生命周期 |
| turn_id | 平台统一的一轮 Agent 交互 | 一轮执行 |
| event_id | 唯一事件 ID | 单条事件 |
| artifact_id | 产物逻辑 ID | 产物生命周期 |
| artifact_version_id | 产物版本 ID | 一次产物版本 |

建议所有核心表使用 UUID/UUIDv7 或 ULID。对外 API 可使用不可预测的 ID；事件排序使用 `occurred_at` 与单 Session 的 `sequence`，不要仅依赖客户端时间。

---

## 3. 五大自研核心的详细实现方案

## 3.1 核心一：Agent Runtime Adapter

### 3.1.1 建设目标

Runtime Adapter 的目标是建立稳定的 Runtime 接入契约，使平台可以在不修改 Orchestrator、Agent Platform 和前端的情况下增加或替换执行引擎。

Adapter 不应试图把 Codex、Pi 的内部能力强行做成完全相同，而是定义平台真正需要的最小公共能力，并允许 Runtime 声明扩展能力。

### 3.1.2 内部模块

| 模块 | 职责 | 主要输出 |
| --- | --- | --- |
| Runtime Registry | 注册 Adapter、Runtime 类型和版本 | Runtime 元数据 |
| Capability Discovery | 声明 Runtime 支持的功能 | Capability Profile |
| Runtime Launcher | 启动、连接、停止 Runtime 进程或服务 | Runtime Handle |
| Session Adapter | 创建、恢复和查询 Runtime Session | 原生 Session 映射 |
| Turn Adapter | 发送输入、开始一轮执行 | Turn Handle |
| Event Adapter | 将原生事件转为平台事件 | Normalized Event |
| Approval Adapter | 处理 Runtime 暂停、授权和继续 | Approval Interaction |
| File/Workspace Adapter | 配置工作目录、文件映射和产物扫描 | Workspace Mapping |
| Health Monitor | 心跳、进程退出、连接健康检查 | Health Status |
| Error Mapper | 归一化异常类型和可重试属性 | Runtime Error |

### 3.1.3 统一接口设计

建议使用 Python Protocol 或抽象基类定义契约。接口是平台内部契约，不代表每个 Runtime 都必须原生支持全部操作。

```python
from typing import AsyncIterator, Protocol

class RuntimeAdapter(Protocol):
    runtime_type: str

    async def get_capabilities(self) -> "RuntimeCapabilities":
        ...

    async def start_session(
        self, request: "StartSessionRequest"
    ) -> "RuntimeSession":
        ...

    async def send_turn(
        self, request: "SendTurnRequest"
    ) -> "RuntimeTurn":
        ...

    async def stream_events(
        self, runtime_session_id: str
    ) -> AsyncIterator["RuntimeEvent"]:
        ...

    async def interrupt(
        self, runtime_session_id: str
    ) -> None:
        ...

    async def resume(
        self, request: "ResumeSessionRequest"
    ) -> "RuntimeSession":
        ...

    async def get_status(
        self, runtime_session_id: str
    ) -> "RuntimeStatus":
        ...

    async def terminate(
        self, runtime_session_id: str
    ) -> None:
        ...
```

推荐将接口按能力拆分，避免一个巨大接口迫使所有 Runtime 实现无意义的方法：

- `SessionLifecycle`: start / resume / interrupt / terminate
- `TurnExecution`: send_turn / get_turn_status
- `EventStreaming`: stream_events
- `ApprovalInteraction`: respond_to_approval
- `WorkspaceBinding`: bind_workspace / collect_outputs
- `RuntimeHealth`: health_check

### 3.1.4 Capability Profile

Runtime 必须在启动前或注册时声明能力。Orchestrator 和 Harness 根据能力决定是否允许分配任务。

```json
{
  "runtime_type": "codex",
  "adapter_version": "1.0.0",
  "capabilities": {
    "stream_events": true,
    "resume_session": true,
    "interrupt": true,
    "approval_interaction": true,
    "mcp": true,
    "native_skills": true,
    "structured_output": true,
    "workspace_binding": true
  },
  "limitations": [
    "runtime-specific model configuration",
    "runtime-specific approval semantics"
  ]
}
```

能力应分为：

- `native`: Runtime 原生支持。
- `adapter_emulated`: Adapter 通过外部机制模拟。
- `unsupported`: 不支持。
- `unknown`: 尚未验证。

不要将 `unsupported` 的能力静默伪装为成功。

### 3.1.5 Codex Adapter 实现

建议将 Codex App Server 作为首选接入路径，使用 JSON-RPC 管理 Thread、Turn、事件和审批交互。

实现步骤：

1. Runtime Launcher 启动或连接 Codex App Server。
2. 完成初始化握手，读取服务端能力和版本。
3. 创建或恢复 Codex 原生 Thread。
4. 将平台的工作目录、指令、输入和允许的配置映射为 Codex 请求。
5. 监听 JSON-RPC 通知和响应。
6. 将 Thread/Turn/Item、工具调用、审批、错误和完成通知转换成平台事件。
7. 对 Runtime 原生会话 ID、Turn ID 建立映射。
8. 中断、恢复、审批响应和终止操作映射为对应 RPC。
9. 进程退出或 RPC 断开时，上报 Runtime 异常，由 Harness 决定恢复或失败。

实现注意：

- JSON-RPC 请求 ID 与平台 `event_id` 不同，不可混用。
- 处理通知重复、乱序、断连和服务端错误。
- Runtime 进程的 stdout/stderr 应独立采集，不能污染 JSON-RPC 通道。
- 不要假设每个 Codex Item 都是用户可见文本；应按事件类型转换。
- Sandbox 和审批配置应由平台策略计算后传入，不能允许用户通过普通任务输入绕过平台策略。

### 3.1.6 Pi Adapter 实现

Pi 采用 SDK 或 RPC 方式接入。优先使用稳定公开 API，避免依赖未承诺稳定的内部实现。

实现步骤：

1. 通过 Pi SDK/RPC 初始化 Agent。
2. 加载模型配置、系统指令、工具、Skills 和 Extension。
3. 创建平台 Session 与 Pi 原生 Session 的映射。
4. 发送用户消息并订阅 Agent 生命周期事件。
5. 转换 Agent Start、Message Update、Tool Call、Tool Result、Agent End、Error 等事件。
6. 实现中断、继续、Session 持久化和恢复能力；对不支持的能力明确标记。
7. 将文件变更、输出文件和工具结果登记为 Artifact 或 Event。
8. 为 Extension 设置受控白名单和执行环境。

Pi 的可扩展 Extension 不等于安全边界。Extension 应在受信任代码范围内运行；不可信第三方扩展应通过独立进程或 Sandbox 隔离。

### 3.1.7 错误模型

统一错误类型建议如下：

| 错误类型 | 是否可重试 | 处理方式 |
| --- | --- | --- |
| RuntimeUnavailable | 通常可重试 | 延迟重连或切换可用 Runtime |
| RuntimeStartupFailed | 视错误而定 | 清理进程，记录启动日志 |
| RuntimeProtocolError | 通常不可自动重试 | 标记 Adapter/协议异常 |
| RuntimeDisconnected | 可重试 | 恢复连接并核对 Runtime 状态 |
| RuntimeTimeout | 视任务策略而定 | 中断、检查状态或重试 |
| RuntimeRejected | 通常不可重试 | 返回权限或参数错误 |
| RuntimeExecutionFailed | 视错误而定 | 交给任务重试策略 |
| CapabilityUnsupported | 不可重试 | 改派支持该能力的 Runtime |

### 3.1.8 验收标准

- Codex 和 Pi 均可通过同一平台 API 启动任务。
- 前端无需识别 Runtime 原生事件格式。
- 同一 Agent Definition 可绑定不同 Runtime 配置（需满足能力和配置兼容）。
- 断开连接后能够识别 Runtime 是否仍在运行，避免重复启动造成重复执行。
- 不支持的能力会明确返回，不会静默忽略。
- Adapter 有契约测试、协议模拟测试和真实 Runtime 集成测试。

---

## 3.2 核心二：Harness Governance

### 3.2.1 建设目标

Harness 是 Agent 执行的控制环境。平台不应把所有治理逻辑塞进 Runtime Adapter，也不应假设 Runtime 自带的权限能力足以覆盖企业策略。

Harness 在每次执行前建立执行规格，在执行过程中处理策略、审批、上下文和事件，在执行结束后进行审计、恢复和评估。

### 3.2.2 模块划分

| 模块 | 主要职责 | V1 阶段 |
| --- | --- | --- |
| Execution Spec Builder | 汇总 Agent、Task、Runtime、Workspace、Policy 配置 | V1.0 |
| Context Manager | 构建系统指令、项目上下文和任务上下文 | V1.0 基础版 |
| Tool Policy | 工具调用前做权限决策 | V1.0 基础版 |
| Approval Manager | 敏感操作审批和继续执行 | V1.1 |
| Execution State Manager | 维护执行状态和状态转换 | V1.0 |
| Checkpoint Manager | 记录可恢复的执行检查点 | V1.1 |
| Recovery Manager | 处理断连、超时、重试和恢复 | V1.1 |
| Audit Manager | 记录谁在何时授权或执行了什么 | V1.0 基础记录，V1.2 完整治理 |
| Evaluation Hooks | 执行前、中、后的质量评估钩子 | V1.2 |
| Cost Hooks | 采集 Token、工具和资源成本 | V1.2 完整成本中心 |

### 3.2.3 Execution Spec

每次执行前生成不可变的执行规格快照，避免执行过程中 Agent 配置变更影响正在运行的任务。

```json
{
  "execution_id": "exec_01",
  "mission_id": "mission_01",
  "task_id": "task_01",
  "agent_id": "research_agent",
  "agent_version_id": "agent_ver_03",
  "runtime_type": "codex",
  "workspace_id": "workspace_01",
  "context_version": "ctx_12",
  "policy_version": "policy_05",
  "tool_allowlist": ["web_search", "browser", "document_writer"],
  "limits": {
    "timeout_seconds": 1800,
    "max_tool_calls": 100,
    "max_cost": 5.0
  }
}
```

执行规格应记录版本和配置摘要。密钥、访问令牌等秘密信息不得写入快照或事件日志。

### 3.2.4 Context Manager

Context Manager 负责将多层上下文装配为 Runtime 可消费的输入。

建议上下文层级：

```text
Organization Context
  └── Department Context
       └── Team Context
            └── Project Context
                 └── Agent Context
                      └── Task Context
                           └── Session History
```

上下文装配步骤：

1. 根据用户身份和资源权限确定可见范围。
2. 读取组织、团队、项目和 Agent 指令。
3. 读取任务目标、输入文件、依赖任务结果。
4. 检索相关知识和历史记忆（如果启用）。
5. 根据优先级、有效期和 Token 预算筛选。
6. 生成 Context Snapshot，记录来源、版本和摘要。
7. 通过 Adapter 转换成目标 Runtime 支持的指令、文件或消息。

优先级建议：

| 上下文类型 | 默认优先级 | 说明 |
| --- | --- | --- |
| 平台安全策略 | 最高 | 不可被用户或 Agent 指令覆盖 |
| 组织/部门强制规则 | 高 | 企业统一约束 |
| 项目规则 | 高 | 当前项目范围内的约束 |
| Agent System Instruction | 高 | Agent 角色和职责 |
| Task Instruction | 中高 | 当前任务要求 |
| 用户补充信息 | 中 | 用户明确提供的输入 |
| 检索知识 | 参考 | 作为事实材料，不应自动变成指令 |
| 历史对话摘要 | 参考 | 用于连续性，需控制时效 |

不要把所有上下文无差别拼进 Prompt。应有 Token 预算、来源追踪、敏感信息过滤和冲突处理规则。

### 3.2.5 Policy Engine

采用“平台策略决策 + Runtime 执行限制 + Sandbox 强制隔离”的三层安全模型。

```text
Tool Request
    |
    v
Policy Decision Point
    |
    +---- Deny ------> Reject Tool Request
    |
    +---- Allow -----> Runtime / Tool Gateway
    |
    +---- Ask -------> Approval Workflow
                            |
                       Approve / Reject
                            |
                            v
                      Continue / Deny
```

策略输入至少包括：

- user / actor
- agent / agent version
- mission / task / project
- tool name
- tool arguments（先做敏感字段脱敏）
- workspace
- resource scope
- risk level
- policy version

策略输出：

```json
{
  "decision": "ask",
  "reason": "该操作将修改项目外部资源",
  "policy_id": "policy_external_write",
  "approval_required": true
}
```

V1.0 先实现工具白名单、工作目录限制和高风险操作拒绝/确认的基础机制。V1.2 再扩展组织、项目、资源级 RBAC/ABAC 和策略管理界面。

### 3.2.6 Approval Manager

审批不是简单的前端弹窗，而是持久化的业务状态。

审批对象建议包含：

- approval_id
- execution_id / session_id
- requester
- action_type
- action_summary
- redacted_arguments
- risk_level
- policy_id / policy_version
- status
- approver
- decision
- decided_at
- expires_at

审批状态：

```text
Pending
  ├── Approved
  ├── Rejected
  ├── Expired
  └── Cancelled
```

审批完成后，Harness 调用对应 Adapter 的审批交互能力，或通过平台 Tool Gateway 执行受控工具。审批必须绑定具体操作摘要和参数哈希，避免批准后参数被替换。

### 3.2.7 Checkpoint 与 Recovery

不能把“重发最后一条消息”当成通用恢复方案。不同 Runtime 的 Session 恢复能力不同，外部工具也可能已经产生副作用。

检查点至少记录：

- 平台 Execution 状态
- Runtime 原生 Session/Turn 标识
- 最近确认的事件序号
- 当前任务步骤
- 已登记 Artifact
- 已完成工具调用及幂等键
- 未完成审批
- Context Snapshot 版本
- Runtime Adapter 能力和版本

恢复策略：

| 场景 | 处理策略 |
| --- | --- |
| SSE 客户端断开 | 不影响后台执行；客户端按游标重新订阅 |
| Adapter 连接断开 | 先查询 Runtime 状态，再决定重连或恢复 |
| Worker 进程退出 | Workflow/队列重新投递，使用幂等键防止重复执行 |
| Runtime 进程退出 | 根据 Runtime 能力尝试恢复；否则标记失败或新建执行尝试 |
| 工具调用超时 | 查询外部操作结果，不能盲目重放非幂等操作 |
| 审批超时 | 按策略过期、取消或重新请求 |
| Artifact 上传失败 | 对上传步骤单独重试，不必重跑整个 Agent |

### 3.2.8 验收标准

- 每次执行都有 Execution Spec 和 Context Snapshot。
- 每个工具请求在执行前经过策略检查。
- 审批状态持久化，重启后仍可继续处理。
- 客户端断线不影响后台任务。
- 对重复事件、重复队列投递和重复工具请求有幂等保护。
- 审计记录可以还原执行决策和授权过程。
- 运行时不支持恢复时，平台明确标记限制，不虚报“已恢复”。

---

## 3.3 核心三：Multi-Agent Orchestrator

### 3.3.1 建设目标

Orchestrator 负责 Mission 到 Task 的组织和调度。它决定“做什么、拆成哪些工作、由谁做、何时做、依赖什么、如何汇总”，但不负责执行具体的模型推理和工具操作。

### 3.3.2 核心模块

| 模块 | 职责 | 建议实现 |
| --- | --- | --- |
| Mission Manager | 创建和维护目标任务 | 自研领域服务 |
| Task Planner | 生成任务计划和依赖 | LLM Planner + Schema Validation |
| Supervisor | 监督任务进度、处理偏差 | Agent + 确定性状态机 |
| Agent Router | 根据能力和约束选择 Agent | 规则优先，模型辅助 |
| Dispatcher | 将 Task 投递给 Worker | Queue / Workflow |
| Dependency Manager | 管理 DAG 依赖 | 自研 DAG 模型 |
| Parallel Executor | 并行调度独立 Task | Async Worker / Workflow |
| Handoff Manager | Agent 间任务交接 | Task/Artifact/Context 引用 |
| Result Aggregator | 汇总子任务产物 | 自研聚合流程 |
| Mission Evaluator | 判断 Mission 是否满足完成条件 | 规则 + 评估 Agent + 人工验收 |

### 3.3.3 Mission、Task、Execution 的关系

```text
Mission
  ├── Task A
  │    ├── Execution Attempt 1
  │    └── Execution Attempt 2
  ├── Task B
  │    └── Execution Attempt 1
  └── Task C
       └── Execution Attempt 1
```

- Mission：用户希望达成的完整目标。
- Task：可独立分配、执行和验收的工作单元。
- Execution：Task 的一次具体执行尝试。
- Agent Session：承载某个 Agent 连续交互的会话，可与一个或多个 Execution 关联，但必须明确关联规则。

建议 V1.1 初期采用“一次 Task Execution 对应一个主要 Agent Session”的简化规则；需要跨任务复用 Session 时，必须显式建立关联和上下文边界。

### 3.3.4 Planner 的实现方式

Planner 不应只输出自然语言计划，而应输出结构化、可校验的 Task DAG。

```json
{
  "mission_id": "mission_01",
  "goal": "完成某公司的产品和竞争格局调研",
  "tasks": [
    {
      "task_key": "company_research",
      "title": "公司背景研究",
      "required_capabilities": ["web_research", "reporting"],
      "depends_on": [],
      "output_schema": "CompanyProfile"
    },
    {
      "task_key": "product_research",
      "title": "产品研究",
      "required_capabilities": ["product_analysis"],
      "depends_on": [],
      "output_schema": "ProductAnalysis"
    },
    {
      "task_key": "competitor_research",
      "title": "竞争对手研究",
      "required_capabilities": ["market_research"],
      "depends_on": [],
      "output_schema": "CompetitorAnalysis"
    },
    {
      "task_key": "final_report",
      "title": "整合调研报告",
      "required_capabilities": ["report_writing"],
      "depends_on": [
        "company_research",
        "product_research",
        "competitor_research"
      ],
      "output_schema": "ResearchReport"
    }
  ]
}
```

Planner 输出必须经过校验：

1. Task 数量、深度和总预算是否在限制内。
2. `task_key` 是否唯一。
3. 依赖是否存在。
4. DAG 是否有环。
5. 每个 Task 是否有明确目标、输入、输出和验收条件。
6. 是否存在可匹配的 Agent Capability。
7. 是否涉及超出用户授权范围的操作。
8. 是否需要用户补充信息或审批。

不合法计划应要求 Planner 修正或转人工确认，不能直接执行。

### 3.3.5 Agent Router

路由分两步：

**第一步：硬约束过滤**

- Agent 是否启用。
- Agent 是否具备所需 Capability。
- Runtime 是否健康。
- Runtime 是否支持所需能力。
- 用户是否有权使用该 Agent。
- 项目策略是否允许。
- 预算和并发额度是否满足。

**第二步：软评分排序**

可考虑任务类型匹配度、Agent 质量历史、响应时延、成本、负载和用户偏好。

建议先使用规则和加权评分，不要首版就用另一个 LLM 选择 Agent。路由结果必须记录候选 Agent、评分依据和最终选择，便于审计。

### 3.3.6 Dispatcher 与并行执行

Dispatcher 将已满足依赖条件的 Task 放入执行队列。

建议 Task 状态：

```text
Draft
  -> Ready
  -> Queued
  -> Running
  -> WaitingApproval
  -> Succeeded / Failed / Cancelled / Blocked
```

任务依赖规则：

- `depends_on` 中所有依赖成功，Task 才进入 Ready。
- 依赖失败时，根据策略将下游 Task 标记 Blocked，或触发上游重试。
- 同一 Mission 的并发数受限。
- 不同 Mission 的并发数受用户、项目和系统配额控制。
- 取消 Mission 时，应停止尚未执行的 Task，并按策略中断正在执行的 Task。

### 3.3.7 Supervisor 的职责边界

Supervisor 可以：

- 观察 Mission 和 Task 状态。
- 识别失败、阻塞和结果缺失。
- 请求 Planner 重新规划。
- 选择重试、改派或请求人工介入。
- 检查最终交付物是否满足目标。

Supervisor 不应：

- 直接修改数据库中的任务状态绕过状态机。
- 绕过 Policy 或 Approval 直接调用工具。
- 无限递归拆分任务。
- 无限重试失败任务。
- 将“子 Agent 回复完成”直接认定为 Mission 完成。

### 3.3.8 Workflow Engine 的使用边界

Temporal 可承担长时间运行流程、持久化调度、重试、定时器和恢复。Orchestrator 仍然负责领域对象、任务计划和业务规则。

推荐边界：

- Orchestrator：定义 Mission/Task 领域模型和调度决策。
- Workflow Engine：持久化执行流程和异步步骤。
- Worker：执行具体活动，例如启动 Runtime、收集产物、执行评估。
- Runtime Adapter：与 Codex/Pi 通信。

不要让 Workflow Engine 和业务数据库分别维护两套互相冲突的 Task 真相。需要定义唯一的领域状态来源，以及 Workflow 状态与领域状态的同步策略。

### 3.3.9 验收标准

- 可以创建 Mission 并生成合法 Task DAG。
- 独立 Task 可以并行执行，依赖 Task 能正确等待。
- Agent 路由有可解释的选择依据。
- Task 失败可按策略重试、改派或阻塞下游。
- Supervisor 不会绕过 Policy、Approval 和状态机。
- Mission 完成必须通过产物和验收条件判断。
- 任务计划、路由决策、状态变化均可追踪。

---

## 3.4 核心四：Agent Platform

### 3.4.1 建设目标

Agent Platform 是 Agent 的注册、配置和生命周期管理中心。平台定义 Agent 是谁、负责什么、具备哪些能力、使用哪个 Runtime、允许使用哪些模型和工具。

### 3.4.2 核心模块

| 模块 | 职责 | 主要数据 |
| --- | --- | --- |
| Agent Registry | Agent 注册、查询、启停 | Agent |
| Agent Definition | 角色、指令、默认配置 | AgentDefinition |
| Agent Profile | 名称、描述、头像、职责 | AgentProfile |
| Agent Version | 不可变配置版本 | AgentVersion |
| Capability Registry | Agent 能力声明和检索 | Capability |
| Runtime Binding | Agent 与 Runtime/Adapter 绑定 | RuntimeBinding |
| Model Binding | 模型 Provider 和模型配置引用 | ModelBinding |
| Skill Binding | Agent 使用的 Skills | AgentSkill |
| Tool Binding | Agent 可用 Tools | AgentTool |
| Session Manager | 平台 Session 生命周期 | AgentSession |
| Lifecycle Manager | Draft/Active/Disabled/Archived | LifecycleState |

### 3.4.3 Agent Definition 设计

平台应有自己的规范化 Agent Definition，不应直接把 Codex 配置文件或 Pi 配置文件当作唯一数据源。

建议字段：

```yaml
api_version: platform/v1
kind: AgentDefinition

metadata:
  id: company_researcher
  name: Company Researcher
  description: Researches companies and products
  version: 1.0.0
  tags:
    - research

spec:
  runtime:
    type: codex
    adapter: codex
    required_capabilities:
      - stream_events
      - workspace_binding

  model:
    profile_ref: research-model

  instructions:
    system_prompt_ref: prompts/company-researcher.md

  capabilities:
    - web_research
    - company_analysis
    - report_writing

  skills:
    - company-research
    - competitor-analysis

  tools:
    allow:
      - web_search
      - browser
      - document_writer

  context:
    sources:
      - project
      - knowledge

  execution:
    timeout_seconds: 1800
    max_retries: 2
    max_parallel_tasks: 3

  governance:
    approval_profile: standard
    policy_profile: research-default
```

### 3.4.4 版本管理原则

- Agent Definition 发布后形成不可变版本。
- 运行中的 Execution 固定引用 `agent_version_id`。
- 修改 Agent 配置产生新版本，不覆盖历史版本。
- 支持 Draft、Published、Deprecated、Archived。
- 回滚通过重新激活旧版本完成，不修改旧版本内容。
- 版本记录应保存配置快照、变更说明、创建者和发布时间。

### 3.4.5 Session 管理

平台 Session 不等于 Runtime Session。平台 Session 至少保存：

- session_id
- agent_id
- agent_version_id
- owner_id
- project_id
- workspace_id
- runtime_type
- runtime_session_id
- status
- created_at / last_active_at
- context_snapshot_id
- metadata

Session 状态建议：

```text
Created -> Active -> Idle
              |       |
              v       v
          Interrupted
              |
              v
          Completed / Failed / Archived
```

Session 是否可恢复由 Adapter Capability 决定，平台状态机负责表达恢复结果。

### 3.4.6 验收标准

- 可以创建、编辑、发布、停用 Agent。
- Agent 可以绑定 Codex 或 Pi Runtime。
- Agent 可声明 Capability、Skills、Tools 和权限配置。
- 已运行任务不受新版本发布影响。
- Session 可以关联平台任务和 Runtime 原生会话。
- Agent 的启停、版本发布和权限变更有审计记录。

---

## 3.5 核心五：Event & Artifact System

### 3.5.1 建设目标

Event & Artifact System 是整个平台的执行事实和交付物基础设施。

Event 回答“发生了什么”；Artifact 回答“产生了什么”。二者需要关联，但不能混为一张表。

### 3.5.2 Event System

核心能力：

- 接收 Runtime 原生事件。
- 归一化事件类型和数据结构。
- 为事件分配唯一 ID 和 Session 内序号。
- 持久化事件。
- 更新任务、Session 和执行状态投影。
- 向前端推送 SSE。
- 支持断线续传和历史回放。
- 支持审计、评估和成本分析订阅。

统一事件结构：

```json
{
  "event_id": "evt_01",
  "event_version": 1,
  "event_type": "tool.started",
  "source": "runtime.codex",
  "mission_id": "mission_01",
  "task_id": "task_01",
  "execution_id": "exec_01",
  "session_id": "session_01",
  "turn_id": "turn_01",
  "sequence": 18,
  "occurred_at": "2026-12-03T10:00:00Z",
  "received_at": "2026-12-03T10:00:01Z",
  "payload": {
    "tool_name": "web_search",
    "call_id": "call_01"
  },
  "correlation_id": "corr_01",
  "causation_id": "evt_17"
}
```

建议事件类型：

| 分类 | 事件 |
| --- | --- |
| Mission | mission.created、mission.started、mission.completed、mission.failed |
| Task | task.created、task.queued、task.started、task.succeeded、task.failed、task.blocked |
| Session | session.created、session.started、session.interrupted、session.ended |
| Turn | turn.started、turn.completed、turn.failed |
| Message | message.started、message.delta、message.completed |
| Tool | tool.requested、tool.started、tool.completed、tool.failed |
| Approval | approval.requested、approval.approved、approval.rejected、approval.expired |
| Artifact | artifact.created、artifact.updated、artifact.validated |
| Runtime | runtime.connected、runtime.disconnected、runtime.error |
| Governance | policy.allowed、policy.denied、policy.escalated |
| Evaluation | evaluation.started、evaluation.completed、evaluation.failed |

事件设计原则：

1. 事件一旦持久化，不应原地修改；修正通过新事件表达。
2. 事件消费者必须幂等。
3. 对同一 Session 保证可用于回放的稳定顺序。
4. 事件 payload 需要版本号。
5. 事件日志应脱敏，不保存密钥、令牌和不必要的敏感参数。
6. SSE 断线续传使用事件游标，不以客户端时间作为游标。
7. 对高频文本增量事件设置合并/采样策略，避免数据库和前端被 token delta 淹没。

### 3.5.3 Artifact System

Artifact 是 Agent 的正式交付物，例如 Markdown 报告、代码补丁、图片、表格、数据文件和结构化 JSON。

建议采用元数据在 PostgreSQL、文件内容在对象存储的方式。

Artifact 元数据：

- artifact_id
- artifact_version_id
- mission_id
- task_id
- execution_id
- session_id
- name
- media_type
- storage_uri
- size_bytes
- checksum
- created_by_agent_id
- version_number
- status
- validation_result
- created_at

Artifact 状态：

```text
Discovered -> Uploaded -> Validating -> Valid
                                  └──> Invalid
Valid -> Superseded / Archived
```

Artifact 来源包括：

- Runtime 输出目录扫描。
- Tool 返回文件。
- Agent 显式声明的文件。
- 平台生成的报告和汇总文件。

不要仅依赖 Agent 自己声称“生成了报告”。平台需要检查文件是否真实存在、是否可读取、大小和格式是否合理，并计算 checksum。

### 3.5.4 Artifact 验收

验收可以分层：

| 验收层 | 检查内容 | 示例 |
| --- | --- | --- |
| 文件层 | 文件存在、可读取、大小合理 | PDF 文件可打开 |
| 格式层 | MIME、扩展名、Schema | JSON 符合 Schema |
| 结构层 | 必需章节、字段、表格 | 报告包含竞品分析 |
| 内容层 | 事实、引用、完整性 | 关键结论有来源 |
| 业务层 | 是否满足用户目标 | 报告覆盖指定产品和市场 |

### 3.5.5 Event 与 Artifact 的关系

- Artifact 创建、更新、验证都应产生事件。
- Event 可以引用 Artifact，但不应把大文件二进制内容塞进事件表。
- Artifact 版本不可覆盖；新内容创建新版本。
- 最终 Mission 应保存交付物清单和验收结果。
- 产物必须保留来源链路：由哪个 Task、Execution、Agent 和工具产生。

### 3.5.6 验收标准

- Codex/Pi 事件统一转换为平台事件。
- 事件可持久化、按游标查询和 SSE 推送。
- 断线重连后不会漏掉已持久化事件。
- Artifact 可上传、下载、版本化和校验。
- 任务结果能关联对应 Artifact 和来源事件。
- 高频事件有容量控制、归档和保留策略。

---

## 4. 三阶段开发路线图

## 4.1 V1.0：多 Runtime 单任务执行底座

### 阶段目标

先打通“创建 Agent → 选择 Runtime → 创建 Session → 执行任务 → 接收事件 → 生成产物”的完整闭环。

V1.0 的重点不是复杂多 Agent，而是建立可靠、可扩展的执行底座。没有统一 Session、事件、产物和 Adapter 契约，后续多 Agent 协作会放大基础问题。

### 4.1.1 建设范围

| 模块 | 建设内容 | 优先级 |
| --- | --- | --- |
| Agent Registry | Agent 注册、列表、详情、启停 | P0 |
| Agent Definition | 统一 Agent 配置模型 | P0 |
| Agent Version | 基础版本快照 | P0 |
| Runtime Registry | Codex/Pi Adapter 注册 | P0 |
| Codex Adapter | 启动、Session、Turn、事件、中断 | P0 |
| Pi Adapter | 启动、Session、Turn、事件、中断 | P0 |
| Session Manager | 平台 Session 和 Runtime Session 映射 | P0 |
| Execution Manager | 单任务执行状态机 | P0 |
| Tool Registry | 工具元数据和基础授权 | P0 |
| Skill Registry | Skill 注册、读取、绑定 | P0 |
| Context Manager | Agent/Task 基础上下文装配 | P1 |
| Event System | 统一事件、持久化、SSE | P0 |
| Artifact System | 文件登记、上传、下载、版本基础能力 | P0 |
| Workspace/Sandbox | 工作目录隔离、基本资源限制 | P0 |
| Observability | 结构化日志、执行耗时、错误记录 | P1 |

### 4.1.2 V1.0 功能清单

**Agent 管理**

- 创建 Agent。
- 编辑 Agent 基础信息。
- 配置 Runtime 类型。
- 绑定 Skills 和 Tools。
- 配置模型 Profile 引用。
- 发布 Agent 版本。
- 启用/停用 Agent。

**执行管理**

- 用户选择 Agent 并提交任务。
- 创建 Task、Execution 和 Session。
- 创建独立 Workspace。
- 通过 Adapter 启动 Codex 或 Pi。
- 实时接收事件并更新执行状态。
- 支持停止和中断。
- 记录执行错误和运行日志。

**能力管理**

- Skill 元数据、文件包、版本和绑定。
- Tool 元数据、参数 Schema 和基础权限。
- MCP Server 连接配置的基础管理。
- 工具调用事件和结果记录。

**产物管理**

- 扫描 Workspace 输出。
- 登记 Artifact 元数据。
- 上传到对象存储。
- 查看、下载产物。
- 记录 Artifact 与 Task/Execution 的关系。

### 4.1.3 V1.0 建议暂缓

- 自主多 Agent 拆解和动态协作。
- 复杂 Agent 组织架构。
- 跨部门上下文继承。
- 完整 RBAC/ABAC 策略控制台。
- 自动自我改进和自动发布 Agent。
- 复杂评估平台。
- 多租户计费体系。

### 4.1.4 V1.0 开发顺序

| 迭代 | 主要工作 | 交付结果 |
| --- | --- | --- |
| Sprint 0 | 项目骨架、数据库、配置、日志、基础 CI | 可运行工程骨架 |
| Sprint 1 | Agent Definition、Registry、Version、API | 可以管理 Agent |
| Sprint 2 | Runtime Adapter 契约、Codex Adapter | Codex 可执行任务 |
| Sprint 3 | Pi Adapter、Session、Execution 状态机 | Pi 可执行任务 |
| Sprint 4 | Event Normalizer、Event Store、SSE | 前端实时看到执行事件 |
| Sprint 5 | Tool/Skill Registry、基础 Context 和 Policy | Agent 能使用受控能力 |
| Sprint 6 | Artifact、Workspace、Sandbox 基础能力 | 产物可追踪和下载 |
| Sprint 7 | 集成测试、异常处理、文档和验收 | V1.0 可交付版本 |

Sprint 仅为建议切分，实际周期应根据 Runtime 协议调研、团队规模和测试环境调整。

### 4.1.5 V1.0 端到端验收用例

1. 创建一个 Research Agent，绑定 Codex。
2. 创建一个 Product Agent，绑定 Pi。
3. 用户分别提交独立任务。
4. 两个 Runtime 都能启动并持续推送事件。
5. 前端展示统一的消息、工具调用、执行状态和错误。
6. 两个 Agent 均能生成文件并登记为 Artifact。
7. 用户可以中断任务。
8. Runtime 断连后平台能识别异常状态。
9. 所有任务、Session、Event、Artifact 之间的关联完整。
10. 更换 Runtime 不需要修改前端和业务 API。

### 4.1.6 V1.0 出口标准

- Codex/Pi Adapter 契约测试通过。
- 单任务执行成功率达到项目设定阈值。
- 事件不丢失或具备可检测、可恢复机制。
- Artifact 来源可追踪。
- 工作目录隔离和基础权限有效。
- 所有运行中的任务引用不可变 Agent Version。
- 关键错误有结构化日志和可定位的执行 ID。

---

## 4.2 V1.1：多 Agent 协作执行系统

### 阶段目标

在 V1.0 的单 Agent 执行能力之上，建设 Mission、Task DAG、Supervisor、Planner、Router 和 Dispatcher，使多个 Agent 能够共同完成一个复杂目标。

### 4.2.1 建设范围

| 模块 | 建设内容 | 优先级 |
| --- | --- | --- |
| Mission Manager | Mission 创建、状态、取消和完成 | P0 |
| Task Manager | 子任务、依赖、优先级和验收条件 | P0 |
| Planner | 结构化任务计划生成和校验 | P0 |
| Supervisor | 进度监控、失败处理和重新规划 | P1 |
| Agent Router | Capability 匹配和 Agent 选择 | P0 |
| Dispatcher | 队列投递和任务调度 | P0 |
| Dependency Manager | DAG、依赖就绪和阻塞传播 | P0 |
| Parallel Executor | 并发执行和配额限制 | P0 |
| Handoff Manager | Agent 任务交接和上下文传递 | P1 |
| Result Aggregator | 多产物汇总 | P0 |
| Approval Manager | 人工审批流程 | P0 |
| Checkpoint/Recovery | 断连恢复、重试、幂等 | P0 |
| Workflow Engine | 长流程持久化执行 | P1 |
| Mission Evaluation | Mission 完成条件验证 | P1 |

### 4.2.2 V1.1 任务执行流程

```text
用户提交目标
    |
    v
创建 Mission
    |
    v
Planner 生成 Task DAG
    |
    v
Schema + DAG + Policy 校验
    |
    v
用户确认计划（按需）
    |
    v
Agent Router 选择 Agent
    |
    v
Dispatcher 投递 Ready Tasks
    |
    +--------------------+
    |                    |
    v                    v
Research Agent       Product Agent
    |                    |
    v                    v
Codex Runtime         Pi Runtime
    |                    |
    +---------+----------+
              |
              v
       Event / Artifact
              |
              v
       Dependency Manager
              |
              v
       Final Report Task
              |
              v
       Review / Evaluation
              |
              v
       Mission Completed
```

### 4.2.3 必须建设的状态机

Mission 状态：

```text
Draft -> Planning -> Ready -> Running
                            |
                            +-> WaitingApproval
                            |
                            +-> Completed
                            +-> Failed
                            +-> Cancelled
                            +-> NeedsAttention
```

Task 状态：

```text
Draft -> Ready -> Queued -> Running
                              |
                 +------------+-------------+
                 |            |             |
                 v            v             v
           WaitingApproval  Succeeded     Failed
                 |                          |
                 v                          v
             Running                 Retry / Blocked
```

Execution 状态：

```text
Created -> Starting -> Running -> Finalizing -> Succeeded
                         |             |
                         v             v
                    Interrupted      Failed
                         |
                         v
                    Recovering
                         |
                         v
                  Running / Failed
```

状态转换必须通过领域服务执行，不能由 API Handler、Agent 或前端任意写状态。

### 4.2.4 Planner 与 Supervisor 的分工

| 维度 | Planner | Supervisor |
| --- | --- | --- |
| 主要职责 | 生成初始计划或修订计划 | 监督计划执行 |
| 输入 | 用户目标、约束、能力目录 | Mission 状态、Task 结果、异常 |
| 输出 | Task DAG | 重试、改派、重规划、人工介入建议 |
| 执行时机 | Mission 开始、需要重规划时 | Mission 执行期间 |
| 约束 | 计划必须通过 Schema/DAG/Policy 校验 | 所有操作必须经过状态机和策略检查 |

### 4.2.5 审批与恢复

V1.1 至少支持：

- 工具调用触发审批。
- 用户批准、拒绝和超时。
- 审批后继续 Runtime 执行。
- Task 失败自动重试。
- 重试次数、退避时间和错误类型可配置。
- Worker 重启后恢复未完成任务。
- Mission 取消时传播取消信号。
- 防止重复投递造成重复执行。
- 对非幂等工具调用提供幂等键或人工确认。

### 4.2.6 V1.1 端到端验收用例

以“公司产品与竞争格局调研”为例：

1. 用户创建一个 Mission。
2. Planner 生成公司、产品、竞品三个并行 Task，以及一个依赖它们的报告 Task。
3. Router 根据 Capability 选择 Codex/Pi Agent。
4. Dispatcher 并行执行三个 Task。
5. 前端实时展示各 Task 的独立状态和事件。
6. 某个 Task 触发审批时，Mission 进入可表达等待状态，其他无依赖 Task 可继续。
7. 某个 Task 失败时，根据策略重试或改派。
8. 三个研究 Task 成功后，报告 Task 自动进入 Ready。
9. Aggregator 汇总产物，Review 验证完整性。
10. Mission 完成并交付最终报告及子产物。

### 4.2.7 V1.1 出口标准

- DAG 依赖和并行调度正确。
- 同一 Task 不会因重复消息被无保护地执行多次。
- 重试有次数上限和错误分类。
- 审批可跨 Worker 重启保持状态。
- Mission 取消能够传播到 Task 和 Runtime。
- Mission 完成依赖验收条件，而非只看 Agent 文本回复。
- 调度过程可观测、可审计。

---

## 4.3 V1.2：企业级 Agent 治理平台

### 阶段目标

在稳定的多 Agent 执行系统之上，补齐企业上下文、组织权限、质量评估、成本治理、版本治理和审计能力，使 Agent 可以进入真实业务流程。

### 4.3.1 建设范围

| 模块 | 建设内容 | 优先级 |
| --- | --- | --- |
| Organization | 组织、部门、团队和成员 | P0 |
| Project Governance | 项目成员、项目权限和资源范围 | P0 |
| Context Governance | 多层上下文、优先级、版本和来源 | P0 |
| RBAC/ABAC | 角色、资源、动作和属性策略 | P0 |
| Policy Center | 策略编辑、版本、测试和发布 | P0 |
| Evaluation Center | 数据集、评估器、评分和报告 | P0 |
| Cost Center | 模型、工具、Runtime、任务成本 | P0 |
| Audit Center | 用户、Agent、工具、审批和配置审计 | P0 |
| Agent Version Governance | 发布、回滚、灰度和兼容性 | P1 |
| Skill Governance | Skill 版本、审核、来源和权限 | P1 |
| Observability | Trace、指标、告警和运行看板 | P0 |
| Quota Management | 用户、项目、Agent 并发和预算配额 | P1 |
| Knowledge Governance | 知识源权限、索引和版本 | P1 |

### 4.3.2 Context Governance

上下文治理不是把所有组织文档拼到 Prompt，而是管理上下文的来源、权限、版本、优先级和适用范围。

建议上下文对象：

| 对象 | 作用域 | 典型内容 |
| --- | --- | --- |
| Organization Context | 企业 | 公司制度、安全规范、通用术语 |
| Department Context | 部门 | 部门目标、流程、业务口径 |
| Team Context | 团队 | 团队约定、协作方式 |
| Project Context | 项目 | 项目目标、需求、文件和决策 |
| Agent Context | Agent | 角色、职责、专业指令 |
| Task Context | 单个任务 | 目标、输入、约束和依赖结果 |
| Session Memory | 会话 | 连续交互摘要和用户补充 |

每个 Context Item 应记录：

- source_id / source_type
- scope_type / scope_id
- version
- owner
- access_policy
- priority
- effective_from / effective_until
- sensitivity
- content_ref
- checksum

### 4.3.3 Evaluation Center

评估分为四类：

1. **Runtime/工具评估**：工具成功率、超时率、错误率。
2. **Task 评估**：完成度、格式正确性、事实依据和约束遵循。
3. **Agent 评估**：不同 Agent 版本在标准数据集上的表现。
4. **Mission 评估**：最终目标是否达成、产物是否完整、业务验收是否通过。

评估器类型：

- Rule-based Evaluator：确定性规则。
- Schema Validator：结构校验。
- Code/Test Evaluator：代码、文件或数据测试。
- Model-based Evaluator：模型辅助评价。
- Human Evaluator：人工验收。

关键原则：高风险或高价值业务结果不能只依赖 LLM-as-a-Judge；应结合规则、证据和人工验收。

### 4.3.4 Cost Center

成本按多维度归集：

- Organization / Department / Team
- User / Project
- Mission / Task / Execution
- Agent / Agent Version
- Runtime / Model Provider / Model
- Tool / MCP Server

成本数据来源：

- Provider 返回的 Token 使用量。
- Runtime 提供的用量信息。
- Tool Gateway 调用计量。
- Sandbox CPU、内存、执行时长。
- 外部 API 账单或业务计量。

成本归集需要记录数据来源和可信度。Runtime 未提供精确 Token 数据时，应标记为估算值，不得伪装为精确账单。

### 4.3.5 权限治理

V1.2 建议形成：

- RBAC：用户在组织、项目中的角色。
- ABAC：根据资源、动作、环境、风险和属性决策。
- Agent Identity：Agent 以独立主体执行，不能简单继承创建者全部权限。
- Delegation：用户授权 Agent 在指定范围和期限内代办。
- Tool Scope：工具按资源范围授权。
- Secret Management：密钥引用和轮换。
- Audit：策略决策、审批和执行证据。

### 4.3.6 V1.2 出口标准

- 上下文有来源、版本和访问权限。
- Agent 执行权限可按用户、项目、Agent 和工具控制。
- Agent 版本发布、回滚和运行中版本固定有效。
- Task/Mission 有可重复执行的评估机制。
- 成本可以按组织、项目、Agent 和任务归集。
- 高风险操作有审批和审计链路。
- 关键业务执行具备可追溯、可解释和可验收证据。

---

## 5. 三阶段模块交付矩阵

| 核心自研模块 | V1.0 | V1.1 | V1.2 |
| --- | --- | --- | --- |
| Runtime Adapter | Codex/Pi 基础接入、Session、事件、中断 | 恢复、并发、错误策略、能力路由 | 版本兼容、健康治理、运行策略 |
| Harness Governance | 基础 Context、工具白名单、执行状态 | Approval、Checkpoint、Recovery、幂等 | Context Governance、Policy Center、Audit、Evaluation |
| Multi-Agent Orchestrator | 单 Task 执行接口和状态基础 | Mission、Planner、Supervisor、Router、DAG、Dispatcher | 组织级调度、配额、策略约束、质量反馈 |
| Agent Platform | Registry、Definition、Version、Session | Capability 路由、Agent 协作配置 | 组织、团队、发布治理、权限和生命周期治理 |
| Event & Artifact | Event Store、SSE、Artifact 基础管理 | Mission/Task 事件、聚合产物、验收 | 审计事件、评估证据、成本数据、保留策略 |

---

## 6. 数据模型与数据库设计建议

V1 建议使用 PostgreSQL 作为核心业务数据库，Redis 用于短期缓存、锁和队列辅助，S3/MinIO 存放文件产物。不要一开始就引入多个数据库分别保存 Agent、任务、事件和工作流状态。

### 6.1 核心实体

| 实体 | 关键字段 | 说明 |
| --- | --- | --- |
| agents | id、name、status、current_version_id | Agent 主记录 |
| agent_versions | id、agent_id、version、definition_json、published_at | 不可变配置版本 |
| runtime_adapters | id、runtime_type、adapter_version、status | Adapter 注册 |
| runtime_capabilities | adapter_id、capability、support_level | Runtime 能力 |
| agent_sessions | id、agent_id、agent_version_id、runtime_type、runtime_session_id、status | 平台 Session |
| missions | id、title、goal、owner_id、status | 用户目标 |
| tasks | id、mission_id、task_key、assignee_agent_id、status、depends_on | 子任务 |
| executions | id、task_id、attempt、session_id、status、started_at、ended_at | 执行尝试 |
| execution_specs | id、execution_id、spec_json、policy_version、context_version | 执行配置快照 |
| events | id、event_type、session_id、sequence、payload_json、occurred_at | 统一事件 |
| artifacts | id、mission_id、task_id、name、media_type、status | 产物逻辑对象 |
| artifact_versions | id、artifact_id、storage_uri、checksum、size_bytes | 产物版本 |
| skills | id、name、version、package_uri、status | Skill 注册 |
| tools | id、name、input_schema、risk_level、status | Tool 注册 |
| approvals | id、execution_id、action_hash、status、approver_id、decision | 审批 |
| context_snapshots | id、scope_type、scope_id、version、snapshot_json | 上下文快照 |
| policies | id、name、version、policy_json、status | 策略版本 |
| evaluations | id、target_type、target_id、evaluator_type、score、result_json | 评估结果 |
| usage_records | id、execution_id、provider、model、input_tokens、output_tokens、cost | 用量记录 |
| audit_logs | id、actor_type、actor_id、action、resource、result、created_at | 审计记录 |

### 6.2 关键关系

```text
Agent 1 --- N AgentVersion
Agent 1 --- N AgentSession
AgentVersion 1 --- N AgentSession

Mission 1 --- N Task
Task 1 --- N Execution
Execution 1 --- N Event
Execution 1 --- N Artifact
Execution 1 --- N Approval

Artifact 1 --- N ArtifactVersion
Execution 1 --- N UsageRecord
Execution N --- 1 AgentSession
```

### 6.3 数据库设计原则

1. 所有业务表使用统一主键策略和创建/更新时间字段。
2. 对 Agent Version、Execution Spec、Context Snapshot、Policy Version 保留不可变快照。
3. `events` 按查询模式建立索引，初期可使用 PostgreSQL 分区；数据量增长后再按时间或租户/组织维度规划分区。
4. 事件 payload 使用 JSONB，但高频过滤字段应提升为列或建立合适索引。
5. Artifact 二进制内容不放 PostgreSQL。
6. 对外部副作用操作使用幂等键。
7. 删除 Agent 时采用停用/归档，不破坏历史执行记录。
8. 任务、事件和产物需要定义保留期、归档和清理策略。
9. 敏感字段加密或只保存 Secret Reference。
10. 不要让 Runtime 原生 Session ID 成为平台主键。

---

## 7. 核心 API 规划

以下为建议的领域 API，具体路径可根据 REST 规范调整。

### 7.1 Agent API

| 方法 | 路径 | 功能 |
| --- | --- | --- |
| POST | `/api/v1/agents` | 创建 Agent |
| GET | `/api/v1/agents` | Agent 列表 |
| GET | `/api/v1/agents/{agent_id}` | Agent 详情 |
| PATCH | `/api/v1/agents/{agent_id}` | 更新 Draft 配置 |
| POST | `/api/v1/agents/{agent_id}/publish` | 发布版本 |
| POST | `/api/v1/agents/{agent_id}/disable` | 停用 Agent |
| GET | `/api/v1/agents/{agent_id}/versions` | 版本列表 |
| GET | `/api/v1/runtimes` | Runtime 类型和能力列表 |

### 7.2 Session 与执行 API

| 方法 | 路径 | 功能 |
| --- | --- | --- |
| POST | `/api/v1/sessions` | 创建 Session |
| GET | `/api/v1/sessions/{session_id}` | Session 详情 |
| POST | `/api/v1/sessions/{session_id}/messages` | 发送消息 |
| POST | `/api/v1/sessions/{session_id}/interrupt` | 中断执行 |
| POST | `/api/v1/sessions/{session_id}/resume` | 恢复执行 |
| GET | `/api/v1/sessions/{session_id}/events` | 查询事件 |
| GET | `/api/v1/sessions/{session_id}/events/stream` | SSE 事件流 |
| GET | `/api/v1/executions/{execution_id}` | Execution 详情 |

### 7.3 Mission 与 Task API

| 方法 | 路径 | 功能 |
| --- | --- | --- |
| POST | `/api/v1/missions` | 创建 Mission |
| GET | `/api/v1/missions/{mission_id}` | Mission 详情 |
| POST | `/api/v1/missions/{mission_id}/plan` | 生成计划 |
| POST | `/api/v1/missions/{mission_id}/confirm-plan` | 确认计划 |
| POST | `/api/v1/missions/{mission_id}/start` | 启动 Mission |
| POST | `/api/v1/missions/{mission_id}/cancel` | 取消 Mission |
| GET | `/api/v1/missions/{mission_id}/tasks` | Task 列表 |
| GET | `/api/v1/tasks/{task_id}` | Task 详情 |
| POST | `/api/v1/tasks/{task_id}/retry` | 重试 Task |
| POST | `/api/v1/tasks/{task_id}/reassign` | 改派 Task |

### 7.4 Approval 与 Artifact API

| 方法 | 路径 | 功能 |
| --- | --- | --- |
| GET | `/api/v1/approvals` | 待审批列表 |
| POST | `/api/v1/approvals/{approval_id}/approve` | 批准 |
| POST | `/api/v1/approvals/{approval_id}/reject` | 拒绝 |
| GET | `/api/v1/artifacts/{artifact_id}` | 产物详情 |
| GET | `/api/v1/artifacts/{artifact_id}/versions` | 产物版本 |
| GET | `/api/v1/artifacts/{artifact_id}/download` | 获取下载地址 |

API 要求：

- 所有写操作校验调用者身份和资源权限。
- 创建任务、启动 Mission、审批等操作支持幂等键。
- 长时间运行的操作返回资源 ID，不阻塞 HTTP 请求直到执行完成。
- SSE 支持 `Last-Event-ID` 或等价游标恢复。
- 错误返回稳定的错误码、可读信息和 correlation_id。
- API 不暴露 Runtime 私有协议作为公共业务契约。

---

## 8. 技术选型与实现边界

### 8.1 推荐技术栈

| 领域 | 推荐 | 说明 |
| --- | --- | --- |
| Backend | Python + FastAPI + Pydantic | API、领域服务和异步接口 |
| ORM / Migration | SQLAlchemy 2 + Alembic | 数据访问和迁移 |
| Database | PostgreSQL | 核心业务数据、事件和 JSONB |
| Cache | Redis | 缓存、锁、短期状态 |
| Queue | Redis Streams / 可靠任务队列 | 初期异步任务 |
| Workflow | Temporal（V1.1 按需引入） | 长流程、重试和恢复 |
| Object Storage | S3 / MinIO | Artifact |
| Runtime | Codex App Server、Pi SDK/RPC | 首批执行引擎 |
| Tool Protocol | MCP + Platform Tool Interface | 外部工具接入 |
| Policy | 自研基础策略，后续 OPA/Casbin | 权限决策 |
| Observability | OpenTelemetry + Prometheus + Grafana | Trace、指标和监控 |
| Frontend | React + TypeScript | 工作台和管理控制台 |
| UI State | Zustand + TanStack Query | 客户端状态和服务端数据 |
| Streaming | SSE | 执行事件推送 |
| Sandbox | Docker 起步，按风险引入 gVisor/MicroVM | 执行隔离 |

### 8.2 不建议 V1 过度引入的组件

| 组件/方向 | 暂缓原因 | 何时引入 |
| --- | --- | --- |
| Kubernetes | 初期运维成本高 | 多节点和规模化部署 |
| 多套消息系统 | 增加状态一致性复杂度 | 有明确吞吐和隔离需求 |
| 独立 Event Store 产品 | PostgreSQL 足以支撑早期事件量 | 事件规模、回放和吞吐成为瓶颈 |
| 多种 Workflow Engine 并存 | 产生重复状态和运维复杂度 | 不建议并存，选定一个主引擎 |
| 自研 LLM Gateway | 与 Agent 核心差异化有限 | 现有网关不能满足治理需求时 |
| 自动 RSI/自我修改 | 安全、评估和回滚要求高 | 评估和版本治理成熟后 |
| 完整 Ontology 平台 | V1 核心执行链路不依赖它 | 业务语义和跨系统数据治理阶段 |

---

## 9. Monorepo 模块结构建议

建议采用模块化单体，按领域边界组织代码。不要为了“分层”把每个小组件都拆成独立服务。

```text
multi-agent-platform/
├── apps/
│   ├── api/                         # FastAPI API 服务
│   ├── worker/                      # 异步任务 Worker
│   └── web/                         # React Web
│
├── packages/
│   ├── agent_platform/
│   │   ├── registry/
│   │   ├── definitions/
│   │   ├── versions/
│   │   ├── capabilities/
│   │   └── sessions/
│   │
│   ├── runtime/
│   │   ├── contracts/
│   │   ├── registry/
│   │   ├── codex/
│   │   ├── pi/
│   │   └── testing/
│   │
│   ├── harness/
│   │   ├── execution/
│   │   ├── context/
│   │   ├── policy/
│   │   ├── approval/
│   │   ├── checkpoint/
│   │   ├── recovery/
│   │   └── audit/
│   │
│   ├── orchestration/
│   │   ├── missions/
│   │   ├── tasks/
│   │   ├── planner/
│   │   ├── supervisor/
│   │   ├── router/
│   │   ├── dispatcher/
│   │   ├── dependencies/
│   │   └── aggregator/
│   │
│   ├── capabilities/
│   │   ├── tools/
│   │   ├── skills/
│   │   ├── mcp/
│   │   └── knowledge/
│   │
│   ├── event_artifact/
│   │   ├── events/
│   │   ├── projections/
│   │   ├── artifacts/
│   │   └── delivery/
│   │
│   ├── model_gateway/
│   ├── sandbox/
│   ├── database/
│   ├── infra/
│   └── shared/
│
├── agents/                          # Agent Definition 示例
├── skills/                          # 平台 Skills
├── migrations/
├── tests/
│   ├── unit/
│   ├── contract/
│   ├── integration/
│   └── e2e/
└── docs/
```

### 9.1 依赖约束

1. `shared` 不依赖任何业务模块。
2. `runtime/contracts` 定义协议，不依赖具体 Codex/Pi SDK。
3. `runtime/codex`、`runtime/pi` 依赖 contracts，不依赖 Orchestrator。
4. `agent_platform` 管理 Agent 元数据，不直接启动 Runtime 进程。
5. `harness` 可以调用 Agent Platform 和 Runtime Contracts，但不能依赖具体 Adapter 实现。
6. `orchestration` 通过领域服务和接口调用 Agent Platform、Harness，不直接操作 Runtime 私有协议。
7. `event_artifact` 提供统一事件和产物接口，避免业务模块直接写底层存储。
8. API 层只做参数校验、鉴权、调用领域服务和返回结果。
9. Worker 负责执行异步任务，不在 API Handler 中运行长时间 Agent 任务。
10. 数据库访问通过 Repository/DAO 或明确的数据访问层，不允许跨模块任意写表。

---

## 10. 开发任务拆解与优先级

### 10.1 P0：必须完成

- [ ] 建立统一 AgentDefinition Schema。
- [ ] 建立 Agent Registry 和不可变 Agent Version。
- [ ] 定义 Runtime Adapter Protocol。
- [ ] 实现 Codex Adapter。
- [ ] 实现 Pi Adapter。
- [ ] 建立 Platform Session 与 Runtime Session 映射。
- [ ] 建立 Task/Execution 状态机。
- [ ] 建立 Event Normalizer 和事件持久化。
- [ ] 建立 SSE 事件流和断线续传。
- [ ] 建立 Skill Registry 和 Tool Registry。
- [ ] 建立基础 Context Builder。
- [ ] 建立工具白名单和 Workspace 限制。
- [ ] 建立 Artifact Registry 和对象存储。
- [ ] 建立基础日志、Trace 和错误模型。
- [ ] 建立 Codex/Pi 契约测试和端到端测试。

### 10.2 P1：多 Agent 协作必需

- [ ] Mission Manager。
- [ ] Task Manager 和 Task DAG。
- [ ] Planner 输出 Schema 和 DAG 校验。
- [ ] Agent Capability Registry。
- [ ] Agent Router。
- [ ] Dispatcher 和并发控制。
- [ ] Supervisor 状态监控。
- [ ] Result Aggregator。
- [ ] Approval Manager。
- [ ] Checkpoint 和 Recovery。
- [ ] 幂等键和重复执行保护。
- [ ] Mission/Task 级事件和产物汇总。
- [ ] Workflow Engine 集成（如长流程需求确认）。

### 10.3 P2：企业治理能力

- [ ] Organization、Department、Team、Project 模型。
- [ ] RBAC/ABAC。
- [ ] Policy Center。
- [ ] Context Governance。
- [ ] Context Snapshot 和版本。
- [ ] Evaluation Dataset / Evaluator / Report。
- [ ] Agent/Skill 发布和回滚治理。
- [ ] Cost Center 和预算配额。
- [ ] Audit Center。
- [ ] OpenTelemetry 完整 Trace。
- [ ] 组织级并发和资源配额。
- [ ] 数据保留、归档和审计导出。

---

## 11. 测试策略与质量门禁

### 11.1 测试分层

| 测试类型 | 测试对象 | 重点 |
| --- | --- | --- |
| Unit Test | 状态机、Schema、Router、Policy | 逻辑正确性 |
| Contract Test | Runtime Adapter | 不同 Adapter 遵守统一契约 |
| Protocol Test | Codex JSON-RPC、Pi SDK/RPC | 协议兼容和异常处理 |
| Integration Test | DB、Redis、Object Storage、Queue | 组件协作 |
| Recovery Test | 断连、重启、超时、重复投递 | 恢复和幂等 |
| Security Test | 文件、网络、工具、审批 | 越权和隔离 |
| E2E Test | 单 Agent 和多 Agent 任务 | 真实业务闭环 |
| Evaluation Test | Agent 输出和任务完成质量 | 质量回归 |

### 11.2 必须覆盖的故障场景

- Runtime 启动失败。
- Runtime 进程异常退出。
- JSON-RPC/RPC 连接中断。
- 事件重复、乱序和延迟。
- SSE 客户端中途断开。
- Worker 在执行中重启。
- 用户重复点击启动。
- 审批期间服务重启。
- 工具已执行但响应丢失。
- Artifact 上传成功但数据库写入失败，或反过来。
- Mission 取消时部分 Task 正在执行。
- Agent Definition 在任务执行期间发布新版本。
- Runtime Adapter 升级导致协议兼容性变化。

### 11.3 质量门禁

每个阶段发布前至少满足：

- 数据库迁移可重复部署和回滚。
- 核心状态转换有测试。
- Runtime Adapter 有契约测试。
- 所有异步任务有幂等策略。
- 关键 API 有鉴权和资源权限检查。
- 执行日志可以通过 Mission/Task/Execution ID 关联。
- 不记录密钥和敏感凭据。
- 失败状态可定位，不允许无声丢失。
- 关键产物可验证、可下载、可追踪。

---

## 12. 关键技术风险与规避方案

| 风险 | 影响 | 规避方案 |
| --- | --- | --- |
| Runtime 能力差异过大 | 统一接口变成最低公分母或充满特殊判断 | 最小公共契约 + Capability Profile + Extension |
| 平台 Session 与 Runtime Session 混淆 | 状态和恢复不可控 | 双 ID 映射，分别保存 |
| Runtime 事件格式变化 | Adapter 失效 | 协议版本检测、契约测试、事件 Schema 版本 |
| 把 Agent 文本回复当作任务成功 | 产生虚假完成 | Task 验收条件 + Artifact Validation |
| Worker 重试导致副作用重复 | 重复发邮件、重复写数据等 | 幂等键、外部结果查询、审批 |
| Planner 生成循环依赖 | DAG 无法执行 | DAG 校验和最大计划规模限制 |
| Supervisor 无限重试 | 成本失控 | 最大重试、最大重规划次数和预算 |
| Agent 继承用户全部权限 | 权限过大 | 独立 Agent Identity + Delegation Scope |
| Extension 被当作 Sandbox | 执行任意代码 | 可信扩展白名单，非可信代码隔离 |
| Event 表无限增长 | 数据库容量和查询性能下降 | 分区、归档、保留策略和高频事件合并 |
| Workflow 与业务状态双写不一致 | 任务状态冲突 | 明确领域状态真相源、Outbox/Inbox 和对账 |
| 上下文无限增长 | Token 成本和任务质量下降 | Token Budget、摘要、来源和有效期 |
| 多 Agent 互相传递不可信指令 | Prompt Injection 和权限扩散 | 数据与指令分离、工具策略独立校验 |

---

## 13. 最终实施建议

### 13.1 第一优先级：先做可靠的单 Agent 执行闭环

首版应优先打通：

```text
Agent Definition
    -> Runtime Adapter
    -> Harness Execution
    -> Runtime Session
    -> Normalized Events
    -> Artifact Capture
    -> Task Acceptance
```

只有单 Agent 执行链路可靠，多 Agent 才有稳定基础。

### 13.2 第二优先级：再做 Mission 和 Task DAG

不要先做一个“多个 Agent 在聊天室互相发消息”的系统。企业多 Agent 的核心不是 Agent 对话数量，而是任务依赖、职责边界、执行权限、失败恢复和交付验收。

应先建设：

- Mission
- Task DAG
- Agent Capability
- Router
- Dispatcher
- Dependency Manager
- Result Aggregator

Agent-to-Agent Message 可以作为协作机制，但任务交接应以结构化 Task、Artifact 和 Context Reference 为主。

### 13.3 第三优先级：最后完善企业治理

当系统已有稳定的任务和执行数据，再建设：

- 组织和团队。
- 上下文治理。
- RBAC/ABAC。
- Evaluation Center。
- Cost Center。
- Agent/Skill 版本治理。
- 完整审计和合规。

这样企业治理会基于真实执行数据设计，而不是先建设大量没有实际使用场景的管理页面。

### 13.4 五大核心的建设顺序

五大核心在架构上相互配合，但开发顺序不必完全按编号排列：

| 建设顺序 | 核心 | 原因 |
| --- | --- | --- |
| 1 | Agent Platform 基础模型 | 先确定 Agent、Version、Session 的平台对象 |
| 2 | Runtime Adapter | 打通 Codex/Pi 实际执行 |
| 3 | Event & Artifact System | 让执行过程和结果可观察、可追踪 |
| 4 | Harness Governance | 增加权限、上下文、审批和恢复控制 |
| 5 | Multi-Agent Orchestrator | 在可靠执行底座上实现复杂协作 |

其中 Event & Artifact 与 Adapter、Harness 应并行建设，不要等 Runtime 全部完成后才开始设计事件模型。

### 13.5 V1 最终架构决策

建议采用以下明确决策：

1. **平台自己掌握五大核心**：Agent Platform、Runtime Adapter、Harness Governance、Multi-Agent Orchestrator、Event & Artifact System。
2. **Codex/Pi 作为可插拔执行引擎**：不复制它们的 Agent Loop 和内部会话系统。
3. **统一平台数据模型**：Mission、Task、Execution、Agent、Session、Event、Artifact、Approval。
4. **模块化单体起步**：FastAPI API + Worker + PostgreSQL + Redis + Object Storage；有规模压力再拆服务。
5. **V1.0 单 Agent 闭环，V1.1 多 Agent DAG，V1.2 企业治理**。
6. **先确定性、后自治**：调度、权限、状态和恢复优先使用确定性逻辑；LLM 用于规划、分析和评估，不允许其绕过平台控制面。
7. **任务完成必须可验证**：以结构化验收条件和 Artifact 为依据，而不是只依赖 Agent 的自然语言自述。

---

## 14. 建议后续拆分的工程设计文档

本规划文档是总路线图。进入正式开发前，建议继续拆分为以下独立技术文档：

| 编号 | 文档 | 主要内容 |
| --- | --- | --- |
| 01 | Multi-Agent Platform Product Requirements V1 | 角色、场景、功能边界和 MVP |
| 02 | Agent Platform Architecture V1 | Agent Definition、Registry、Version、Session |
| 03 | Runtime Adapter Specification V1 | Codex/Pi Adapter 契约、事件映射、能力声明 |
| 04 | Harness Governance Architecture V1 | Context、Policy、Approval、Recovery、Audit、Memory |
| 05 | Multi-Agent Orchestrator Architecture V1 | Mission(Goal)、Task Graph(Task DAG/pipeline)、Planner、Supervisor、Router、Workspace |
| 06 | Event & Artifact Architecture V1 | Event Schema、SSE、Artifact、验收 |
| 07 | Database & API Specification V1 | DDL、索引、状态机、REST/SSE API |
| 08 | Monorepo & Coding Standards V1 | 目录、依赖、编码规范和接口约束 |
| 09 | Codex Development Plan V1 | 可逐项执行的开发任务和验收清单 |
| 10 | Security & Sandbox Architecture V1 | Sandbox、工具权限、网络、密钥和隔离 |

**结论：** 多 Agent 平台的核心竞争力不在于接入多少个 Agent，而在于能否把不同 Runtime 的执行能力转化为统一、可靠、可治理、可组合和可验收的企业任务执行系统。三阶段路线应始终围绕这一目标推进。

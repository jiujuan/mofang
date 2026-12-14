# Multi-Agent Runtime Adapter Architecture V1

> 文档类型：核心技术架构与接口协议规范  
> 版本：V1.0  
> 状态：Draft / Architecture Baseline  
> 上位文档：《Multi-Agent Platform 三阶段开发路线图与五大自研核心实现方案 V1》  
> 首批 Runtime：OpenAI Codex App Server、Pi Coding Agent SDK、Pi RPC  
> 后续扩展：Claude Code、Agno、自研 Agent Runtime  
> 推荐技术栈：TypeScript、Node.js、Fastify、Zod、PostgreSQL、Redis/BullMQ（或现有任务队列）、对象存储  
> 架构策略：模块化单体 + Runtime Worker 进程隔离 + 插件式 Adapter

---

## 文档说明

本文定义 Multi-Agent Platform 的 Runtime Adapter 专项架构。目标是让平台能够以统一方式创建、运行、观察、控制和恢复不同 Agent Runtime，同时不要求底层 Runtime 采用相同的内部实现。

本文中的接口和数据结构是平台自研的 **Canonical Contract（规范化契约）**，不是 Codex 或 Pi 官方 API。官方方法名、事件名和参数必须以实际安装版本的文档、SDK 类型声明及运行时生成的 schema 为准。

## 目录

1. 建设目标与架构结论
2. Runtime Adapter 的职责边界
3. 总体分层架构
4. 关键领域模型与标识体系
5. 统一 Runtime Contract
6. Runtime Capability 能力协商
7. Codex App Server Adapter
8. Pi SDK Adapter 与 Pi RPC Adapter
9. 生命周期与状态机
10. 统一事件模型与事件映射
11. 审批与权限治理
12. 中断、超时与取消协议
13. 异常分类与错误处理
14. 恢复、重连与幂等协议
15. Session、Thread 与上下文映射
16. Tools、Skills 与文件系统边界
17. 进程管理、隔离与资源治理
18. 数据库模型
19. 内部 API 与消息协议
20. Monorepo 目录与依赖约束
21. 核心接口 TypeScript 草案
22. 关键时序流程
23. 安全设计
24. 可观测性与运维
25. 测试策略与验收标准
26. 分阶段实施计划
27. 技术决策记录
28. 风险与待验证事项
29. 官方参考资料

---

# 1. 建设目标与架构结论

## 1.1 建设目标

Runtime Adapter 是 Multi-Agent Platform 的执行接入层。它连接平台的 Agent Platform / Harness Governance / Orchestrator 与实际执行 Agent 的 Runtime。

需要解决的问题：

1. 不同 Runtime 的启动方式不同：有的通过子进程和 JSON-RPC，有的通过 SDK 同进程调用。
2. 会话模型不同：Codex 使用 Thread / Turn / Item；Pi 使用 AgentSession、SessionManager、消息与 Agent 事件。
3. 事件模型不同：事件名称、粒度、顺序、终态和增量内容结构不同。
4. 审批能力不同：Codex 有原生 server-initiated approval request；Pi 本身不提供与 Codex 相同的内建权限弹窗语义，需要平台通过工具代理、Extension 或外部沙箱治理。
5. 工具模型不同：Runtime 可能拥有内置工具、扩展工具、MCP 工具或平台注入工具。
6. 恢复能力不同：进程重启、网络断开、Runtime Session 持久化和执行状态恢复不是同一件事。
7. 能力并不对等：不能因为统一接口中存在 `interrupt()`，就假设所有 Runtime 都能在同样粒度上立即中断。
8. 版本变化频繁：Adapter 必须隔离 Runtime 升级造成的协议变化。

## 1.2 核心架构结论

采用以下架构：

```text
                    Multi-Agent Platform
┌─────────────────────────────────────────────────────────────┐
│ Orchestrator / Agent Platform / Harness Governance          │
│ Mission / Task / Agent / Policy / Approval / Recovery        │
└──────────────────────────────┬──────────────────────────────┘
                               │ Platform Runtime Contract
┌──────────────────────────────▼──────────────────────────────┐
│ Runtime Control Plane                                        │
│ Runtime Manager / Adapter Registry / Capability Resolver    │
│ Session Binding / Execution Controller / Health Monitor      │
└──────────────────────────────┬──────────────────────────────┘
                               │
┌──────────────────────────────▼──────────────────────────────┐
│ Runtime Adapter Interface                                    │
│ start / attach / send / interrupt / approve / query / close  │
└──────────────┬─────────────────────────────┬────────────────┘
               │                             │
┌──────────────▼─────────────┐  ┌────────────▼────────────────┐
│ Codex App Server Adapter   │  │ Pi Adapter                  │
│ JSON-RPC Client            │  │ SDK Driver / RPC Driver     │
│ Thread/Turn/Item Mapper    │  │ Session/Event Mapper        │
└──────────────┬─────────────┘  └────────────┬────────────────┘
               │                             │
┌──────────────▼─────────────┐  ┌────────────▼────────────────┐
│ codex app-server process   │  │ Pi SDK process / pi --mode  │
│ stdio / supported socket   │  │ rpc subprocess              │
└────────────────────────────┘  └─────────────────────────────┘

横向公共能力：
- Event Ingestion & Canonical Event Bus
- Approval Broker & Policy Engine
- Session / Runtime Binding Store
- Artifact & Workspace Service
- Process Supervisor / Sandbox
- Logs / Metrics / Traces / Audit
```

## 1.3 设计原则

| 原则 | 具体要求 |
|---|---|
| Contract First | 先定义平台规范化契约，再开发各 Runtime Adapter |
| Native First | 优先使用 Runtime 官方支持的集成入口，不复制其 Agent Loop |
| Capability Based | 以能力声明判断是否支持某功能，不以 Runtime 名称硬编码分支 |
| Lossless Where Possible | 原生事件先保存，再映射规范化事件，避免丢失原始信息 |
| Explicit Degradation | 无法支持的能力明确标记为 unsupported / degraded，不静默伪装成功 |
| Process Isolation | 默认把 Runtime 放在独立 Worker/子进程边界内 |
| Durable State | 平台数据库是任务与治理状态的权威来源，Runtime Session 是执行上下文来源 |
| At-least-once Safe | 事件和命令按至少一次交付设计，通过幂等键避免重复副作用 |
| Version Pinning | 记录 Adapter、Runtime、协议 Schema 版本 |
| Least Privilege | 文件、网络、命令和工具权限由平台策略约束 |

## 1.4 V1 明确不做的事情

- 不重新实现 Codex 或 Pi 的模型调用循环。
- 不把不同 Runtime 的所有内部事件强行映射成同一个细粒度事件。
- 不承诺任意 Runtime 都支持无损恢复、暂停后继续或精确 token 级取消。
- 不在 Adapter 内实现 Mission Planner、Supervisor 或多 Agent DAG。
- 不允许 Agent 通过 Runtime 原生配置绕过平台权限策略。
- 不把 Runtime Thread ID 当成平台 Session ID。
- 不把进程存活当成 Agent 执行成功。
- 不把 Agent 的自然语言“我已完成”直接当作任务验收通过。

---

# 2. Runtime Adapter 的职责边界

## 2.1 Adapter 负责什么

| 职责 | 说明 |
|---|---|
| Runtime 启停 | 启动、连接、健康检查、关闭 Runtime |
| 协议通信 | 处理 JSON-RPC、SDK 方法调用、stdio framing 等 |
| Session 绑定 | 创建或恢复 Runtime 原生会话，并保存映射 |
| 输入转换 | 将平台 Prompt、附件、上下文转换为 Runtime 输入 |
| 事件采集 | 订阅 Runtime 事件并交给 Event Mapper |
| 输出转换 | 规范化文本、工具调用、文件变更、最终状态 |
| 中断控制 | 将平台 interrupt 请求映射为 Runtime 能力 |
| 审批桥接 | 接收 Runtime 原生审批请求并交给 Approval Broker |
| 错误归一化 | 把底层错误转换为 PlatformRuntimeError |
| 能力声明 | 声明 Runtime 支持的模型、工具、审批、恢复等能力 |
| 版本兼容 | 检测 Runtime 版本、协议版本与 Adapter 兼容范围 |

## 2.2 Adapter 不负责什么

| 不负责 | 所属模块 |
|---|---|
| Agent 的业务角色、指令和版本 | Agent Platform |
| Mission 拆解与 Agent 路由 | Multi-Agent Orchestrator |
| 用户、团队和项目权限 | IAM / Policy Engine |
| 审批 UI 和审批记录 | Approval Broker / Application |
| 工作区目录分配与文件隔离 | Workspace / Sandbox Service |
| Artifact 生命周期和验收 | Artifact System |
| 任务级重试策略和 DAG 恢复 | Orchestrator / Workflow Engine |
| 企业成本预算和配额策略 | Cost Governance |

## 2.3 Adapter 与 Harness 的关系

Adapter 是 Runtime 协议边界；Harness 是执行治理边界。

```text
Task
  │
  ▼
Harness Execution Controller
  ├── Context Builder
  ├── Policy Evaluator
  ├── Approval Broker
  ├── Timeout / Cancellation
  ├── Checkpoint Coordinator
  └── Audit Recorder
          │
          ▼
    Runtime Adapter
          │
          ▼
    Native Agent Runtime
```

Harness 决定“允许做什么、需要谁批准、何时停止、失败后如何处理”；Adapter 负责“如何把这些控制动作正确传递给具体 Runtime”。

---

# 3. 总体分层架构

## 3.1 七层结构

| 层级 | 模块 | 核心组件 | 主要职责 |
|---|---|---|---|
| L1 | Application & Orchestration | Task API、Dispatcher、Agent Selector | 创建任务、选择 Agent、分配执行 |
| L2 | Agent Platform | Agent Registry、Definition、Version、Session | 提供 Agent 配置与 Session 归属 |
| L3 | Harness Governance | Context、Policy、Approval、Timeout、Recovery | 统一执行治理 |
| L4 | Runtime Control Plane | Runtime Manager、Adapter Registry、Capability Resolver | 管理 Runtime 实例与连接 |
| L5 | Runtime Adapter | Codex Adapter、Pi SDK/RPC Adapter | 协议转换与生命周期适配 |
| L6 | Native Runtime | Codex App Server、Pi Runtime | 真正执行模型与工具循环 |
| L7 | Execution Environment | Workspace、Sandbox、Secrets、Network | 提供隔离的运行环境 |

横向贯穿：Event System、Artifact System、Observability、Database、Queue。

## 3.2 控制面与数据面分离

**控制面 Control Plane**

- 创建 Runtime Instance。
- 分配 Agent、Session、Workspace。
- 设置权限、模型和资源限制。
- 发送 start / interrupt / approve / close 命令。
- 管理连接、健康状态和恢复策略。

**数据面 Data Plane**

- 用户消息和上下文输入。
- Runtime 原生事件。
- 文本增量、工具执行事件、文件变更。
- Artifact 引用、Usage 数据。
- 执行结果和终态。

控制面命令应有持久化 Command ID；数据面事件应有 Event ID、Sequence 和原生来源标识。

## 3.3 运行部署模式

V1 推荐采用：

- API 服务负责鉴权、创建任务、持久化命令。
- Runtime Worker 负责实际 Runtime 进程和协议连接。
- 每个 Runtime Process 使用独立工作目录和受限环境。
- Event Ingestion 将 Runtime 事件写入持久化事件表，再发布给 SSE/WebSocket。
- Worker 崩溃后由 Supervisor 判断进程和 Runtime Session 的恢复可能性。

不建议 V1 把所有 Runtime 进程直接放在 API 进程内。

---

# 4. 关键领域模型与标识体系

## 4.1 核心实体

| 实体 | 说明 | 示例 |
|---|---|---|
| AgentDefinition | 平台定义的 Agent 角色和能力 | coding-agent |
| AgentVersion | Agent 配置的不可变版本 | coding-agent@1.2.0 |
| RuntimeProfile | Runtime 类型、启动方式和默认配置 | codex-app-server |
| RuntimeInstance | 一次实际运行的 Runtime 进程或 SDK 实例 | rti_xxx |
| AgentSession | 平台级持久会话 | asess_xxx |
| RuntimeSessionBinding | 平台 Session 与原生 Session 的映射 | asess_xxx -> thr_xxx |
| Execution | 一次具体执行 | exec_xxx |
| RuntimeTurn | Runtime 内部一次工作单元 | Codex turn / Pi agent run |
| RuntimeItem | Runtime 内部的原子事件对象 | Codex item |
| ApprovalRequest | 一次需要外部决策的权限请求 | apr_xxx |
| RuntimeEvent | 原始或规范化事件 | evt_xxx |
| Artifact | 执行产物 | art_xxx |

## 4.2 ID 规则

所有 ID 使用平台生成的不可预测 ID（UUIDv7 或 ULID 均可），并区分平台 ID 和 Runtime 原生 ID。

| ID | 示例 | 生成方 |
|---|---|---|
| agent_id | agt_01... | Platform |
| agent_session_id | asess_01... | Platform |
| execution_id | exec_01... | Platform |
| runtime_instance_id | rti_01... | Platform |
| runtime_thread_id | thr_... | Runtime |
| runtime_turn_id | turn_... | Runtime |
| runtime_item_id | item_... | Runtime |
| approval_id | apr_01... | Platform |
| event_id | evt_01... | Platform |
| command_id | cmd_01... | Platform |

**禁止**将 Runtime ID 直接作为平台主键。Runtime ID 可能在不同 Runtime、不同进程或不同租户环境中重复。

## 4.3 Execution 与 Session 的关系

- AgentSession 是长期对话容器。
- Execution 是一次平台调度的执行单元。
- RuntimeSessionBinding 记录平台 Session 对应的 Runtime 原生会话。
- RuntimeTurn 是 Runtime 对单次执行的内部表达。
- 一次 Execution 可能对应一个 Runtime Turn，也可能在 Pi 中对应一次 `prompt()` 及多个 Agent/LLM turn。
- 一次 AgentSession 可以有多个 Execution。
- Runtime 进程重启后，原生会话是否可恢复由 Capability 与具体 Runtime 决定。

---

# 5. 统一 Runtime Contract

## 5.1 Contract 设计目标

统一接口只覆盖平台确实需要的通用操作：

1. 探测和声明能力。
2. 创建或连接 Runtime。
3. 创建、恢复或绑定会话。
4. 提交输入并返回执行句柄。
5. 接收统一事件流。
6. 中断、审批、查询状态。
7. 关闭会话和 Runtime。
8. 导出诊断信息。

不要求所有 Adapter 都实现相同的内部算法。对于不支持的操作，必须返回结构化 `UNSUPPORTED_CAPABILITY`，而不是伪造成功。

## 5.2 RuntimeAdapter 接口草案

```ts
export interface RuntimeAdapter {
  readonly adapterId: string;
  readonly adapterVersion: string;
  readonly runtimeType: RuntimeType;

  probe(input: RuntimeProbeInput): Promise<RuntimeProbeResult>;

  getCapabilities(
    input: RuntimeCapabilityInput
  ): Promise<RuntimeCapabilities>;

  createRuntime(
    input: CreateRuntimeInput
  ): Promise<RuntimeHandle>;

  attachRuntime(
    input: AttachRuntimeInput
  ): Promise<RuntimeHandle>;

  createSession(
    runtime: RuntimeHandle,
    input: CreateSessionInput
  ): Promise<RuntimeSessionHandle>;

  resumeSession(
    runtime: RuntimeHandle,
    input: ResumeSessionInput
  ): Promise<RuntimeSessionHandle>;

  sendMessage(
    session: RuntimeSessionHandle,
    input: RuntimeMessageInput
  ): Promise<RuntimeExecutionHandle>;

  interrupt(
    execution: RuntimeExecutionHandle,
    input: InterruptInput
  ): Promise<InterruptResult>;

  resolveApproval(
    runtime: RuntimeHandle,
    input: ResolveApprovalInput
  ): Promise<ResolveApprovalResult>;

  getExecutionStatus(
    execution: RuntimeExecutionHandle
  ): Promise<RuntimeExecutionStatus>;

  closeSession(
    session: RuntimeSessionHandle,
    input?: CloseSessionInput
  ): Promise<void>;

  closeRuntime(
    runtime: RuntimeHandle,
    input?: CloseRuntimeInput
  ): Promise<void>;

  dispose(): Promise<void>;
}
```

## 5.3 为什么采用 Runtime Handle

不能把子进程对象、SDK Session 对象直接暴露给平台其他模块。

```ts
export interface RuntimeHandle {
  runtimeInstanceId: string;
  runtimeType: RuntimeType;
  processId?: number;
  connectionId: string;
  status: RuntimeConnectionStatus;
  nativeVersion?: string;
  adapterVersion: string;
  capabilities: RuntimeCapabilities;
  metadata: Record<string, unknown>;
}

export interface RuntimeSessionHandle {
  agentSessionId: string;
  runtimeInstanceId: string;
  nativeSessionId: string;
  nativeSessionKind: "thread" | "session" | "conversation" | "unknown";
  status: RuntimeSessionStatus;
  metadata: Record<string, unknown>;
}

export interface RuntimeExecutionHandle {
  executionId: string;
  runtimeInstanceId: string;
  agentSessionId: string;
  nativeExecutionId?: string;
  nativeExecutionKind?: "turn" | "agent_run" | "prompt" | "unknown";
  acceptedAt: string;
  status: RuntimeExecutionStatus;
}
```

Handle 是平台可序列化的引用，不包含 socket、ChildProcess、SDK 对象等运行时资源。真正的资源由 Runtime Worker 内部 Registry 持有。

## 5.4 输入消息模型

```ts
export interface RuntimeMessageInput {
  executionId: string;
  commandId: string;
  idempotencyKey: string;
  input: RuntimeInputPart[];
  context?: RuntimeContextEnvelope;
  executionPolicy: ExecutionPolicySnapshot;
  requestedModel?: ModelReference;
  requestedThinkingLevel?: string;
  metadata?: Record<string, unknown>;
}

export type RuntimeInputPart =
  | { type: "text"; text: string }
  | { type: "image"; uri: string; mimeType?: string }
  | { type: "file"; artifactId: string; name: string; uri: string }
  | { type: "structured"; schema: string; value: unknown };
```

消息内容应使用平台 Artifact URI 或受控文件引用，不应把任意客户端路径传入 Runtime。

## 5.5 统一结果模型

```ts
export interface RuntimeExecutionResult {
  executionId: string;
  status: "completed" | "interrupted" | "failed" | "awaiting_approval";
  finalText?: string;
  artifactRefs: string[];
  usage?: RuntimeUsage;
  error?: PlatformRuntimeError;
  native: {
    runtimeType: RuntimeType;
    nativeSessionId?: string;
    nativeExecutionId?: string;
    rawStatus?: string;
  };
}
```

`finalText` 不是验收结果。验收应由 Artifact Validator / Task Acceptance 完成。

---

# 6. Runtime Capability 能力协商

## 6.1 为什么需要 Capability

Codex、Pi 的能力不是完全一致的。例如：

- Codex App Server 提供 thread / turn / item 生命周期和原生审批请求。
- Pi SDK 可直接访问 AgentSession、SessionManager、工具和事件。
- Pi RPC 可通过 stdin/stdout 进行进程隔离和跨语言集成。
- Pi 不提供与 Codex 相同的内建权限弹窗机制；平台需要通过工具封装、扩展钩子和沙箱治理实现相应控制。

因此，平台不能用 `if runtimeType === "codex"` 在各业务模块里散布判断，而应由 Capability Resolver 统一处理。

## 6.2 能力数据结构

```ts
export interface RuntimeCapabilities {
  protocol: {
    transport: Array<"stdio" | "websocket" | "sdk" | "http">;
    bidirectionalRequests: boolean;
    streamingEvents: boolean;
  };

  session: {
    create: boolean;
    resume: boolean;
    fork: boolean;
    list: boolean;
    persistent: boolean;
    export: boolean;
  };

  execution: {
    sendMessage: boolean;
    steer: boolean;
    queueFollowUp: boolean;
    interrupt: boolean;
    interruptGranularity: "immediate" | "turn" | "best_effort" | "none";
  };

  governance: {
    nativeApproval: boolean;
    approvalKinds: string[];
    toolInterception: boolean;
    externalSandbox: boolean;
    permissionScopes: Array<"turn" | "session" | "runtime">;
  };

  observability: {
    textDelta: boolean;
    toolEvents: boolean;
    fileChangeEvents: boolean;
    planEvents: boolean;
    usageEvents: boolean;
    rawEventAccess: boolean;
  };

  artifacts: {
    fileChangeCapture: boolean;
    artifactExport: boolean;
    workspaceAware: boolean;
  };

  limits?: {
    maxConcurrentExecutions?: number;
    maxInputBytes?: number;
    maxEventBytes?: number;
  };
}
```

## 6.3 Capability 状态

能力值除 boolean 外，应区分：

| 状态 | 说明 |
|---|---|
| supported | Runtime 原生支持且 Adapter 已实现 |
| emulated | 通过平台工具、扩展或外部组件模拟 |
| degraded | 可用但有明显限制 |
| unsupported | 不支持 |
| unknown | 尚未探测或未验证 |

正式实现建议使用：

```ts
type CapabilitySupport =
  | { status: "supported"; evidence?: string }
  | { status: "emulated"; mechanism: string; limitations: string[] }
  | { status: "degraded"; limitations: string[] }
  | { status: "unsupported"; reason: string }
  | { status: "unknown" };
```

## 6.4 Capability Resolver

输入：AgentDefinition、RuntimeProfile、执行策略、环境能力。

输出：可执行能力集和降级说明。

处理步骤：

1. 读取 Agent 所绑定 RuntimeProfile。
2. 获取 Adapter 对应 Runtime 的能力声明。
3. 读取 Worker 的操作系统、Sandbox、网络和文件系统能力。
4. 读取 Agent 所需能力，例如 `approval.file_write`、`session.resume`。
5. 检查硬性要求。
6. 对软性要求生成降级计划。
7. 返回 Capability Resolution Snapshot，并随 Execution 持久化。

如果任务要求“必须支持文件写入前审批”，而 Runtime 只支持事后事件，则不得直接运行；必须使用外部工具代理或隔离工作区补足，否则拒绝执行。

---

# 7. Codex App Server Adapter

## 7.1 接入方式

V1 首选通过 `codex app-server` 接入。

默认采用 stdio JSONL 通信。需要远程连接时，只有在目标 Codex 版本明确支持且安全配置完成后才启用相应 Transport。不能把实验性 WebSocket 传输当作默认生产协议。

启动示意：

```bash
codex app-server
```

连接初始化流程：

1. 创建子进程并建立 stdin/stdout 管道。
2. 建立 JSON-RPC 消息解析器。
3. 发送 `initialize` 请求。
4. 等待 initialize 响应。
5. 发送 `initialized` 通知。
6. 此后才允许发送其他请求。
7. 启动通知事件读取循环。

## 7.2 Codex 核心对象映射

| Codex 原生对象 | 平台对象 | 映射说明 |
|---|---|---|
| Thread | AgentSession / RuntimeSessionBinding | 持久对话容器 |
| Turn | RuntimeExecution / RuntimeTurn | 一次 Agent 工作单元 |
| Item | RuntimeItem / RuntimeEvent | 消息、命令、文件变更、工具调用等 |
| Server Request | ApprovalRequest / RuntimeInteraction | Runtime 主动请求平台处理 |
| Notification | RuntimeEvent | 异步生命周期通知 |
| Thread ID | nativeSessionId | 原生会话 ID |
| Turn ID | nativeExecutionId | 原生执行 ID |

不要把 Codex Item 等同于平台 Artifact。Item 是执行过程对象；Artifact 是平台管理的可交付产物。

## 7.3 核心协议方法

具体方法和参数必须根据安装版本生成的 schema 校验。常见核心流程如下：

| 平台动作 | Codex 方法/机制 | 说明 |
|---|---|---|
| 握手 | `initialize` + `initialized` | 每个连接执行一次 |
| 新建会话 | `thread/start` | 创建新 Thread |
| 恢复会话 | `thread/resume` | 恢复已有 Thread |
| 分支 | `thread/fork` | 从历史 Thread 创建分支 |
| 提交消息 | `turn/start` | 启动新 Turn |
| 追加指导 | `turn/steer` | 向正在执行的 Turn 追加指导 |
| 中断 | `turn/interrupt` | 请求中断当前 Turn |
| 审批响应 | 对应 server request response | 回复 Runtime 主动发起的请求 |
| 事件流 | Notifications | 读取 thread / turn / item 事件 |
| 历史查询 | Thread APIs | 读取可用的会话历史 |

方法清单不是永久固定的。每次升级 Codex 后应重新生成 TypeScript/JSON Schema，并运行 Adapter Contract Tests。

## 7.4 Codex JSON-RPC Client

职责：

- 分配 request ID。
- 保存 pending request Promise。
- 处理 response / error。
- 处理无 ID 的 Notification。
- 处理 Runtime 主动发起的 server request。
- 维护请求超时和连接状态。
- 识别 JSON-RPC parse error、method error 和进程退出。

消息类型：

```ts
type JsonRpcRequest = {
  id: string | number;
  method: string;
  params?: unknown;
};

type JsonRpcResponse =
  | { id: string | number; result: unknown }
  | { id: string | number; error: { code: number; message: string; data?: unknown } };

type JsonRpcNotification = {
  method: string;
  params?: unknown;
};

type JsonRpcServerRequest = JsonRpcRequest;
```

注意：Codex App Server 的实际线上消息格式、字段和协议版本应以官方文档与生成 Schema 为准，不应仅凭通用 JSON-RPC 类型推断所有细节。

## 7.5 Codex 事件映射

| Codex 原生事件 | 平台规范化事件 | 处理 |
|---|---|---|
| `thread/started` | `session.native_started` | 绑定 native Thread |
| `thread/status/changed` | `session.status_changed` | 更新会话状态 |
| `turn/started` | `execution.started` | 标记执行开始 |
| `turn/completed` | `execution.completed` / `execution.failed` / `execution.interrupted` | 以最终 status 为准 |
| `item/started` | `runtime_item.started` | 创建 Item 记录 |
| `item/completed` | `runtime_item.completed` | 写入最终 Item 快照 |
| `item/agentMessage/delta` | `message.delta` | 追加文本增量 |
| `item/commandExecution/outputDelta` | `tool.output.delta` | 追加命令输出 |
| `turn/diff/updated` | `artifact.diff.updated` | 记录变更快照 |
| `turn/plan/updated` | `plan.updated` | 更新计划状态 |
| `thread/tokenUsage/updated` | `usage.updated` | 更新用量 |
| `item/commandExecution/requestApproval` | `approval.requested` | 建立审批请求 |
| `item/fileChange/requestApproval` | `approval.requested` | 建立文件变更审批 |
| `serverRequest/resolved` | `approval.resolved` | 更新请求状态 |
| `warning` / `configWarning` | `runtime.warning` | 记录非致命警告 |

事件映射必须保留 `nativeMethod`、`nativePayload` 或其安全摘要，便于诊断和未来重新映射。

## 7.6 Codex Approval Bridge

Codex 的审批是 App Server 向 Client 发起的请求，不是普通通知。Adapter 必须：

1. 接收 server request 并记录原始 request ID。
2. 解析 threadId、turnId、itemId、请求类型和可用决策。
3. 将其转为平台 ApprovalRequest。
4. Approval Broker 执行策略判断：自动批准、自动拒绝、等待用户。
5. 等待用户或策略结果。
6. 使用原始 JSON-RPC request ID 回复 Codex。
7. 接收 `serverRequest/resolved` 和 Item 最终状态。
8. 记录审批决策、决策者、策略版本和审计证据。

命令审批决策可能包括 accept、acceptForSession、decline、cancel，以及特定版本支持的策略修订选项。文件变更审批的可用决策可能不同。Adapter 必须根据每个请求的 `availableDecisions` 和 Schema 选择，不得把所有审批都映射为统一字符串后盲目回传。

**重要：** `acceptForSession` 不能自动等价于平台永久授权。平台应将其限定在受控的 Runtime Session 或策略范围内，并记录授权边界。

## 7.7 Codex 输入映射

平台输入分为：

- text：映射为 Codex turn 输入文本。
- image：按 Codex 当前版本支持的图片输入结构转换。
- file：将平台 Artifact 复制或挂载到受控 Workspace，再传入允许的文件引用。
- context：由 Context Builder 生成，不允许 Adapter 任意拼接未授权上下文。

工作目录、Sandbox 策略、模型和审批模式等运行参数，应由平台的 ExecutionPolicySnapshot 与 RuntimeProfile 共同决定，不能直接信任用户输入。

## 7.8 Codex 终态判断

以 `turn/completed` 的最终 Turn 状态为权威：

| 原生状态 | 平台状态 |
|---|---|
| completed | completed |
| interrupted | interrupted |
| failed | failed |

不能因为收到了最终 Assistant Message 就推断执行成功；也不能因为进程仍然存活就认为 Turn 仍在执行。

---

# 8. Pi SDK Adapter 与 Pi RPC Adapter

## 8.1 为什么 Pi 要提供两种 Adapter

Pi Coding Agent 提供两种合理的集成方式：

| 模式 | 适用场景 | 优点 | 代价 |
|---|---|---|---|
| Pi SDK | Node.js/TypeScript 同进程集成 | 类型安全、直接访问 Session、工具、事件和扩展 | 与宿主进程耦合，故障隔离较弱 |
| Pi RPC | 子进程隔离、跨语言集成 | 进程隔离、JSONL 协议、语言无关 | 需要维护 RPC Client 和协议映射 |

建议 V1 优先实现 **Pi RPC Adapter**，保证和 Codex 一样有清晰的进程边界；如果后续需要深度扩展、直接访问内部状态或自定义服务，再实现 Pi SDK Adapter。

## 8.2 Pi SDK 接入

典型流程：

```ts
import {
  createAgentSession,
  SessionManager,
} from "@mariozechner/pi-coding-agent";

const { session } = await createAgentSession({
  cwd: workspacePath,
  sessionManager: SessionManager.create(workspacePath),
});

const unsubscribe = session.subscribe((event) => {
  // Map Pi event to Platform RuntimeEvent
});

try {
  await session.prompt("Analyze the repository and report findings.");
} finally {
  unsubscribe();
  session.dispose();
}
```

实际包名、导出项和构造参数必须以所使用 Pi 版本为准。上面仅展示接入形态。

SDK Adapter 的关键实现：

- Runtime Worker 内创建 AgentSession。
- 使用 SessionManager 管理持久或内存会话。
- 使用 `session.subscribe()` 订阅状态变化。
- 对 `prompt()`、steer/follow-up 等能力按当前 SDK API 适配。
- Session 被替换时重新绑定事件订阅。
- 关闭时调用 `session.dispose()`，释放运行资源。
- 不将 SDK 对象直接传出 Worker。

## 8.3 Pi RPC 接入

进程启动示意：

```bash
pi --mode rpc --no-session
```

实际是否使用 `--no-session`，应根据平台是否托管 Session 持久化来决定。若需要 Pi 自身持久化会话，应使用受控 Session Manager / session path 策略，而不是默认禁用持久化。

RPC Adapter 处理：

- stdin 写入命令 JSONL。
- stdout 读取事件 JSONL。
- stderr 单独采集日志。
- 处理 prompt、steer、follow_up 等当前 RPC 版本支持的命令。
- 维护 RPC command 与 Platform Execution 的映射。
- 处理 session / model / settings 等 RPC 查询或控制能力（如版本支持）。

**严格的 JSONL framing：** 只按 LF (`\n`) 分割记录，不应使用会把 Unicode 行分隔符也视作换行符的通用 readline 行为。Pi 文档明确提醒这可能破坏模型输出中的合法 JSON 字符串。

## 8.4 Pi 事件模型

Pi Coding Agent 底层 Agent 事件常见形态：

| Pi 事件 | 平台事件 | 说明 |
|---|---|---|
| `agent_start` | `execution.started` | Agent 开始运行 |
| `agent_end` | `execution.completed` 或执行结束候选 | 一轮 Agent 运行结束；仍需结合错误和状态判断 |
| `turn_start` | `runtime_turn.started` | 新的模型/工具循环开始 |
| `turn_end` | `runtime_turn.completed` | 一轮循环结束 |
| `message_start` | `message.started` | 消息开始 |
| `message_update` | `message.delta` | Assistant 消息增量 |
| `message_end` | `message.completed` | 消息完成 |
| `tool_execution_start` | `tool.started` | 工具开始执行 |
| `tool_execution_update` | `tool.output.delta` | 工具执行进度或部分结果 |
| `tool_execution_end` | `tool.completed` | 工具执行结束 |

注意：Pi RPC 模式的事件名称和数据形态应以当前 `docs/rpc.md` 为准；不能假设 SDK 事件与 RPC 输出逐字段一致。建议先建立 `PiNativeEvent` 版本化 Schema，再实现两个不同的 Native Event Decoder。

## 8.5 Pi 工具调用与审批

Pi 的设计强调通过 Tools、Extensions 和外部环境组合能力，不应假设它具有 Codex 同样的内建权限弹窗和原生审批协议。

V1 推荐：

1. 为平台管理的高风险工具提供受控 Tool Gateway。
2. Agent 只能调用 Tool Gateway 暴露的工具，不直接获得无限制凭据。
3. 工具执行前调用 Policy Engine。
4. 若需要审批，工具 Gateway 暂停执行并创建 ApprovalRequest。
5. 审批通过后才真正执行工具。
6. 把结果返回 Pi。
7. 记录 ToolCall、Approval 和 Artifact 事件。

对于 Pi 内置 bash/edit/write 等工具，必须明确其是否绕过平台 Tool Gateway。生产环境应采用受限 Workspace / OS Sandbox / 容器策略；仅依赖 Prompt 或 Extension 提醒不是安全边界。

## 8.6 Pi Session 恢复

Pi 的 SessionManager 负责会话持久化和活动分支管理。平台应：

- 为每个 AgentSession 分配独立 session storage。
- 记录 session file 的受控位置和版本。
- 恢复时由 Pi SessionManager 重新加载会话。
- 以 Pi 已持久化的会话记录作为 Pi 上下文重建依据。
- 不通过手工修改 `session.agent.state.messages` 来替代 SessionManager 的持久化历史。
- 对 fork、switchSession、newSession 等会导致活动 session 对象替换的操作重新绑定事件订阅。

## 8.7 Pi Adapter 的能力限制

| 能力 | Pi SDK/RPC 情况 | 平台实现策略 |
|---|---|---|
| 创建会话 | 支持 | Adapter |
| 会话持久化 | SDK SessionManager 支持 | Session Binding |
| 分支 | 依版本和接口 | Capability Probe |
| 流式文本 | 支持 | Event Mapper |
| 工具事件 | 支持 | Event Mapper |
| 原生审批弹窗 | 不等同 Codex | Tool Gateway / Extension / Sandbox |
| 任务级恢复 | 需结合 SessionManager 和执行状态 | Harness Recovery |
| 进程隔离 | RPC 子进程模式支持 | Worker Supervisor |
| 同进程集成 | SDK 支持 | 独立 Worker 内运行 |

---

# 9. 生命周期与状态机

## 9.1 生命周期总览

```text
Agent Definition
      │
      ▼
Resolve Runtime Profile
      │
      ▼
Probe Runtime & Capabilities
      │
      ▼
Provision Workspace / Sandbox
      │
      ▼
Create Runtime Instance
      │
      ▼
Connect / Initialize
      │
      ▼
Create or Resume Runtime Session
      │
      ▼
Create Platform Execution
      │
      ▼
Send Message
      │
      ▼
Receive Native Events
      │
      ├── Approval Requested ──> Await Decision ──> Resolve
      │
      ├── Warning / Recoverable Error ──> Continue or Retry
      │
      └── Turn / Agent Run Completed
                    │
                    ▼
             Persist Result
                    │
                    ▼
             Validate Artifacts
                    │
                    ▼
             Close / Keep Session
```

## 9.2 Runtime Instance 状态机

```text
CREATED
  │
  ▼
STARTING
  │
  ├── failure ──> FAILED
  ▼
INITIALIZING
  │
  ├── failure ──> FAILED
  ▼
READY
  │
  ├── connection lost ──> DISCONNECTED
  ├── shutdown request ──> STOPPING
  ▼
BUSY
  │
  ├── execution end ──> READY
  ├── connection lost ──> DISCONNECTED
  └── shutdown request ──> STOPPING
DISCONNECTED
  │
  ├── reconnect success ──> READY / BUSY (reconcile first)
  └── unrecoverable ──> FAILED
STOPPING
  │
  ├── graceful exit ──> STOPPED
  └── kill timeout ──> FAILED
```

Runtime Instance 状态只表示进程/连接层状态，不代表 Execution 结果。

## 9.3 Execution 状态机

```text
QUEUED
  │
  ▼
PREPARING
  │
  ▼
SUBMITTING
  │
  ▼
RUNNING
  ├── approval requested ──> WAITING_APPROVAL
  ├── user interrupt ──────> INTERRUPTING
  ├── timeout ─────────────> TIMING_OUT
  ├── runtime disconnect ──> RECOVERING
  ├── completed ───────────> COMPLETED
  └── failed ──────────────> FAILED

WAITING_APPROVAL
  ├── approved ────────────> RUNNING
  ├── rejected ────────────> FAILED / CANCELLED (policy-defined)
  └── expired ─────────────> FAILED / CANCELLED

INTERRUPTING
  ├── confirmed ───────────> INTERRUPTED
  └── timeout ─────────────> RECOVERING / UNKNOWN

TIMING_OUT
  ├── confirmed stopped ───> TIMED_OUT
  └── cannot confirm ──────> UNKNOWN

RECOVERING
  ├── safe resume ─────────> RUNNING
  ├── safe replay ─────────> SUBMITTING
  ├── manual action ───────> NEEDS_ATTENTION
  └── unrecoverable ───────> FAILED
```

终态：COMPLETED、FAILED、INTERRUPTED、CANCELLED、TIMED_OUT。`UNKNOWN` 和 `NEEDS_ATTENTION` 应作为需要协调处理的状态，不能被误认为终态成功。

## 9.4 状态迁移规则

- 状态迁移由 Execution State Machine 唯一负责。
- Adapter 只提交观察到的事实，不直接修改数据库状态。
- Event Handler 将原生事件转换成 Domain Event。
- State Machine 校验迁移合法性。
- 非法迁移写入异常日志并触发告警，不静默覆盖。
- 终态不可被迟到事件覆盖；必要时通过显式 reconciliation correction 记录修正。

---

# 10. 统一事件模型与事件映射

## 10.1 事件设计目标

统一事件系统既要支持业务 UI，也要支持审计、恢复、成本和诊断。

事件分为三类：

1. Native Event：Runtime 原始事件。
2. Canonical Event：平台规范化事件。
3. Domain Event：平台业务状态变化事件。

例如：

```text
Codex item/commandExecution/requestApproval
      │
      ▼
Native Runtime Event
      │
      ▼
Canonical approval.requested
      │
      ▼
Domain ApprovalRequested
      │
      ├── Approval DB
      ├── User Notification
      ├── Execution State Machine
      └── Audit Log
```

## 10.2 Canonical Runtime Event

```ts
export interface CanonicalRuntimeEvent<T = unknown> {
  eventId: string;
  eventType: RuntimeEventType;
  schemaVersion: string;

  tenantId?: string;
  workspaceId?: string;
  agentId: string;
  agentSessionId: string;
  executionId?: string;
  runtimeInstanceId: string;

  native: {
    runtimeType: RuntimeType;
    nativeEventId?: string;
    nativeMethod?: string;
    nativeSessionId?: string;
    nativeExecutionId?: string;
    nativeItemId?: string;
    payload?: unknown;
  };

  sequence: {
    workerSequence: number;
    nativeSequence?: number;
    occurredAt?: string;
    receivedAt: string;
  };

  correlationId: string;
  causationId?: string;
  idempotencyKey: string;

  payload: T;
}
```

## 10.3 事件类型

| 类别 | 事件类型 | 说明 |
|---|---|---|
| Runtime | runtime.connected | 连接成功 |
| Runtime | runtime.disconnected | 连接断开 |
| Runtime | runtime.warning | Runtime 警告 |
| Runtime | runtime.failed | Runtime 故障 |
| Session | session.native_started | 原生 Session 创建 |
| Session | session.status_changed | Session 状态变化 |
| Execution | execution.accepted | Runtime 接受输入 |
| Execution | execution.started | 执行开始 |
| Execution | execution.completed | 执行完成 |
| Execution | execution.failed | 执行失败 |
| Execution | execution.interrupted | 执行中断 |
| Execution | execution.recovering | 执行恢复中 |
| Message | message.started | 消息开始 |
| Message | message.delta | 消息增量 |
| Message | message.completed | 消息完成 |
| Tool | tool.started | 工具开始 |
| Tool | tool.output.delta | 工具输出增量 |
| Tool | tool.completed | 工具完成 |
| Tool | tool.failed | 工具失败 |
| Approval | approval.requested | 请求审批 |
| Approval | approval.resolved | 审批已处理 |
| Plan | plan.updated | 计划更新 |
| Artifact | artifact.created | 产物创建 |
| Artifact | artifact.updated | 产物更新 |
| Usage | usage.updated | 用量更新 |

## 10.4 原生事件保留策略

每个事件至少保留：

- Runtime Type。
- Runtime Version。
- Adapter Version。
- Native Method / Event Type。
- Native Session / Turn / Item ID。
- 原始 payload（敏感字段脱敏后）。
- Canonical Event。
- Mapper Version。

建议原始事件和规范化事件分表存储，避免统一模型升级时丢失排查依据。

## 10.5 顺序与幂等

不同来源的事件可能重复、迟到或乱序。平台不能假设跨进程、跨 Runtime 存在全局严格顺序。

建议：

- Worker 为每个 Runtime Instance 生成单调递增 `workerSequence`。
- 原生事件如果带有序号则记录 `nativeSequence`。
- 使用 `(runtime_instance_id, native_event_id)` 或可稳定构造的幂等键去重。
- 事件入库使用唯一约束。
- UI 按 `receivedAt + workerSequence` 展示同一连接的观察顺序。
- 对 Delta 事件按原生顺序追加；缺失片段时标记 stream gap，不擅自拼接。
- 最终 Item / Turn Snapshot 作为最终内容的权威快照。

## 10.6 Event Mapper 设计

每个 Adapter 维护独立 Mapper：

```ts
export interface RuntimeEventMapper<TRaw = unknown> {
  canMap(raw: TRaw): boolean;
  map(raw: TRaw, context: EventMappingContext):
    CanonicalRuntimeEvent[];
}
```

Mapper 不执行数据库写入，不发通知，不处理审批决策。它只做确定性的事件转换。

---

# 11. 审批与权限治理

## 11.1 审批架构

```text
Runtime Native Request / Tool Gateway Call
                 │
                 ▼
          Approval Adapter
                 │
                 ▼
          Approval Broker
                 │
          Policy Evaluation
          /       |       \
     Auto Allow  Human    Auto Deny
          \       |       /
                 ▼
          Approval Decision
                 │
                 ▼
          Runtime Adapter / Tool Gateway
                 │
                 ▼
          Runtime Continues / Declines
```

## 11.2 ApprovalRequest 模型

```ts
export interface ApprovalRequest {
  approvalId: string;
  tenantId?: string;
  workspaceId?: string;
  agentId: string;
  agentSessionId: string;
  executionId: string;

  source: {
    runtimeType: RuntimeType;
    nativeRequestId?: string | number;
    nativeItemId?: string;
    nativeMethod?: string;
    toolCallId?: string;
  };

  action: {
    category:
      | "shell"
      | "file_write"
      | "network"
      | "external_tool"
      | "credential_access"
      | "unknown";
    summary: string;
    details: Record<string, unknown>;
    riskLevel: "low" | "medium" | "high" | "critical";
  };

  scope: "once" | "execution" | "session" | "workspace";
  status: "pending" | "approved" | "rejected" | "cancelled" | "expired";

  requestedAt: string;
  expiresAt?: string;
  resolvedAt?: string;
  decidedBy?: string;
  decisionReason?: string;
  policyVersion: string;
}
```

## 11.3 审批决策

统一决策：

```ts
type PlatformApprovalDecision =
  | { action: "approve_once" }
  | { action: "approve_scope"; scope: "execution" | "session" | "workspace" }
  | { action: "reject"; reason?: string }
  | { action: "cancel" };
```

Adapter 负责把平台决策转换为 Runtime 原生决策。若平台决策无法安全映射，应拒绝而不是扩大授权范围。

## 11.4 Codex 审批流程

- 捕获 Codex server-initiated request。
- 解析请求类型和可用 decisions。
- 保存 JSON-RPC request ID。
- 创建平台 ApprovalRequest。
- Approval Broker 判断策略。
- 将最终决策映射回 Codex 对应响应。
- 对无法识别的审批类型采取 fail-closed。
- 记录 `serverRequest/resolved` 和 Item 完成状态。

## 11.5 Pi 审批流程

Pi 的审批应优先放在平台控制的工具边界：

- Platform Tool Gateway 对外提供工具。
- Pi 通过受控 Extension / Tool 接入。
- Gateway 接收工具调用。
- Policy Engine 判定风险。
- 高风险动作等待 Approval Broker。
- 审批通过后才执行实际动作。
- 将结果返回 Pi。

不能仅靠 Pi 的系统提示词要求 Agent“先询问用户”，因为 Prompt 不是权限控制边界。

## 11.6 审批超时和撤销

| 场景 | 处理 |
|---|---|
| 用户未响应 | 到期后按策略拒绝或取消 |
| Execution 已结束 | 关闭未完成审批 |
| 用户取消任务 | 取消所有关联审批 |
| Runtime 连接断开 | 保留待处理审批，但暂停自动响应 |
| 审批后 Runtime 请求已失效 | 不重放旧审批，标记 stale |
| 同一请求重复到达 | 根据原生 request ID 幂等处理 |

---

# 12. 中断、超时与取消协议

## 12.1 三个概念必须分开

- **Interrupt**：要求 Agent 停止当前工作。
- **Cancel**：平台取消 Execution，不再接受后续结果。
- **Terminate**：强制结束 Runtime 进程或容器。

三者不是同义词。平台先尝试优雅中断，再根据策略强制终止。

## 12.2 统一中断接口

```ts
export interface InterruptInput {
  executionId: string;
  reason: "user_request" | "timeout" | "policy_violation" | "shutdown";
  requestedAt: string;
  gracePeriodMs: number;
}

export interface InterruptResult {
  accepted: boolean;
  mode: "native" | "best_effort" | "process_termination" | "unsupported";
  confirmedStopped?: boolean;
  details?: string;
}
```

## 12.3 Codex 中断

- 调用对应版本支持的 `turn/interrupt`。
- 等待 `turn/completed`，确认最终状态是否为 interrupted。
- 在宽限期内未收到终态，进入 reconciliation。
- 不得仅因 interrupt RPC 返回成功就把 Execution 标记为 INTERRUPTED。

## 12.4 Pi 中断

- SDK 模式通过当前 SDK 提供的 abort / session 控制能力实现，具体方法以类型声明为准。
- RPC 模式使用当前 RPC 协议支持的中断机制；若无等价命令，采用 best-effort 方案。
- 超过宽限期仍无法确认停止时，由 Worker Supervisor 终止受控进程。
- 终止后需检查是否留下未完成文件写入或外部副作用。

## 12.5 超时分层

| 超时 | 作用对象 | 超时动作 |
|---|---|---|
| Connection Timeout | 建立 Runtime 连接 | 连接失败并清理进程 |
| Initialize Timeout | 协议握手 | 关闭连接并记录兼容性错误 |
| Session Create Timeout | 创建原生会话 | 查询或清理不确定资源 |
| Submission Timeout | 提交输入 | 先查询命令是否已被接受，不直接重放 |
| Execution Timeout | Agent 执行 | 发起 interrupt |
| Approval Timeout | 等待审批 | 拒绝或取消 |
| Graceful Shutdown Timeout | 优雅停止 | 强制终止 |
| Worker Heartbeat Timeout | Worker 心跳 | 标记 Worker Suspect 并协调 |

---

# 13. 异常分类与错误处理

## 13.1 错误分类

```ts
export type RuntimeErrorCategory =
  | "configuration"
  | "authentication"
  | "authorization"
  | "protocol"
  | "transport"
  | "process"
  | "runtime"
  | "model_provider"
  | "rate_limit"
  | "context_limit"
  | "sandbox"
  | "approval"
  | "timeout"
  | "storage"
  | "unknown";
```

## 13.2 统一错误对象

```ts
export interface PlatformRuntimeError {
  code: string;
  category: RuntimeErrorCategory;
  message: string;
  retryable: boolean;
  retryAfterMs?: number;

  runtimeType: RuntimeType;
  adapterVersion: string;
  nativeCode?: string | number;
  nativeMessage?: string;

  executionId?: string;
  runtimeInstanceId?: string;

  details?: Record<string, unknown>;
  occurredAt: string;
}
```

## 13.3 推荐错误码

| 错误码 | 类别 | 是否可重试 | 处理 |
|---|---|---|---|
| RUNTIME_NOT_FOUND | configuration | 否 | 检查安装和 PATH |
| RUNTIME_VERSION_UNSUPPORTED | configuration | 否 | 升级或降级 Runtime |
| RUNTIME_AUTH_FAILED | authentication | 视情况 | 重新认证 |
| RUNTIME_PERMISSION_DENIED | authorization | 否 | 检查 Policy |
| RUNTIME_INIT_FAILED | protocol | 视情况 | 检查握手和版本 |
| RUNTIME_PROTOCOL_ERROR | protocol | 通常否 | 保存原始报文并隔离连接 |
| RUNTIME_CONNECTION_LOST | transport | 是 | 尝试重连并协调状态 |
| RUNTIME_PROCESS_EXITED | process | 视情况 | 收集 stderr 和 exit code |
| RUNTIME_EXECUTION_FAILED | runtime | 视错误 | 不盲目重试 |
| MODEL_RATE_LIMITED | rate_limit | 是 | 尊重 retry-after / backoff |
| MODEL_CONTEXT_EXCEEDED | context_limit | 条件可重试 | 压缩上下文后新执行 |
| SANDBOX_DENIED | sandbox | 否 | 调整授权或任务范围 |
| APPROVAL_REJECTED | approval | 否 | 结束当前动作 |
| APPROVAL_EXPIRED | approval | 否 | 取消待处理请求 |
| RUNTIME_TIMEOUT | timeout | 视情况 | interrupt / reconcile |
| RUNTIME_STATE_UNKNOWN | runtime | 否，需协调 | 禁止自动重放副作用 |
| RUNTIME_STORAGE_ERROR | storage | 视情况 | 检查会话和事件持久化 |

## 13.4 重试原则

重试分为三种：

1. **连接重试**：连接建立失败，可以指数退避重试。
2. **命令提交重试**：只有确认未被 Runtime 接受，或存在可靠幂等机制时才能重试。
3. **Agent 执行重试**：必须由 Harness / Orchestrator 决策，不能由 Adapter 自动重跑整个任务。

推荐退避：

```text
delay = min(baseDelay * 2^attempt, maxDelay) + jitter
```

对认证失败、权限拒绝、Schema 不兼容、用户拒绝审批，不应自动无限重试。

---

# 14. 恢复、重连与幂等协议

## 14.1 恢复目标

恢复不是简单重启进程，而是回答：

- Runtime 进程是否还存在？
- 原生 Session 是否持久化？
- 原 Execution 是否仍在执行？
- 输入是否已经被 Runtime 接受？
- 事件是否有缺口？
- 工具副作用是否已经发生？
- 能否安全继续、重新提交或只能人工处理？

## 14.2 恢复等级

| 等级 | 名称 | 说明 |
|---|---|---|
| R0 | No Recovery | 不能恢复，只能标记失败 |
| R1 | Reconnect | 进程仍在，仅恢复通信 |
| R2 | Session Resume | 重新连接或恢复原生 Session |
| R3 | Execution Reconcile | 查询原执行状态，确认是否完成 |
| R4 | Safe Replay | 在确认未执行且具备幂等保证时重新提交 |
| R5 | Workflow Resume | Orchestrator 从检查点继续整个任务图 |

Runtime Adapter 主要实现 R1-R4 的能力接口；R5 属于 Workflow / Orchestrator。

## 14.3 命令幂等

所有控制命令必须带：

```ts
interface RuntimeCommandEnvelope {
  commandId: string;
  idempotencyKey: string;
  executionId: string;
  runtimeInstanceId: string;
  commandType: string;
  createdAt: string;
  payload: unknown;
}
```

提交消息时的关键规则：

- 先持久化 Command。
- 再发送 Runtime。
- 收到响应后更新 Command 状态。
- 连接断开导致响应丢失时，Command 标记为 `UNKNOWN`。
- 优先查询 Runtime Session / Execution 状态。
- 无法确认时禁止自动重复发送可能产生副作用的消息。

Codex 和 Pi 的原生接口不一定提供与平台 idempotencyKey 对应的去重能力，因此平台不能声称原生调用天然幂等。

## 14.4 事件恢复

- Worker 每次启动分配新的 `worker_epoch`。
- 每个 Epoch 的 `worker_sequence` 从 1 开始。
- 数据库记录最后确认的事件位置。
- 重连后读取 Runtime 可提供的状态或历史。
- 若 Runtime 不支持按事件游标补发，则通过 Session/Turn Snapshot 对账。
- 无法恢复的 Delta 标记为 gap。
- 终态使用最终快照修正，而不是猜测丢失内容。

## 14.5 Recovery Coordinator 流程

```text
Worker Heartbeat Lost
        │
        ▼
Mark Runtime Instance SUSPECT
        │
        ▼
Check Process / Container
        │
   ┌────┴─────┐
   │          │
Alive       Dead
   │          │
Reconnect   Inspect Session Persistence
   │          │
   ▼          ▼
Reconcile   Can Resume?
   │        /       \
   ▼      Yes       No
Update     │         │
State      ▼         ▼
          Resume   Mark Needs Attention
```

## 14.6 恢复检查点

平台至少持久化：

- Agent / AgentVersion。
- RuntimeProfile 和版本。
- AgentSession 与 native Session Binding。
- Execution 输入摘要和 Context Snapshot ID。
- Workspace ID 和工作目录版本。
- ExecutionPolicySnapshot。
- 已发送命令和幂等键。
- 最后确认事件序号。
- 已创建 Artifact。
- 审批状态。
- Runtime 终态和错误信息。

---

# 15. Session、Thread 与上下文映射

## 15.1 Session 分层

```text
Platform AgentSession
  ├── Agent Definition Version
  ├── Runtime Profile
  ├── Runtime Session Binding
  │     ├── Native Runtime Type
  │     ├── Native Session ID
  │     └── Native Session Metadata
  ├── Execution History
  ├── Context Snapshot References
  └── Artifact References
```

## 15.2 Session Binding 表

| 字段 | 类型 | 说明 |
|---|---|---|
| id | UUID | Binding ID |
| agent_session_id | UUID | 平台 Session |
| runtime_instance_id | UUID | Runtime 实例 |
| runtime_type | varchar | codex / pi |
| native_session_id | varchar | Thread ID / Pi Session ID |
| native_session_kind | varchar | thread / session |
| native_storage_ref | text | 受控会话存储引用 |
| runtime_version | varchar | Runtime 版本 |
| adapter_version | varchar | Adapter 版本 |
| status | varchar | active / stale / archived |
| created_at | timestamptz | 创建时间 |
| updated_at | timestamptz | 更新时间 |

唯一性建议：`(runtime_type, native_session_id, runtime_instance_scope)`，具体 scope 依 Runtime ID 是否全局唯一决定。

## 15.3 上下文职责划分

- 平台 Context Builder：负责企业知识、任务上下文、权限过滤、项目上下文。
- Runtime Session：负责 Runtime 原生对话历史和内部上下文管理。
- Runtime Adapter：负责将平台 Context Snapshot 转换为 Runtime 输入。
- Runtime 不应成为企业上下文治理的唯一事实来源。

上下文注入需要记录 Snapshot ID、内容摘要、来源和访问权限，便于审计与复现。

## 15.4 上下文压缩

Runtime 可能有自己的 Compaction 机制。平台应：

- 记录 Runtime 发出的 Compaction 事件（如可观察）。
- 记录平台上下文快照版本。
- 不在 Adapter 内实现跨 Runtime 的统一压缩算法。
- 不把 Runtime Compaction 误认为平台知识归档。
- 重要 Artifact 和业务事实必须独立持久化。

---

# 16. Tools、Skills 与文件系统边界

## 16.1 三种工具归属

| 类型 | 管理方 | 示例 |
|---|---|---|
| Runtime Native Tools | Runtime | Codex 命令执行、Pi 内置工具 |
| Platform Tools | Tool Gateway | 企业 ERP 查询、订单查询、内部 API |
| Extension Tools | Runtime Extension / Plugin | Pi Extension、自定义工具 |

## 16.2 工具接入原则

- 企业业务工具优先走 Platform Tool Gateway。
- 高风险工具必须经过 Policy Engine。
- 工具输入输出均需 Schema 校验。
- 凭据由平台 Secrets Service 注入，不放在 Prompt。
- 记录 ToolCall、审批、执行结果和副作用。
- 具备副作用的工具应支持业务幂等键。
- Runtime Native Tools 必须受 Workspace / Sandbox 限制。

## 16.3 Skills 处理

Skill 是能力说明和工作流程指令，不是安全边界。

平台负责：

- Skill Registry。
- Skill Version。
- Skill 权限声明。
- Skill 依赖检查。
- Skill 内容装配。
- Skill 版本审计。

Adapter 负责把已授权 Skill 转换为 Runtime 可识别的资源、Prompt 或文件。不同 Runtime 的 Skill 发现和加载方式应由独立 `SkillProvider` 处理，不能假设一个 Markdown 文件放到相同目录就能被所有 Runtime 正确识别。

## 16.4 Workspace 规范

每个 Execution 必须绑定明确的 Workspace：

```text
/workspaces/{workspace_id}/
  ├── input/
  ├── work/
  ├── output/
  ├── artifacts/
  └── .platform/
```

要求：

- Workspace 根路径由平台分配。
- Runtime 的 cwd 指向受控目录。
- 不允许跨 Workspace 任意读写。
- Artifact 上传前执行文件类型、大小和路径校验。
- 防止符号链接逃逸和路径穿越。
- 对网络、Shell、凭据访问进行单独治理。
- 任务结束后按保留策略归档或销毁临时环境。

---

# 17. 进程管理、隔离与资源治理

## 17.1 Worker 模式

建议 Runtime Worker 独立于 API 进程：

```text
API Server
   │ command queue
   ▼
Runtime Worker Supervisor
   ├── Worker A
   │    └── Codex App Server Process
   ├── Worker B
   │    └── Pi RPC Process
   └── Worker C
        └── Pi SDK Runtime
```

V1 可先用一个 Worker 服务管理多个隔离子进程；当资源与安全要求提高时，再升级为每个 Runtime Instance 一个容器或独立沙箱。

## 17.2 Process Supervisor 职责

- 进程启动和退出码管理。
- stdout / stderr 分流。
- 心跳与健康状态。
- 资源限制。
- 优雅关闭和强制终止。
- 子进程孤儿清理。
- 重启策略。
- Runtime Version 检查。
- 工作目录和环境变量白名单。
- 敏感信息脱敏。

## 17.3 不要把 stdout 当普通日志

Codex stdio JSON-RPC 和 Pi RPC 都可能使用 stdout 作为协议通道。

- stdout：协议数据，必须保持纯净。
- stderr：诊断日志。
- Worker 自身日志：独立 Logger。
- 任何调试输出不得写入协议 stdout。
- JSONL Parser 必须处理超长行、半包、编码错误和进程提前退出。

## 17.4 资源治理

每个 Runtime Instance 配置：

- CPU 限额。
- Memory 限额。
- 最大执行时长。
- 最大并发数。
- 最大 stdout/stderr 缓冲。
- 最大单事件大小。
- 最大输入上下文大小。
- Workspace 磁盘配额。
- 网络访问策略。

---

# 18. 数据库模型

以下为 V1 建议表结构。字段可按现有 Database Architecture 调整。

## 18.1 runtime_profiles

| 字段 | 类型 | 说明 |
|---|---|---|
| id | uuid | 主键 |
| name | varchar(100) | Profile 名称 |
| runtime_type | varchar(50) | codex / pi |
| integration_mode | varchar(50) | app_server / sdk / rpc |
| launch_config | jsonb | 启动参数模板（不含秘密） |
| version_constraint | varchar(100) | 版本约束 |
| enabled | boolean | 是否启用 |
| created_at | timestamptz | 创建时间 |
| updated_at | timestamptz | 更新时间 |

## 18.2 runtime_instances

| 字段 | 类型 | 说明 |
|---|---|---|
| id | uuid | 主键 |
| runtime_profile_id | uuid | Profile |
| runtime_type | varchar(50) | Runtime 类型 |
| adapter_version | varchar(50) | Adapter 版本 |
| native_version | varchar(100) | Runtime 版本 |
| worker_id | varchar(100) | Worker |
| process_id | bigint | OS PID |
| status | varchar(30) | 实例状态 |
| capabilities | jsonb | 能力快照 |
| workspace_id | uuid | Workspace |
| started_at | timestamptz | 启动时间 |
| stopped_at | timestamptz | 停止时间 |
| last_heartbeat_at | timestamptz | 心跳 |
| metadata | jsonb | 非敏感元数据 |

## 18.3 runtime_session_bindings

| 字段 | 类型 | 说明 |
|---|---|---|
| id | uuid | 主键 |
| agent_session_id | uuid | 平台 Session |
| runtime_instance_id | uuid | Runtime Instance |
| runtime_type | varchar(50) | Runtime |
| native_session_id | varchar(255) | 原生 Session ID |
| native_session_kind | varchar(50) | thread / session |
| native_storage_ref | text | 原生存储引用 |
| status | varchar(30) | 状态 |
| runtime_version | varchar(100) | Runtime 版本 |
| adapter_version | varchar(50) | Adapter 版本 |
| created_at | timestamptz | 创建时间 |
| updated_at | timestamptz | 更新时间 |

## 18.4 runtime_executions

| 字段 | 类型 | 说明 |
|---|---|---|
| id | uuid | Execution ID |
| agent_session_id | uuid | Agent Session |
| runtime_instance_id | uuid | Runtime Instance |
| native_execution_id | varchar(255) | 原生 Turn / Run ID |
| status | varchar(30) | 执行状态 |
| input_snapshot_id | uuid | 输入快照 |
| policy_snapshot_id | uuid | 策略快照 |
| command_id | uuid | 提交命令 |
| started_at | timestamptz | 开始时间 |
| completed_at | timestamptz | 完成时间 |
| error_code | varchar(100) | 错误码 |
| error_details | jsonb | 错误详情 |

## 18.5 runtime_events

| 字段 | 类型 | 说明 |
|---|---|---|
| id | uuid | Event ID |
| runtime_instance_id | uuid | Runtime Instance |
| agent_session_id | uuid | Agent Session |
| execution_id | uuid | Execution |
| event_type | varchar(100) | Canonical 类型 |
| schema_version | varchar(30) | Schema 版本 |
| worker_epoch | varchar(100) | Worker 启动代次 |
| worker_sequence | bigint | Worker 序号 |
| native_event_key | varchar(255) | 原生幂等键 |
| native_method | varchar(255) | 原生方法/事件 |
| native_payload | jsonb | 脱敏后的原始数据 |
| canonical_payload | jsonb | 规范化数据 |
| occurred_at | timestamptz | 原生时间 |
| received_at | timestamptz | 接收时间 |

建议唯一索引：`(runtime_instance_id, worker_epoch, worker_sequence)`；若有可靠 native_event_key，再增加相应唯一约束。

## 18.6 runtime_commands

| 字段 | 类型 | 说明 |
|---|---|---|
| id | uuid | Command ID |
| runtime_instance_id | uuid | Runtime |
| execution_id | uuid | Execution |
| command_type | varchar(50) | start / interrupt / approve / close |
| idempotency_key | varchar(255) | 幂等键 |
| status | varchar(30) | pending / sent / acknowledged / unknown / failed |
| payload | jsonb | 命令参数 |
| response | jsonb | 响应摘要 |
| created_at | timestamptz | 创建时间 |
| sent_at | timestamptz | 发送时间 |
| completed_at | timestamptz | 完成时间 |

## 18.7 runtime_approvals

| 字段 | 类型 | 说明 |
|---|---|---|
| id | uuid | Approval ID |
| execution_id | uuid | Execution |
| runtime_instance_id | uuid | Runtime |
| native_request_id | varchar(255) | 原生请求 ID |
| action_category | varchar(50) | shell / file / network |
| action_details | jsonb | 脱敏详情 |
| risk_level | varchar(20) | 风险等级 |
| scope | varchar(30) | once / execution / session |
| status | varchar(30) | pending / approved / rejected |
| decided_by | uuid | 决策者 |
| policy_version | varchar(50) | 策略版本 |
| expires_at | timestamptz | 过期时间 |
| resolved_at | timestamptz | 处理时间 |

## 18.8 数据库约束与索引

- 所有事件表按时间和租户/Workspace 维度规划索引。
- 大体量事件表预留按月分区能力。
- `native_payload` 需要大小上限和敏感字段脱敏。
- Session Binding 的 native ID 不应单独假定全局唯一。
- Command 的 idempotency_key 在合理 scope 内唯一。
- Approval 的 native_request_id 在 Runtime Instance 范围内唯一。
- 事件表只追加，不通过覆盖原始事件来“修复”历史。
- 业务状态通过状态迁移记录更新，审计事件保留完整轨迹。

---

# 19. 内部 API 与消息协议

## 19.1 Runtime Control API

| Method | Path | 说明 |
|---|---|---|
| POST | `/api/runtime-instances` | 创建 Runtime Instance |
| GET | `/api/runtime-instances/:id` | 查询实例 |
| POST | `/api/runtime-instances/:id/health-check` | 健康检查 |
| POST | `/api/runtime-instances/:id/close` | 关闭实例 |
| POST | `/api/agent-sessions/:id/runtime-session` | 创建原生会话 |
| POST | `/api/agent-sessions/:id/runtime-session/resume` | 恢复原生会话 |
| POST | `/api/agent-sessions/:id/executions` | 提交执行 |
| GET | `/api/executions/:id` | 查询执行 |
| POST | `/api/executions/:id/interrupt` | 中断执行 |
| POST | `/api/approvals/:id/resolve` | 处理审批 |
| GET | `/api/executions/:id/events` | 查询事件 |

这些 API 由平台 Application 层暴露；Runtime Adapter 本身不直接暴露给浏览器。

## 19.2 Worker 内部消息

建议统一消息 Envelope：

```ts
interface WorkerMessage<T = unknown> {
  messageId: string;
  messageType: string;
  schemaVersion: string;
  workerId: string;
  runtimeInstanceId: string;
  correlationId: string;
  causationId?: string;
  createdAt: string;
  payload: T;
}
```

命令类型：

- `runtime.create`
- `runtime.attach`
- `session.create`
- `session.resume`
- `execution.submit`
- `execution.interrupt`
- `approval.resolve`
- `session.close`
- `runtime.close`
- `runtime.reconcile`

事件类型：

- `runtime.ready`
- `runtime.disconnected`
- `session.created`
- `execution.accepted`
- `execution.event`
- `execution.terminal`
- `approval.requested`
- `runtime.error`
- `runtime.exited`

## 19.3 API 与 Worker 解耦

API 服务不应直接持有 ChildProcess 或 Pi SDK Session。API 负责持久化命令并投递队列；Worker 消费命令并执行；Worker 回传事件；API 查询数据库并向客户端推送。

---

# 20. Monorepo 目录与依赖约束

建议在上一份 Monorepo 基础上，保持 Package 数量适中：

```text
apps/
  api/
  runtime-worker/

packages/
  agent-platform/
  runtime-contract/
  runtime-manager/
  runtime-adapters/
    codex/
    pi/
  harness/
  event-system/
  artifact/
  workspace/
  database/
  shared/

```

若项目现有结构采用单一 `packages/runtime-adapters`，Codex 和 Pi 可先作为其子目录，不必在 V1 过度拆包。

## 20.1 Package 职责

| Package | 职责 |
|---|---|
| runtime-contract | 类型、Schema、错误码、Capability |
| runtime-manager | Adapter Registry、Runtime Instance 管理 |
| runtime-adapters/codex | Codex App Server Client / Mapper |
| runtime-adapters/pi | Pi SDK / RPC Driver / Mapper |
| harness | Policy、Approval、Timeout、Recovery |
| event-system | Event Store、Publisher、Consumer |
| workspace | Workspace / Sandbox 管理 |
| artifact | Artifact 存储和版本 |
| database | Schema、Repository、Migration |
| runtime-worker | 子进程管理和命令消费 |

## 20.2 依赖规则

```text
runtime-contract
    ▲
    │
runtime-adapters
    ▲
    │
runtime-manager
    ▲
    │
harness / agent-platform / orchestrator
```

- `runtime-contract` 不依赖任何具体 Runtime SDK。
- Codex Adapter 不依赖 Pi SDK。
- Pi Adapter 不依赖 Codex JSON-RPC Client。
- Harness 只依赖 Runtime Contract，不依赖 Codex/Pi 原生类型。
- Orchestrator 不直接 import Adapter 实现。
- Worker 负责装配 Adapter、Runtime Manager 和 Process Supervisor。
- Native 类型只允许出现在对应 Adapter 包内。
- 对外导出的类型必须稳定，避免泄漏第三方包的内部类型。

---

# 21. 核心接口 TypeScript 草案

## 21.1 RuntimeType

```ts
export type RuntimeType =
  | "codex"
  | "pi"
  | "claude_code"
  | "agno"
  | "custom";
```

## 21.2 Runtime Adapter Registry

```ts
export interface RuntimeAdapterFactory {
  runtimeType: RuntimeType;
  integrationMode: string;
  create(config: RuntimeAdapterConfig): RuntimeAdapter;
}

export class RuntimeAdapterRegistry {
  private factories = new Map<string, RuntimeAdapterFactory>();

  register(factory: RuntimeAdapterFactory): void {
    const key = `${factory.runtimeType}:${factory.integrationMode}`;
    if (this.factories.has(key)) {
      throw new Error(`Adapter already registered: ${key}`);
    }
    this.factories.set(key, factory);
  }

  resolve(runtimeType: RuntimeType, mode: string): RuntimeAdapterFactory {
    const key = `${runtimeType}:${mode}`;
    const factory = this.factories.get(key);
    if (!factory) {
      throw new Error(`Adapter not found: ${key}`);
    }
    return factory;
  }
}
```

## 21.3 Runtime Event Sink

```ts
export interface RuntimeEventSink {
  publish(event: CanonicalRuntimeEvent): Promise<void>;
  publishBatch(events: CanonicalRuntimeEvent[]): Promise<void>;
}
```

Adapter 可以在内存中产生事件，但必须由 Worker Event Pipeline 负责持久化和投递。不要让 Adapter 同时承担数据库、SSE 和审计职责。

## 21.4 Approval Handler

```ts
export interface RuntimeApprovalHandler {
  onApprovalRequested(
    request: NativeApprovalRequest
  ): Promise<NativeApprovalResolution>;
}
```

此接口由 Adapter 到 Approval Broker 的桥接层实现。审批策略和用户身份验证仍属于平台治理模块。

## 21.5 Runtime Process Driver

```ts
export interface RuntimeProcessDriver {
  start(config: RuntimeLaunchConfig): Promise<ProcessHandle>;
  write(handle: ProcessHandle, data: string): Promise<void>;
  onStdout(
    handle: ProcessHandle,
    listener: (chunk: Uint8Array) => void
  ): Unsubscribe;
  onStderr(
    handle: ProcessHandle,
    listener: (chunk: Uint8Array) => void
  ): Unsubscribe;
  onExit(
    handle: ProcessHandle,
    listener: (exit: ProcessExit) => void
  ): Unsubscribe;
  terminate(
    handle: ProcessHandle,
    options: TerminateOptions
  ): Promise<void>;
}
```

SDK Adapter 可以不使用 Process Driver，但仍必须由 Worker Supervisor 管理其资源和生命周期。

---

# 22. 关键时序流程

## 22.1 创建 Runtime 并执行任务

```text
Client       API        Harness      Runtime Manager      Worker       Runtime
  |           |             |               |                |             |
  | Create    |             |               |                |             |
  |---------->| Validate    |               |                |             |
  |           |------------>| Resolve       |                |             |
  |           |             |-------------->| Allocate       |             |
  |           |             |               |--------------->| Spawn       |
  |           |             |               |                |------------>|
  |           |             |               |                | Initialize  |
  |           |             |               |                |<------------|
  |           |             |               |                | Create Sess |
  |           |             |               |                |------------>|
  |           |             |               |                |<------------|
  |           |             |               |                | Submit      |
  |           |             |               |                |------------>|
  |           |             |               |                | Events      |
  |           |<------------ Event / Status |<---------------|<------------|
  |<----------| Stream      |               |                |             |
```

## 22.2 Codex 审批时序

```text
Codex App Server
   │ item/commandExecution/requestApproval
   ▼
Codex Adapter
   │ NativeApprovalRequest
   ▼
Approval Broker
   │ create ApprovalRequest
   ▼
Policy Engine
   ├── auto allow ───────────────┐
   ├── auto deny ────────────────┤
   └── human approval            │
          │                      │
          ▼                      │
       User UI                   │
          │ decision             │
          └──────────────────────┤
                                 ▼
                         Codex Adapter
                                 │ JSON-RPC response
                                 ▼
                         Codex App Server
                                 │
                                 ▼
                         Item completed
```

## 22.3 Pi 工具审批时序

```text
Pi Agent
   │ Tool Call
   ▼
Platform Tool Extension
   │
   ▼
Tool Gateway
   │ Policy Check
   ├── Low Risk ───────────────> Execute Tool
   │
   └── High Risk
          │
          ▼
     Approval Broker
          │
       User Decision
          │
          ├── Approve ─────────> Execute Tool
          └── Reject ──────────> Return Denied Result
```

## 22.4 Worker 崩溃恢复

```text
Worker Supervisor
      │ heartbeat lost
      ▼
Runtime Manager
      │ mark suspect
      ▼
Recovery Coordinator
      │ inspect process
      ├── alive -> reconnect
      │             │
      │             ▼
      │          reconcile native state
      │
      └── dead -> inspect session persistence
                    │
                    ├── resumable -> new worker + resume session
                    ├── safe replay -> submit with dedupe protection
                    └── unknown side effects -> NEEDS_ATTENTION
```

---

# 23. 安全设计

## 23.1 安全边界

| 边界 | 必须控制 |
|---|---|
| API -> Worker | 身份认证、命令签名/可信通道、消息校验 |
| Worker -> Runtime | 进程隔离、环境变量白名单、目录限制 |
| Runtime -> Workspace | 文件访问、路径穿越、符号链接 |
| Runtime -> Network | 域名白名单、出站代理、连接审计 |
| Runtime -> Tool Gateway | Tool Schema、身份上下文、策略判断 |
| Runtime -> Secrets | 最小权限、短期凭据、禁止写入 Prompt |
| Runtime -> Event Store | 大小限制、敏感数据脱敏 |
| Approval -> Runtime | 请求绑定、过期检查、幂等回复 |

## 23.2 不可信输入

以下均视为不可信数据：

- 用户 Prompt。
- Runtime 原生事件 payload。
- Agent 生成的文件名和路径。
- Tool 参数。
- Skill 内容。
- 从外部网页或文档提取的内容。
- Runtime 返回的错误详情。

事件 payload 不能被当作系统指令执行；工具结果不能绕过 Schema 校验。

## 23.3 凭据管理

- API Key 不写入 AgentDefinition 或 Skill。
- Worker 通过 Secrets Service 获取短期凭据。
- 不将完整环境变量写入日志。
- Runtime 需要访问的服务按 Agent / Workspace / Execution 授权。
- 凭据轮换后需要有明确的 Runtime 重新加载策略。

## 23.4 审批不是沙箱

审批用于控制授权决策；Sandbox 用于限制实际执行范围。二者必须同时存在。即使用户批准某次命令，也不能突破操作系统层面的资源隔离和 Workspace 边界。

---

# 24. 可观测性与运维

## 24.1 日志字段

统一结构化日志字段：

- timestamp
- level
- service
- worker_id
- runtime_instance_id
- runtime_type
- adapter_version
- native_version
- agent_id
- agent_session_id
- execution_id
- command_id
- correlation_id
- native_method
- error_code

禁止把完整 Prompt、密钥、访问令牌和敏感文件内容写入普通日志。

## 24.2 Metrics

| Metric | 说明 |
|---|---|
| runtime_instance_count | Runtime 实例数 |
| runtime_start_duration_ms | 启动耗时 |
| runtime_initialize_duration_ms | 握手耗时 |
| runtime_connection_errors_total | 连接错误数 |
| runtime_process_exit_total | 进程退出数 |
| runtime_execution_duration_ms | 执行耗时 |
| runtime_execution_failed_total | 执行失败数 |
| runtime_approval_wait_duration_ms | 审批等待时间 |
| runtime_event_ingest_lag_ms | 事件入库延迟 |
| runtime_event_deduplicated_total | 去重事件数 |
| runtime_recovery_total | 恢复次数 |
| runtime_orphan_process_total | 孤儿进程数 |

## 24.3 Trace

一次任务至少关联：

```text
mission_id
  └── task_id
       └── execution_id
            ├── runtime_instance_id
            ├── command_id
            ├── approval_id
            ├── tool_call_id
            └── artifact_id
```

Trace 应贯穿 API、Queue、Worker、Adapter、Tool Gateway 和 Artifact Service。

---

# 25. 测试策略与验收标准

## 25.1 测试层级

| 测试类型 | 内容 |
|---|---|
| Contract Tests | 所有 Adapter 实现统一 Runtime Contract |
| Schema Tests | Native Request / Event Schema 校验 |
| Mapper Tests | 原生事件映射正确性 |
| Protocol Tests | JSON-RPC / JSONL framing |
| Lifecycle Tests | create / resume / send / interrupt / close |
| Approval Tests | 请求、决策、超时、重复请求 |
| Recovery Tests | Worker 崩溃、断线、重连、Session 恢复 |
| Security Tests | 路径穿越、权限绕过、敏感日志 |
| Load Tests | 并发 Runtime、事件吞吐和内存 |
| Compatibility Tests | 不同 Runtime 版本矩阵 |

## 25.2 Adapter Contract Test

每个 Adapter 必须通过：

1. 能探测 Runtime 安装和版本。
2. 能返回 Capability Snapshot。
3. 能创建 Runtime Instance。
4. 能创建或恢复 Session（如声明支持）。
5. 能提交一条文本输入。
6. 能持续接收事件。
7. 能产生 Execution 终态。
8. 能中断执行，或明确声明降级能力。
9. 能正确关闭并释放资源。
10. 原生错误能够映射为 PlatformRuntimeError。
11. 事件重复到达不会重复创建业务记录。
12. 进程异常退出能够被 Supervisor 检测。

## 25.3 V1 验收标准

| 项目 | 验收标准 |
|---|---|
| Codex 接入 | 能初始化 App Server、创建/恢复 Thread、提交 Turn、消费事件 |
| Pi RPC 接入 | 能启动 Pi RPC、提交消息、解析事件并关闭进程 |
| Pi SDK 接入 | 如纳入 V1，能创建 Session、订阅事件、执行 prompt 并 dispose |
| 统一接口 | Orchestrator 不需要依赖 Codex/Pi 原生类型 |
| Session 映射 | 平台 Session 与 Runtime Native Session 正确绑定 |
| Event Mapping | 文本、工具、审批、终态事件可统一呈现 |
| Approval | Codex 原生审批能闭环；Pi 受控工具能走平台审批 |
| Interrupt | 能请求中断并根据 Runtime 结果确认终态 |
| Recovery | 能识别连接丢失、执行状态不确定和不可恢复场景 |
| Audit | 能追踪执行、审批、命令和原始事件 |
| Security | Worker 与 Runtime 进程不共享不受控权限 |
| Compatibility | 记录 Runtime 和 Adapter 版本，版本升级有测试门禁 |

## 25.4 故障注入测试

必须覆盖：

- Runtime 启动后立即退出。
- 初始化握手超时。
- JSONL 半包、超长行、非法 JSON。
- stdout 混入非协议文本。
- Runtime 执行中断网。
- Runtime 执行中 Worker 被杀。
- 审批请求重复到达。
- 审批响应发送后连接断开。
- 用户取消时 Runtime 正在执行工具。
- 事件重复、迟到、乱序。
- 文件已写入但终态事件丢失。
- Session 文件损坏或不可访问。
- Runtime 版本升级导致字段变化。

---

# 26. 分阶段实施计划

## 26.1 V1.0：统一接入与单 Agent 执行

目标：建立稳定的 Runtime Contract，跑通 Codex 和 Pi 的单 Agent 执行。

| 顺序 | 建设项 | 交付内容 | 验收 |
|---|---|---|---|
| 1 | Runtime Contract | RuntimeAdapter、Handle、Message、Result、Error | 编译通过、Contract Test |
| 2 | Runtime Capability | Capability Schema、Resolver | 可判断必需能力 |
| 3 | Process Driver | 子进程启动、stdout/stderr、退出管理 | 能管理 Codex/Pi 进程 |
| 4 | Codex JSON-RPC Client | request/response/notification/server request | 握手与请求稳定 |
| 5 | Codex Adapter | Thread/Turn/Item 映射 | 完成一次真实任务 |
| 6 | Pi RPC Client | JSONL Reader/Writer | 完成一次真实任务 |
| 7 | Pi RPC Adapter | Prompt/Event/Session 映射 | 完成一次真实任务 |
| 8 | Event Mapper | Canonical Event | UI 可统一展示 |
| 9 | Session Binding | 原生 ID 与平台 ID 绑定 | 可恢复会话 |
| 10 | Basic Approval | Codex 原生审批桥接 | 审批闭环 |
| 11 | Artifact Integration | 输出文件与 diff 采集 | 产物可追踪 |
| 12 | Observability | 日志、Metrics、Trace | 可诊断故障 |

V1.0 可先不实现 Pi SDK Adapter；保留其接口位置，在确有同进程扩展需求时增加。

## 26.2 V1.1：治理增强与执行恢复

| 建设项 | 功能 |
|---|---|
| Approval Broker | 统一审批策略、审批范围和过期 |
| Tool Gateway | 统一企业工具权限与执行 |
| Interrupt Controller | 统一中断、超时和强制终止 |
| Recovery Coordinator | 断线重连、Session 恢复、状态对账 |
| Command Idempotency | 命令幂等和未知状态处理 |
| Event Replay | 事件回放和快照重建 |
| Runtime Pool | Runtime 资源池与并发控制 |
| Pi SDK Adapter | 深度 SDK 集成（按需要） |

## 26.3 V1.2：企业级 Runtime 治理

| 建设项 | 功能 |
|---|---|
| Runtime Policy | 按 Agent / Workspace / Team 配置策略 |
| Runtime Version Governance | 版本锁定、升级、回滚 |
| Capability Governance | Agent 所需能力与 Runtime 能力匹配 |
| Cost Governance | Token、模型、工具、运行时间成本 |
| Evaluation Hooks | 任务质量评估和执行过程评估 |
| Multi-Worker Scheduling | Worker 池、队列和资源调度 |
| Security Hardening | 网络代理、凭据、沙箱、审计 |
| Additional Adapters | Claude Code、Agno、自研 Runtime |

## 26.4 推荐开发顺序

不要先开发所有 Runtime Adapter，再回头定义统一协议。正确顺序：

1. Contract + Capability + Error Model。
2. JSON-RPC / JSONL Transport 基础组件。
3. Codex Adapter 最小闭环。
4. Pi RPC Adapter 最小闭环。
5. Canonical Event + Session Binding。
6. Approval Bridge。
7. Interrupt + Recovery。
8. Worker Supervisor + Security Hardening。
9. Contract Test / Compatibility Matrix。
10. 再扩展 Pi SDK、Claude Code、Agno。

---

# 27. 技术决策记录

## ADR-001：统一接口不等于统一原生能力

**决策：** 平台定义统一 Contract，使用 Capability 表达支持程度。

**原因：** Codex 与 Pi 的原生生命周期和审批能力不同。伪造能力会导致治理漏洞。

## ADR-002：Codex 优先采用 App Server

**决策：** 产品化集成使用 Codex App Server；自动化脚本或 CI 类任务可评估 Codex SDK/CLI 方案。

**原因：** App Server 面向富客户端集成，具备会话、事件和审批交互能力。

## ADR-003：Pi V1 优先 RPC

**决策：** 首先采用 Pi RPC 子进程模式，SDK 作为可选 Adapter。

**原因：** 进程隔离、跨语言接入和故障治理更容易与 Codex 统一。

## ADR-004：Runtime Worker 独立于 API

**决策：** API 不直接持有 Runtime 子进程或 SDK Session。

**原因：** 避免 API 重启导致执行中断，并降低进程资源和安全耦合。

## ADR-005：平台 Session 与 Native Session 分离

**决策：** 永远通过 RuntimeSessionBinding 关联。

**原因：** 一个平台会话未来可能切换 Runtime、分支或重建原生会话。

## ADR-006：Approval Broker 归平台所有

**决策：** 审批记录、审批人、策略和授权范围由平台管理。

**原因：** 原生 Runtime 的审批语义不等同企业权限模型。

## ADR-007：Runtime Event 原始数据与 Canonical Event 双轨存储

**决策：** 保留脱敏原始事件和规范化事件。

**原因：** 便于协议升级、排查和重新映射。

## ADR-008：恢复采用 Reconcile First

**决策：** 连接断开后先对账，再决定恢复或重放。

**原因：** 避免重复执行具有外部副作用的任务。

---

# 28. 风险与待验证事项

| 风险 | 影响 | 应对 |
|---|---|---|
| Codex App Server 协议随版本变化 | Adapter 不兼容 | 固定版本、生成 Schema、兼容性测试 |
| Codex 实验性接口变化 | 生产不稳定 | V1 不依赖实验性能力作为关键路径 |
| Pi RPC 事件与 SDK 事件不同 | 事件丢失或错误映射 | 独立 Decoder 和 Mapper |
| Pi 原生工具绕过审批 | 权限治理失效 | 受限工具集、Sandbox、Tool Gateway |
| Runtime 进程断线但任务仍执行 | 重复执行副作用 | Reconcile First |
| Session 持久化不完整 | 无法恢复上下文 | Session Binding + Snapshot + 验收 |
| 事件流丢失 | UI 和审计不一致 | Event Store、Snapshot、Gap 标记 |
| 子进程 stdout 污染 | 协议解析失败 | stdout 专用协议通道 |
| Worker 崩溃产生孤儿进程 | 资源泄漏 | Supervisor、Process Group、容器 |
| 原生能力差异过大 | 统一接口膨胀 | Capability + Native Extension |
| 版本升级破坏会话格式 | 历史会话不可恢复 | 版本记录、迁移和回滚策略 |

## 28.1 开发前必须验证的项目

- Codex 当前目标版本的 App Server 方法和事件 Schema。
- Codex 对不同审批类型返回的 `availableDecisions`。
- Codex Thread Resume 与进程重启后的行为。
- Pi 当前版本 RPC 的完整命令与事件协议。
- Pi RPC 是否提供足够的 Session 持久化控制。
- Pi SDK 中中断、队列消息和 Session 替换的具体 API。
- Pi 内置工具与 Extension 工具的权限控制边界。
- Windows、macOS、Linux 的子进程和 Sandbox 差异。
- 目标部署环境的 Runtime 进程回收和 Workspace 清理机制。

这些内容必须通过目标版本的官方文档、实际安装包和集成测试确认，不应以旧版本示例作为永久接口。

---

# 29. 官方参考资料

以下资料用于核对 Runtime 原生能力。实施时应优先选择项目实际锁定版本对应的文档和源码。

## 29.1 Codex

- Codex App Server 文档：<https://developers.openai.com/codex/app-server/>
- Codex App Server 协议与示例：<https://github.com/openai/codex/tree/main/codex-rs/app-server>
- OpenAI：Unlocking the Codex harness: how we built the App Server：<https://openai.com/index/unlocking-the-codex-harness/>
- Codex SDK 文档：<https://developers.openai.com/codex/sdk/>

重点核对：

- JSON-RPC 握手和 Transport。
- Thread / Turn / Item 生命周期。
- Server-initiated Requests。
- Command / File Change / Permission Approval。
- Turn Interrupt 与终态事件。
- 版本生成的 TypeScript / JSON Schema。

## 29.2 Pi

- Pi Monorepo：<https://github.com/badlogic/pi-mono>
- Pi Coding Agent SDK 文档：<https://github.com/badlogic/pi-mono/blob/main/packages/coding-agent/docs/sdk.md>
- Pi RPC 文档：<https://github.com/badlogic/pi-mono/blob/main/packages/coding-agent/docs/rpc.md>
- Pi Agent Core：<https://github.com/badlogic/pi-mono/tree/main/packages/agent>

重点核对：

- `createAgentSession` 与 `SessionManager`。
- SDK Session 生命周期与 `dispose()`。
- Session 持久化、分支和活动叶节点。
- `runRpcMode` 与 `pi --mode rpc`。
- JSONL framing。
- Agent / Turn / Message / Tool Execution 事件。
- Extension / Tool 权限治理方式。

---

# 附录 A：V1 最小接口清单

| 接口 | V1 必须 | 说明 |
|---|---|---|
| `probe()` | 是 | 检查 Runtime 可用性 |
| `getCapabilities()` | 是 | 返回能力快照 |
| `createRuntime()` | 是 | 启动并初始化 |
| `attachRuntime()` | 建议 | 对已有实例重新绑定 |
| `createSession()` | 是 | 创建原生会话 |
| `resumeSession()` | 是/按能力 | 恢复原生会话 |
| `sendMessage()` | 是 | 提交输入 |
| `interrupt()` | 是/按能力 | 中断或返回降级结果 |
| `resolveApproval()` | 是/按能力 | 原生审批桥接 |
| `getExecutionStatus()` | 是 | 状态对账 |
| `closeSession()` | 是 | 释放 Session 资源 |
| `closeRuntime()` | 是 | 关闭 Runtime |
| `dispose()` | 是 | 清理 Adapter 资源 |

# 附录 B：V1 交付物清单

- [ ] Runtime Contract TypeScript 类型
- [ ] Zod Runtime Schema
- [ ] Runtime Capability Schema
- [ ] Runtime Error Code Registry
- [ ] Runtime Adapter Registry
- [ ] Runtime Process Driver
- [ ] JSON-RPC Client
- [ ] JSONL Reader / Writer
- [ ] Codex App Server Adapter
- [ ] Pi RPC Adapter
- [ ] Pi SDK Adapter（可选）
- [ ] Codex Event Mapper
- [ ] Pi Event Mapper
- [ ] Session Binding Repository
- [ ] Runtime Event Store
- [ ] Runtime Command Store
- [ ] Approval Bridge
- [ ] Interrupt Controller
- [ ] Recovery Coordinator
- [ ] Runtime Worker Supervisor
- [ ] Adapter Contract Test Suite
- [ ] Runtime Compatibility Matrix
- [ ] Runtime Operations Runbook

# 附录 C：核心架构结论

1. Runtime Adapter 只解决“如何接入和控制不同 Agent Runtime”，不承担 Agent 编排和企业业务逻辑。
2. 统一 Contract 统一生命周期、事件、错误、句柄和控制操作；原生差异通过 Capability 与 Native Extension 保留。
3. Codex 采用 App Server JSON-RPC；Pi 优先 RPC 子进程模式，SDK 作为深度集成选项。
4. 平台 Session、Execution 与 Runtime 原生 Thread / Session / Turn 必须分层建模。
5. Runtime 原生事件与 Canonical Event 双轨保留，最终状态以 Runtime 最终快照和平台状态机对账为准。
6. Codex 原生审批通过 Server Request Bridge 接入；Pi 通过 Tool Gateway / Extension / Sandbox 建立平台审批边界。
7. 中断、取消和进程终止必须分开；中断 RPC 成功不代表任务已停止。
8. 连接恢复必须先 Reconcile，再决定 Resume 或 Replay；不确定是否执行过的副作用命令不得盲目重放。
9. Runtime Worker 与 API 分离，stdout 作为协议通道，stderr 作为诊断通道。
10. V1 的首要交付是 Codex + Pi RPC 的稳定单 Agent 执行闭环，而不是一次性接入所有 Runtime。

---

**文档结束**

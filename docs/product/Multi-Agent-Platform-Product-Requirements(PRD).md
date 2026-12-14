> 文档名称：Multi-Agent Platform Product Requirements  
> 文档版本：V1.0  
> 文档类型：产品需求规格说明书（PRD）  
> 编写日期：2026-12-04  
> 状态：产品需求基线 / 待评审  
> 上位文档：
>
> - 《Multi-Agent Platform：三阶段开发路线图与五大自研核心实现方案 V1》
> - 《Multi-Agent Runtime Adapter Architecture V1》
> 首批 Runtime：OpenAI Codex App Server、Pi Coding Agent（优先 Pi RPC，SDK 作为可选接入模式）  
> 产品建设策略：模块化单体 + 独立 Runtime Worker + 可插拔 Runtime Adapter  
> 版本路线：V1.0 单 Agent 执行底座 → V1.1 多 Agent 协作 → V1.2 企业级治理

---

## 0. 文档目的与阅读说明

本文将上位技术规划转化为产品层面的需求规格，定义 Multi-Agent Platform 的产品定位、建设背景、目标用户、用户权限、使用场景、核心业务流程、功能需求、业务规则、异常与边界条件、非功能要求、MVP 范围和验收标准。

本文不重复定义 Runtime Adapter 的底层协议细节。Codex JSON-RPC、Pi RPC/SDK、Native Event Mapper、Runtime Handle、Capability Profile、Process Supervisor 等实现细节以《Multi-Agent Runtime Adapter Architecture V1》为准；本文规定用户能够看到什么、能够做什么，以及平台必须提供什么产品行为。

### 0.1 需求基线与约束

| 约束来源 | 已确定的设计决策 | PRD 中的落实方式 |
|---|---|---|
| 三阶段路线图 | V1.0 先做多 Runtime 单任务执行；V1.1 再做多 Agent 协作；V1.2 建设企业治理 | 以阶段划分功能优先级，不把后续能力塞进 MVP |
| 五大自研核心 | Runtime Adapter、Harness Governance、Orchestrator、Agent Platform、Event & Artifact | 产品模块围绕五大核心组织 |
| Runtime Adapter 架构 | 统一平台契约，但不抹平 Runtime 原生差异 | UI 展示统一状态，同时保留能力差异和降级说明 |
| Runtime 选型 | Codex App Server、Pi RPC/SDK 为首批 Runtime | MVP 至少完成 Codex 与 Pi 两种 Adapter 的端到端验证 |
| 执行治理 | 平台策略、Runtime 限制、Sandbox 三层协同 | 工具权限不能只靠 Prompt 或 UI 控件 |
| 状态与事件 | 平台状态是业务治理真相；Runtime 状态是执行引擎事实 | 所有关键状态持久化，事件先入库再推送 |
| 产物交付 | Agent 声称完成不等于任务完成 | 通过文件发现、登记、格式检查和验收状态管理产物 |
| 工程边界 | 模块化单体 + 独立 Worker，避免过早微服务化 | V1 不建设复杂分布式控制平面 |

### 0.2 术语表

| 术语 | 产品定义 |
|---|---|
| Agent | 平台管理的 AI 执行角色，包含职责、指令、能力、Runtime、模型、Tools、Skills 和执行策略 |
| Runtime | 真正承载 Agent 推理与工具循环的执行引擎，例如 Codex、Pi |
| Runtime Adapter | 将平台统一命令和事件转换为具体 Runtime 协议的适配层 |
| Mission | 用户希望平台最终达成的完整目标，V1.1 引入 |
| Task | 可以独立分配、执行和验收的工作单元 |
| Execution | 一个 Task 的一次执行尝试 |
| Session | 平台级 Agent 会话，可映射到一个 Runtime 原生 Thread/Session |
| Runtime Instance | 一个实际启动或连接的 Runtime 进程/实例 |
| Capability | Agent 或 Runtime 可执行的能力声明 |
| Skill | 可复用的专业操作说明、工作方法或指令包 |
| Tool | Agent 可调用的具体操作能力 |
| Approval | 对某个明确操作的持久化审批请求 |
| Event | 执行过程中发生的事实记录 |
| Artifact | Agent 执行产生的正式交付物及其版本 |
| Workspace | 为任务分配的工作目录和文件边界 |
| Context Snapshot | 某次执行实际使用的上下文版本、来源和摘要快照 |

---

# 1. 需求背景与现状分析

## 1.1 建设背景

随着 Codex、Pi、Claude Code、Agno 等 Agent Runtime 快速发展，用户已经可以通过不同执行引擎完成代码开发、资料研究、文件处理、报告生成和自动化操作。但不同 Runtime 的交互协议、会话模型、工具系统、权限语义、事件结构和恢复机制存在明显差异。

如果直接在业务系统中分别集成每个 Runtime，容易形成多个互不兼容的 Agent 子系统：Agent 定义重复、任务状态不一致、事件无法统一呈现、工具授权难以集中治理、执行过程不可追溯，后续增加 Runtime 时还需要修改业务逻辑和前端。

Multi-Agent Platform 的目标不是重新开发 Agent Runtime，而是在多个 Runtime 之上建立统一的产品管理和执行治理层，让用户能够通过一致的产品入口管理 Agent、执行任务、观察过程、控制风险并验收结果。

## 1.2 当前痛点

| 现状问题 | 具体表现 | 对用户和平台的影响 | 产品需要解决的方向 |
|---|---|---|---|
| Runtime 碎片化 | Codex、Pi 等各有启动、Session、消息和事件协议 | 用户需要理解不同 Runtime 的使用方式 | 统一 Agent 与执行入口，底层由 Adapter 适配 |
| Agent 配置分散 | 角色指令、模型、工具、Skills、运行参数分散在不同配置中 | 难以复用、管理和审计 | 建立统一 Agent Definition 与版本 |
| 执行过程黑盒 | 只能看到最终回复，难以看到工具调用、文件变更和运行状态 | 难定位失败，也无法判断执行是否仍在运行 | 统一事件流、执行详情和运行日志 |
| 多 Runtime 状态不一致 | Codex Thread/Turn/Item 与 Pi AgentSession/事件体系不同 | 业务层和前端容易出现 Runtime 特定分支 | 统一平台 Session、Execution 和 Canonical Event |
| 工具权限不可控 | Agent 内置工具、扩展工具和 MCP 工具的权限语义不同 | 可能出现越权访问、误写文件和外部副作用 | Tool Registry、Policy、Approval 和 Sandbox |
| 任务结果缺少证据 | Agent 回复“已完成”但文件可能不存在、格式错误或内容不完整 | 结果不可验收、不可交付 | Artifact 登记、版本、来源和验收 |
| 运行中断难恢复 | Worker 崩溃、进程退出、网络断开、事件丢失 | 任务状态不确定，重复执行可能产生副作用 | Reconcile First、命令幂等和恢复策略 |
| 多 Agent 协作缺少统一模型 | Agent 间分工、依赖、交接和汇总缺乏平台级管理 | 复杂任务难以拆解和协调 | V1.1 建立 Mission、Task DAG、Router 和 Supervisor |
| 企业治理能力不足 | 缺少组织、项目权限、成本、评估和审计体系 | 难以进入企业级生产流程 | V1.2 建立 Context/Policy/Evaluation/Cost/Audit Governance |

## 1.3 产品机会与定位判断

产品的核心价值不是“再做一个聊天窗口”，也不是“把多个 Agent 名称放进列表”。产品应提供一套可管理、可组合、可控制、可追踪、可验收的 Agent 执行基础设施。

产品价值分为三个层次：

1. **统一使用**：用户无需分别理解 Codex、Pi 等 Runtime 的协议差异，通过平台选择 Agent 并提交任务。
2. **统一治理**：平台统一管理 Agent 配置、能力、工具权限、工作区、审批、执行状态和异常。
3. **统一交付**：用户不仅能看到对话结果，还能看到任务过程、执行证据、文件产物、版本和验收状态。

## 1.4 目标用户与典型组织

V1 的目标使用者包括个人开发者、小型 AI 工程团队和企业内部 AI 平台团队。产品可先以单组织/单部署实例为主，不以完整 SaaS 多租户为 MVP 前提。

| 用户群体 | 核心诉求 | 典型使用方式 |
|---|---|---|
| Agent 使用者 | 快速选择合适 Agent 完成任务，查看过程和结果 | 发起研究、编码、分析、文件处理任务 |
| Agent 创建者/开发者 | 定义 Agent 职责、指令、模型、Tools、Skills 和 Runtime | 创建 Research Agent、Coding Agent、Reviewer Agent |
| 平台管理员 | 管理 Runtime、Agent、运行环境和系统策略 | 配置 Codex/Pi、管理工具、检查健康状态 |
| 任务负责人/项目负责人 | 管理任务进度、分工、结果和交付 | 在 V1.1 创建 Mission、确认计划、跟踪子任务 |
| 审批人/审核人 | 对高风险操作和交付结果做决策 | 批准工具操作、审核报告或代码变更 |
| 审计/只读观察者 | 查看执行记录、授权记录和交付证据 | 排查问题、检查执行合规性 |

## 1.5 现有能力与待建设能力

| 能力领域 | 当前基础/技术规划 | 产品化缺口 |
|---|---|---|
| Runtime 接入 | 已规划 Codex App Server、Pi SDK/RPC Adapter | Runtime 配置、健康状态、能力展示和用户操作入口 |
| Agent 管理 | 已规划 Registry、Definition、Version、Binding | Agent 列表、创建/编辑/发布/停用界面 |
| 单任务执行 | 已规划 Session、Execution、Workspace、Sandbox | 完整的任务发起、实时执行、停止和结果查看体验 |
| 事件系统 | 已规划 Canonical Event、Event Store、SSE | 执行时间线、事件筛选、断线续传和错误展示 |
| 产物系统 | 已规划 Artifact、版本、存储和校验 | 产物列表、预览、下载、版本比较和验收状态 |
| 工具与技能 | 已规划 Tool/Skill Registry、绑定和权限 | 工具/技能管理、能力说明和授权可视化 |
| 多 Agent 协作 | 已规划 Mission、Planner、Supervisor、DAG | V1.1 任务画布/任务树、计划确认、并行进度和交接 |
| 企业治理 | 已规划 Context、RBAC/ABAC、Evaluation、Cost、Audit | V1.2 管理中心和治理工作台 |

---

# 2. 产品定位、愿景与目标

## 2.1 产品定位

Multi-Agent Platform 是一个面向个人、团队和企业 AI 工程场景的多 Runtime Agent 管理与执行平台。它在 Codex、Pi 等底层 Runtime 之上，提供统一的 Agent 注册管理、任务执行、运行时治理、多 Agent 编排、事件追踪和产物交付能力。

## 2.2 产品愿景

让不同 Runtime 的 Agent 成为平台中可配置、可调用、可协作、可治理的执行单元；让复杂工作从单次对话逐步演进为可计划、可执行、可恢复、可验收的任务系统。

## 2.3 产品目标

### V1.0：建立可靠的多 Runtime 单任务执行底座

- 用户能够管理 Agent，并选择 Codex 或 Pi Runtime。
- 用户能够发起任务、查看实时执行事件、停止任务。
- 平台能够统一管理 Session、Execution、Workspace 和 Artifact。
- 平台能够记录执行状态、错误、日志和产物来源。
- 基础工具权限和工作目录隔离有效。
- 前端和业务 API 不依赖 Runtime 原生协议。

### V1.1：建立多 Agent 协作执行系统

- 用户能够提交一个完整目标，由 Planner 生成结构化 Task DAG。
- 用户能够确认或修改计划。
- Router 能根据 Capability 和权限选择 Agent。
- Dispatcher 能并行执行无依赖 Task，并等待依赖 Task。
- Supervisor 能处理失败、重试、改派、重规划和人工介入。
- 多 Agent 的结果能够聚合并进行最终验收。

### V1.2：建立企业级治理能力

- 支持组织、部门、团队、成员和项目治理。
- 支持多层 Context 的权限、版本、优先级和来源管理。
- 支持 RBAC/ABAC、Agent Identity、Delegation 和 Policy Center。
- 支持 Agent/Task/Mission 质量评估。
- 支持按用户、项目、Agent、Runtime 和模型归集成本。
- 支持审计、版本发布、回滚和配额治理。

## 2.4 可衡量的产品指标

指标阈值应在试点运行后确定基线，不在缺少真实数据时虚构目标值。

| 指标 | 定义 | 观察阶段 |
|---|---|---|
| Runtime 接入成功率 | 成功完成初始化并建立可用 Session 的次数 / 接入尝试次数 | V1.0 |
| Task 执行成功率 | 达到成功终态的 Execution / 已启动 Execution | V1.0 |
| Event 持久化完整率 | 可核对的规范化事件 / Runtime 已确认产生的可观测事件 | V1.0 |
| Artifact 登记成功率 | 已登记且可读取的产物 / 发现的有效产物 | V1.0 |
| 用户中断确认率 | 平台成功确认停止的中断请求 / 中断请求 | V1.0 |
| 故障恢复成功率 | 安全恢复的 Execution / 符合恢复条件的 Execution | V1.1 |
| Task DAG 调度正确率 | 依赖和状态符合规则的 Task / 全部 Task | V1.1 |
| Mission 验收通过率 | 达到验收标准的 Mission / 已提交验收的 Mission | V1.1 |
| 工具策略拦截有效率 | 被策略正确阻止的越权/禁止调用 / 测试的越权/禁止调用 | V1.0 起 |
| 单任务平均成本 | 按可获得的 Token、工具和资源用量计算 | V1.2 |
| Agent 版本质量变化 | 不同 Agent 版本在同一评估集上的质量差异 | V1.2 |

## 2.5 产品原则

1. **Runtime 可替换**：用户操作和业务 API 不绑定某个 Runtime。
2. **能力透明**：明确显示 Runtime 支持、模拟、降级和不支持的能力。
3. **状态可信**：未知状态不能显示为成功；Agent 的自然语言承诺不能代替系统事实。
4. **先安全后执行**：所有工具调用经过平台授权和运行环境约束。
5. **事件驱动且可追溯**：执行事实持久化后再推送。
6. **产物优先交付**：以可访问、可校验的 Artifact 作为结果交付核心。
7. **渐进式复杂度**：先单 Agent 执行，再多 Agent 编排，再企业治理。
8. **平台状态与 Runtime 状态分离**：不把 Runtime 原生 Thread/Session/Turn 直接作为平台领域对象。

---

# 3. 产品范围与版本边界

## 3.1 产品范围总览

| 产品域 | V1.0 MVP | V1.1 协作增强 | V1.2 企业治理 |
|---|---|---|---|
| 工作台 | Agent 入口、任务发起、执行详情、产物查看 | Mission 工作台、任务依赖视图 | 组织级工作台、治理指标 |
| Agent 管理 | Registry、Definition、基础版本、启停 | 协作角色、能力路由配置 | Agent 发布治理、灰度、回滚 |
| Runtime 管理 | Codex/Pi 接入、探测、健康和能力展示 | 并发、恢复、运行策略增强 | 版本兼容治理、资源配额 |
| Session/Execution | 创建、执行、停止、状态查询 | 多 Task Execution 关联 | 组织/项目级执行治理 |
| Tools/Skills | Registry、绑定、白名单、基础权限 | 任务级动态工具分配 | Skill 审核、版本、权限治理 |
| Context | Agent/Task 基础上下文 | 子任务输入和结果上下文传递 | 组织/部门/团队/项目多层治理 |
| Policy/Approval | 基础 allow/deny/受控确认 | 持久化 Approval Broker、审批流、超时和续跑 | RBAC/ABAC、Policy Center |
| Event | 规范化事件、持久化、SSE、历史查询 | Mission/Task DAG 事件和恢复事件 | 审计、评估和成本事件 |
| Artifact | 文件发现、登记、上传、下载、版本基础能力 | 子任务产物聚合、最终交付 | 评估证据、保留和治理 |
| Orchestration | 单任务执行接口 | Planner、Supervisor、Router、Dispatcher、DAG | 组织级调度和配额 |
| Evaluation | 文件/格式基础校验 | Mission 完成条件和基础质量检查 | Evaluation Center |
| Cost | 基础运行元数据 | 执行用量汇总（按数据可用性） | Cost Center 和预算 |
| Audit | 关键操作基础日志 | 审批和恢复审计 | 完整 Audit Center |

## 3.2 V1.0 MVP 范围

MVP 必须覆盖以下完整闭环：

```text
创建/发布 Agent
      ↓
选择 Codex 或 Pi Runtime
      ↓
创建任务与平台 Session
      ↓
生成 Execution Spec / Workspace
      ↓
能力检查与基础 Policy 检查
      ↓
启动 Runtime 并提交任务
      ↓
接收、归一化并持久化事件
      ↓
实时展示执行过程
      ↓
支持停止/中断并确认状态
      ↓
发现并登记 Artifact
      ↓
用户查看/下载结果
      ↓
任务、事件、产物和来源关联可追溯
```

### MVP 必须包含

- Agent Registry、Definition、基础版本和生命周期管理。
- Codex App Server Adapter。
- Pi RPC Adapter；Pi SDK 保留扩展接口，不作为 MVP 双实现的硬性要求。
- Runtime Profile、Capability Probe 和健康状态。
- Platform Session、Runtime Session Binding 和 Execution。
- 单 Agent 任务发起、执行、实时事件和中断。
- Tool Registry、Skill Registry 和 Agent 绑定。
- 基础 Context Builder。
- 基础 Tool Policy、工作目录限制和 Sandbox。
- Event Store、Canonical Event、SSE 和历史事件查询。
- Artifact 发现、登记、存储、下载和基础验证。
- Runtime 错误、进程退出和连接断开状态展示。
- 基础结构化日志、Correlation ID 和执行关联信息。

### MVP 暂不包含

- 自主多 Agent 任务拆解和并行协作。
- 完整 Mission / Task DAG 产品界面。
- 动态 Supervisor 和自动重规划。
- 完整组织、部门、团队和多租户模型。
- 完整 RBAC/ABAC 策略编辑控制台。
- 完整成本中心、预算和账单。
- 自动 Agent 自我改进、自动发布和自动回滚。
- 任意第三方 Runtime 插件市场。
- 复杂可视化 Workflow Designer。
- 以 Kubernetes 为前提的分布式部署。

### 一个重要的版本边界建议

当前 PRD 的 V1.0 定位是“多 Runtime 单任务执行底座”，V1.1 才是“多 Agent 协作执行系统”。这里需要区分两个概念：

| 能力                            | V1.0           | V1.1 |
| ------------------------------- | -------------- | ---- |
| 一个 Workspace 创建多个 Task    | 支持           | 支持 |
| 多个独立 Task 同时运行          | 有限并发       | 支持 |
| 每个 Task 使用不同 Agent        | 支持           | 支持 |
| 每个 Task 使用不同 Runtime      | 支持           | 支持 |
| 一个复杂目标自动拆解成多个 Task | 不支持         | 支持 |
| 多 Agent 自动分工与协作         | 不支持         | 支持 |
| Task DAG 自动调度               | 不支持，仅预留 | 支持 |
| Supervisor 自动重规划           | 不支持         | 支持 |

**我的建议：V1.0 就应该支持一个 Workspace 下存在多个独立 Task。**

这并不意味着 V1.0 已经实现了 Multi-Agent Orchestrator。它只是让多个独立任务可以在同一个 Workspace 中被管理和有限并发执行。真正的任务拆解、Agent 自动分工、依赖调度和协作交接，仍然放在 V1.1。

## 3.3 V1.1 范围

- Mission 创建、计划生成、计划确认和取消。
- Planner 输出结构化 Task DAG。
- DAG Schema、依赖环、权限、预算和能力校验。
- Agent Router、Dispatcher、Dependency Manager。
- 并行执行、并发配额、失败重试、改派和阻塞传播。
- Supervisor 监督与有限次数重规划。
- 持久化 Approval Broker。
- Checkpoint、Recovery Coordinator 和幂等命令。
- Handoff、Context Manifest 和 Result Aggregator。
- Mission/Task 级验收与最终报告交付。
- 视长任务需要引入单一 Workflow Engine；不得同时引入多套 Workflow Engine。

## 3.4 V1.2 范围

- Organization、Department、Team、Member、Project。
- Context Governance 和访问控制。
- RBAC/ABAC、Agent Identity、Delegation。
- Policy Center、Policy 版本和策略测试。
- Evaluation Dataset、Evaluator、Evaluation Run 和报告。
- Cost Center、预算、配额和用量可信度。
- Audit Center、Agent/Skill 版本发布治理。
- 知识源权限、版本和来源治理。

---

# 4. 用户角色、权限与可见范围

## 4.1 角色设计原则

- 用户身份与 Agent 身份必须区分。
- Agent 是执行主体，不自动继承创建者的全部权限。
- 用户只能看到自己有权访问的 Workspace、Agent、Session、Task、Approval 和 Artifact。
- UI 隐藏入口不是授权机制；所有写操作和数据读取必须在服务端做权限校验。
- V1.0 先实现单部署实例下的基础角色和资源所有者权限；组织级 RBAC/ABAC 在 V1.2 完整建设。

## 4.2 用户角色定义

| 角色 | 角色定位 | 主要可见内容 | 主要可执行操作 | 默认限制 |
|---|---|---|---|---|
| 平台所有者 Platform Owner | 对平台拥有最终管理权 | 全部系统配置、用户、Runtime、Agent、任务、审计和运行状态 | 创建管理员、配置平台、管理 Runtime、启停 Agent、查看全局数据、调整系统级策略 | 高风险操作仍需遵循双人复核或平台安全策略（如启用） |
| 平台管理员 Platform Admin | 负责平台日常运维 | Runtime、Worker、Agent、Tools、Skills、执行记录、系统日志 | 配置 Runtime Profile、探测健康、管理 Agent、启停运行资源、查看错误、管理基础工具权限 | 不自动拥有业务数据或项目内容的读取权，除非被授予 |
| Agent 开发者 Agent Developer | 负责定义和维护 Agent | 自己有权管理的 Agent、版本、Runtime 能力、Tools/Skills 元数据、测试执行 | 创建/编辑 Agent、配置指令、绑定模型/Runtime/Tools/Skills、测试、发布或申请发布 | 不可绕过平台策略授予高风险工具；无权查看无权限项目数据 |
| 任务发起者 Task Initiator | 使用 Agent 完成任务 | 可用 Agent、自己的任务/Session、执行事件、产物、审批状态 | 发起任务、选择 Agent、提供输入、停止任务、查看和下载产物、提交验收反馈 | 不可修改 Agent 全局定义或审批自己的高风险请求（默认） |
| 项目负责人 Project Owner | 管理项目任务和协作 | 项目内 Mission/Task/Agent 使用情况、项目产物和进度 | V1.1 创建 Mission、确认计划、分配或改派 Task、取消 Mission、验收结果 | 仅限所属项目资源；V1.0 可暂由任务发起者承担 |
| 审批人 Approver | 对需要人工决策的操作负责 | 分配给自己的待审批项、操作摘要、风险、参数摘要、关联任务 | 批准、拒绝、要求补充信息、查看审批历史 | 不应看到未授权的秘密参数；不得更改已提交的审批对象 |
| 审核人 Reviewer | 对产物质量和任务结果负责 | 指定 Task/Mission 的 Artifact、版本、验收规则和证据 | 通过/驳回产物、添加评语、要求修订 | 产物验收与工具操作审批是不同职责，可由不同人承担 |
| 审计/只读用户 Auditor / Viewer | 只读检查和问题追溯 | 授权范围内的任务、事件、审批、产物元数据和审计记录 | 查询、筛选、导出允许范围内的记录 | 不得创建任务、修改 Agent、审批或执行控制操作 |

## 4.3 V1.0 简化角色模型

MVP 可先实现以下基础角色，不要求一次性完成企业组织体系：

| MVP 角色 | 对应能力 | 说明 |
|---|---|---|
| Admin | 平台配置、Runtime、Agent、Tools/Skills 管理 | 平台管理员与所有者在 MVP 可合并 |
| Builder | Agent 创建、编辑、测试和发布 | 可与 Admin 分离 |
| Member | 发起任务、查看自己的执行和产物 | 默认普通使用者 |
| Approver | 查看并处理分配给自己的确认请求 | 如果 MVP 仅使用简单确认，可先由 Member 的授权确认流程承载 |
| Viewer | 只读查看授权资源 | 可作为可选角色 |

## 4.4 权限矩阵

说明：`✓` 表示允许，`△` 表示受资源范围/策略限制，`—` 表示默认不允许。

| 功能/资源 | Owner | Admin | Developer | Initiator | Project Owner | Approver | Reviewer | Auditor |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| 查看平台 Runtime | ✓ | ✓ | △ | — | △ | — | — | △ |
| 修改 Runtime Profile | ✓ | ✓ | △ | — | — | — | — | — |
| 查看 Agent 列表 | ✓ | ✓ | ✓ | ✓可用项 | △项目可用项 | △关联项 | △关联项 | △授权项 |
| 创建/编辑 Agent | ✓ | ✓ | ✓ | — | — | — | — | — |
| 发布/停用 Agent | ✓ | ✓ | △按发布权限 | — | — | — | — | — |
| 创建任务 | ✓ | ✓ | ✓ | ✓ | ✓ | — | — | — |
| 查看执行事件 | ✓ | ✓ | △授权 Agent/项目 | △自己的任务 | △项目任务 | △审批关联 | △评审关联 | △授权范围 |
| 中断自己的执行 | ✓ | ✓ | △ | ✓ | ✓项目任务 | — | — | — |
| 中断他人执行 | ✓ | ✓ | △运维授权 | — | △项目范围 | — | — | — |
| 查看/下载 Artifact | ✓ | ✓按权限 | △ | △任务所有者 | △项目权限 | △审批所需摘要 | ✓评审范围 | △授权范围 |
| 管理 Tools/Skills | ✓ | ✓ | ✓按范围 | — | △项目级绑定 | — | — | — |
| 处理审批 | ✓ | ✓按策略 | △不得自批 | △低风险本人确认 | △按审批策略 | ✓ | — | — |
| 验收产物 | ✓ | ✓按范围 | △ | △简单自验收 | ✓ | — | ✓ | — |
| 查看审计 | ✓ | ✓ | △自身变更 | — | △项目范围 | △审批历史 | △评审历史 | ✓授权范围 |

## 4.5 Agent 身份与授权

Agent 执行时应携带平台可验证的执行身份和授权上下文：

- 发起用户 `actor_user_id`。
- Agent `agent_id` 和固定版本 `agent_version_id`。
- Workspace / Project 资源范围。
- 允许的 Tools、Skills 和模型 Profile。
- 执行策略快照 `execution_policy_snapshot_id`。
- 任务超时、调用次数、并发和预算限制。
- 必要时记录用户委托范围和有效期。

Agent 不得因被某个管理员创建就自动获得管理员权限；工具执行必须根据 Agent 身份、发起人授权、资源范围和策略共同决策。

---

# 5. 核心产品模块与信息架构

## 5.1 一级产品模块

| 一级模块 | 二级模块 | 主要用户 | 主要价值 | 首次交付阶段 |
|---|---|---|---|---|
| 工作台 Workspace | Workspace 列表、Workspace 详情、Task 列表、最近执行、共享文件、可用Aagent、运行状态 | Initiator、Project Owner | 管理工作空间和多个独立 Task，统一发起和跟踪任务 | V1.0 |
| Agent 中心 | Agent 列表、Agent 详情、创建/编辑、版本、能力 | Developer、Admin | 管理可复用 Agent | V1.0 |
| Runtime 管理 | Runtime Profiles、Adapter、能力、健康、Worker | Admin | 管理底层执行引擎 | V1.0 |
| 任务中心 | 全部任务、执行中、排队中、已完成、失败/需处理、任务列表、执行详情、事件时间线、日志 | Initiator、Admin | 统一管理 Workspace 下的多个 Task，追踪任务执行过程 | V1.0 |
| Session 管理 | 会话列表、会话详情、关联 Execution | Initiator、Admin | 管理持续交互和 Runtime Session 映射 | V1.0 |
| Tools & Skills | Tool Registry、Skill Registry、绑定和权限 | Developer、Admin | 管理 Agent 可用能力 | V1.0 |
| 产物中心 | Artifact 列表、预览、下载、版本和验收 | Initiator、Reviewer | 管理任务交付物 | V1.0 |
| 审批中心 | 待审批、审批详情、审批历史 | Approver、Admin | 管理高风险操作授权 | V1.0 基础确认 / V1.1 完整 |
| Mission 协作中心 | Mission、计划、Task DAG、Agent 分工、汇总 | Project Owner、Initiator | 管理复杂多 Agent 任务 | V1.1 |
| 治理中心 | 组织、项目、Context、Policy、Evaluation、Cost、Audit | Owner、Admin、Auditor | 企业级治理 | V1.2 |

## 5.2 V1.0 导航建议

```text
工作台
├── 我的任务
├── 最近执行
└── 可用 Agent

Agent 中心
├── Agent 列表
├── 创建 Agent
└── Agent 版本

任务中心
├── 全部任务
├── 执行中
├── 已完成
└── 失败/需处理

Runtime 管理
├── Runtime Profiles
├── Runtime 健康
└── Worker 状态

能力管理
├── Tools
├── Skills
└── MCP 连接（基础配置）

产物中心
├── 全部产物
└── 待验收/异常产物

系统设置
├── 基础设置
├── 用户与角色（基础版）
└── 日志与诊断
```

V1.0 不应为了展示架构而将五大核心分别做成复杂的技术控制台。普通用户的主路径应从“选择 Agent → 提交任务 → 观察执行 → 获得产物”开始；底层 Runtime、Adapter 和能力诊断主要面向管理员与开发者。

## 5.3 关键页面需求

| 页面 | 关键内容 | 关键操作 | 关键状态 |
|---|---|---|---|
| 工作台 | 可用 Agent、任务概览、最近执行、运行异常 | 新建任务、打开任务 | 空状态、执行中、异常 |
| Agent 列表 | 名称、职责、Runtime、能力、版本、状态 | 创建、编辑、启用、停用 | Draft、Active、Disabled、Archived |
| Agent 编辑器 | 基础信息、指令、Runtime、模型、Tools、Skills、上下文、执行限制 | 保存草稿、测试、发布 | 未保存、校验失败、已发布 |
| Runtime 列表 | Runtime 类型、版本、Adapter 版本、健康、能力 | 新增 Profile、探测、启停 | Healthy、Degraded、Unavailable |
| 任务创建 | Agent、目标、输入、附件、Workspace、运行限制摘要 | 提交任务 | 校验中、可提交、提交失败 |
| 执行详情 | 状态、对话输出、事件时间线、工具调用、文件变更、日志 | 发送补充指令（能力支持时）、停止、重试 | Preparing、Running、Waiting、Unknown、终态 |
| 产物详情 | 文件预览、版本、来源 Task/Execution、校验结果 | 下载、查看版本、验收 | Discovered、Uploaded、Validating、Valid、Invalid |
| 审批详情 | 操作摘要、风险、参数摘要、策略、执行关联 | 批准、拒绝、过期处理 | Pending、Approved、Rejected、Expired、Cancelled |

---

# 6. 核心业务对象与关系

## 6.1 业务对象

| 对象 | 归属模块 | 产品含义 | 关键关联 |
|---|---|---|---|
| User | Identity | 平台用户 | Role、Project、Audit |
| Role / Permission | Identity | 用户权限 | User、Resource |
| Workspace | Workspace | 受控工作目录 | Project、Task、Execution |
| Agent | Agent Platform | Agent 主记录 | AgentVersion、RuntimeBinding |
| AgentVersion | Agent Platform | 不可变 Agent 配置版本 | Agent、Execution |
| RuntimeProfile | Runtime Control | Runtime 类型、启动参数和能力配置 | Adapter、RuntimeInstance |
| RuntimeInstance | Runtime Control | 实际 Runtime 进程/连接实例 | Worker、SessionBinding |
| Tool | Capability | 工具元数据与参数 Schema | AgentTool、Policy |
| Skill | Capability | 可复用技能包及版本 | AgentSkill |
| Session | Agent Platform | 平台级会话 | Agent、RuntimeBinding、Execution |
| Task | Execution | 一项可执行工作（V1.0 简化任务，V1.1 扩展为 DAG 节点） | Execution、Artifact |
| Mission | Orchestrator | 完整目标（V1.1） | Task DAG、Project |
| Execution | Harness | 一次执行尝试 | Task、Session、RuntimeInstance |
| ApprovalRequest | Governance | 一次具体操作的审批请求 | Execution、Policy、Approver |
| Event | Event System | 执行事实记录 | Mission、Task、Execution、Session |
| Artifact | Artifact System | 正式交付物 | Task、Execution、Agent |
| ContextSnapshot | Context | 执行时上下文快照 | AgentVersion、Task、Execution |
| AuditRecord | Audit | 管理、授权和操作审计 | Actor、Resource、Action |

### 6.1.1 Workspace 模型与职责

#### 1. Workspace 定义

Workspace 是平台中用于组织任务执行、管理工作文件、隔离执行环境和共享上下文的基础资源空间。

Workspace 不等同于单个 Task，也不只是一个本地工作目录。一个 Workspace 可以包含多个独立 Task，每个 Task 可以分配不同的 Agent、Runtime 和 Execution，并拥有独立的执行状态、运行记录和产物。

Workspace 负责提供统一的资源边界，Task 负责描述具体工作目标和执行生命周期。

核心设计原则：

- 一个 Workspace 可以创建和管理多个 Task。
- 多个 Task 可以在同一个 Workspace 中独立运行。
- 每个 Task 拥有独立的执行状态、Execution、事件记录和产物关联。
- 每个 Task 默认拥有独立的临时工作目录和执行环境。
- Task 可以读取 Workspace 授权范围内的共享上下文和文件。
- 不同 Task 之间默认不共享临时执行状态，需要通过明确的文件引用或 Artifact 引用进行协作。
- Workspace 负责资源组织和访问边界，不直接承担任务调度和 Agent 编排职责。

#### 2. Workspace 与 Task 的关系

采用一对多关系：

```
Workspace
    │
    ├── Task A
    │     ├── Agent A
    │     ├── Execution A
    │     ├── Runtime Session A
    │     ├── Events A
    │     └── Artifacts A
    │
    ├── Task B
    │     ├── Agent B
    │     ├── Execution B
    │     ├── Runtime Session B
    │     ├── Events B
    │     └── Artifacts B
    │
    ├── Task C
    │     ├── Agent C
    │     ├── Execution C
    │     ├── Runtime Session C
    │     └── Artifacts C
    │
    └── Workspace Shared Context
          ├── Shared Files
          ├── Knowledge References
          └── Shared Artifacts
```

Workspace 与 Task 的核心关系：

| 关系                           | 定义                             | 约束                          |
| ------------------------------ | -------------------------------- | ----------------------------- |
| Workspace 1:N Task             | 一个 Workspace 可以创建多个 Task | Task 必须归属于一个 Workspace |
| Task 1:N Execution             | 一个 Task 可以有多次执行尝试     | 每次重试创建新的 Execution    |
| Task N:1 Agent                 | Task 执行时关联指定 Agent        | 执行时固定 Agent Version      |
| Execution N:1 Runtime Instance | Execution 使用实际 Runtime 实例  | 保存 Runtime 绑定关系         |
| Task 1:N Artifact              | 一个 Task 可以产生多个 Artifact  | Artifact 必须保留来源关系     |
| Workspace 1:N Shared Context   | Workspace 可以维护共享上下文     | 读取和修改均受权限约束        |

#### 3. Workspace 与 Task 的职责边界

| 对象            | 核心职责                 | 管理内容                                          |
| --------------- | ------------------------ | ------------------------------------------------- |
| Workspace       | 任务组织和资源边界       | 工作目录、共享文件、上下文、权限、资源配置        |
| Task            | 独立工作单元             | 目标、输入、状态、优先级、执行限制、验收条件      |
| Agent           | 任务执行角色             | 职责、Instructions、Tools、Skills、模型和 Runtime |
| Execution       | 一次具体执行尝试         | 执行状态、开始结束时间、错误、执行规格            |
| Runtime Session | Runtime 原生执行会话映射 | Codex Thread、Pi Session 等                       |
| Artifact        | 正式任务产物             | 文件、报告、版本、校验结果和来源                  |

需要明确：Workspace 不是 Agent 的容器，也不是 Runtime Session 的容器。Agent 是执行主体，Task 是业务工作单元，Execution 是具体执行尝试，Runtime Session 是底层运行会话。

#### 4. 多 Task 并发执行

平台应允许同一个 Workspace 中存在多个 Task，并根据系统资源和并发策略决定是否同时运行。

示例：

| Task             | Agent          | Runtime | 状态      | 执行方式       |
| ---------------- | -------------- | ------- | --------- | -------------- |
| Task A：产品调研 | Research Agent | Codex   | Running   | 并行           |
| Task B：竞品分析 | Analysis Agent | Pi      | Running   | 并行           |
| Task C：报告生成 | Writer Agent   | Codex   | Queued    | 等待资源或依赖 |
| Task D：文件整理 | File Agent     | Pi      | Succeeded | 已完成         |

多 Task 执行要求：

1. 每个 Task 独立创建和维护生命周期。
2. 每个 Task 可以独立选择 Agent 和 Runtime。
3. 每个 Task 拥有独立 Execution 和运行状态。
4. Task 的启动、暂停、中断、恢复和重试不得直接影响同一 Workspace 中的其他 Task。
5. 平台通过 Task Scheduler 管理任务队列、并发上限和资源分配。
6. Workspace 页面统一展示所有 Task 的状态、进度和产物。
7. Task 的运行失败不应导致整个 Workspace 进入失败状态。

#### 5. Workspace 上下文与文件共享

Workspace 内部资源分为共享资源和 Task 独立资源。

| 资源类型               | 共享范围               | 管理规则                        |
| ---------------------- | ---------------------- | ------------------------------- |
| Workspace Context      | Workspace 内授权 Task  | 默认只读，按权限访问            |
| Shared Files           | Workspace 内授权 Task  | 写入需要权限检查                |
| Shared Artifacts       | Workspace 内授权 Task  | 通过 Artifact ID 引用           |
| Task Input             | 单个 Task              | 默认仅当前 Task 使用            |
| Task Working Directory | 单个 Task              | 独立隔离                        |
| Runtime Session        | 单个 Execution/Session | 不默认共享                      |
| Task Events            | 单个 Task              | 独立记录和查询                  |
| Task Artifacts         | 单个 Task              | 可显式发布为 Workspace 共享产物 |

跨 Task 共享数据时，优先通过 Context Reference、File Reference 和 Artifact Reference 实现，不允许通过共享临时目录隐式传递执行状态。

#### 6. Task 依赖关系

平台应支持 Task 之间建立依赖关系，为后续多 Agent 协作和任务 DAG 提供基础。

例如：

```
Task A：公司信息调研
       │
       ▼
Task B：产品分析
       │
       ▼
Task C：竞品分析
       │
       ▼
Task D：综合报告生成
```

Task 依赖规则：

- Task 可以依赖一个或多个上游 Task。
- 上游 Task 未达到依赖完成条件时，下游 Task 不得启动。
- 上游 Task 失败时，下游 Task 默认进入 Blocked 状态。
- 允许用户根据权限重新执行、跳过或调整依赖。
- 依赖关系必须校验无环。
- Task DAG 的自动生成、动态重规划和多 Agent 协作由 V1.1 Orchestrator 负责。

#### 7. Workspace 资源与并发管理

Workspace 不直接负责执行调度，Task Scheduler 负责执行资源管理。

需要支持的资源限制：

| 资源限制             | 说明                                         |
| -------------------- | -------------------------------------------- |
| Workspace 最大并发数 | 限制同一个 Workspace 同时运行的 Task 数量    |
| 系统最大并发数       | 限制整个部署实例的运行任务总量               |
| Runtime 并发数       | 根据 Codex、Pi 等 Runtime 的实际能力设置限制 |
| Task 超时时间        | 单个 Task 的最大执行时长                     |
| Task 资源预算        | 对模型调用、工具调用和运行资源设置限制       |
| 队列优先级           | 支持不同 Task 的优先级调度                   |

V1 不要求实现复杂的动态资源编排，可以先采用固定并发上限、数据库任务队列和基础资源检查。

#### 8. Workspace 生命周期

Workspace 状态建议包括：

| 状态     | 说明                          |
| -------- | ----------------------------- |
| Active   | 正常使用，可以创建和运行 Task |
| Archived | 已归档，不允许创建新 Task     |
| Disabled | 已禁用，不允许执行任务        |
| Deleting | 正在执行删除或清理流程        |

Workspace 归档或禁用时，不应自动删除其中的 Task、Execution、Event 和 Artifact 历史记录。

#### 9. Workspace 版本实施范围

| 能力                     | V1.0         | V1.1     | V1.2     |
| ------------------------ | ------------ | -------- | -------- |
| Workspace 创建与管理     | 支持         | 增强     | 完整治理 |
| 一个 Workspace 多个 Task | 支持         | 支持     | 支持     |
| Task 独立执行状态        | 支持         | 支持     | 支持     |
| Task 独立工作目录        | 支持         | 支持     | 支持     |
| 基础并发限制             | 支持         | 增强     | 配额治理 |
| Workspace 共享文件       | 基础支持     | 增强     | 权限治理 |
| Artifact 跨 Task 引用    | 基础支持     | 完整支持 | 权限治理 |
| Task 依赖关系            | 简单依赖预留 | 完整 DAG | 增强     |
| 多 Agent 并行协作        | 不支持       | 支持     | 支持     |
| Workspace 级资源配额     | 基础限制     | 增强     | 完整治理 |
| 多层 Context Governance  | 不支持       | 基础扩展 | 完整支持 |

**产品决策：** Workspace 是多个 Task 的组织和资源边界，而不是一个 Task 的容器。V1.0 支持多个独立 Task 的创建、管理和受限并发；V1.1 再实现由 Orchestrator 驱动的多 Agent Task DAG 协作。

## 6.2 关键对象关系

```text
User
 ├── creates ──> Task / Mission
 ├── owns ─────> Workspace / Project
 └── authorizes -> Execution

Agent
 └── has versions ──> AgentVersion
        ├── binds RuntimeProfile
        ├── binds Tools
        └── binds Skills

Task (V1.0 standalone / V1.1 Mission child)
 └── has attempts ──> Execution
        ├── uses ──> AgentVersion
        ├── belongs to ──> Platform Session
        ├── binds ──> Runtime Instance / Native Session
        ├── emits ──> Events
        ├── may create ──> ApprovalRequest
        └── produces ──> Artifacts

Mission (V1.1)
 └── contains ──> Task DAG
        ├── dependencies
        ├── assigned Agents
        └── aggregated Artifacts
```

## 6.3 平台 ID 与 Runtime 原生 ID

- 所有平台核心对象使用平台生成 ID。
- Codex Thread/Turn/Item、Pi Session/Run 等原生 ID 作为映射字段保存。
- 不允许将 Runtime 原生 ID 用作平台主键。
- Runtime 升级或切换后，平台领域对象仍保持稳定。
- 对外 API 不暴露 Runtime 私有对象作为主要业务契约。

---

# 7. 核心业务场景

## 7.1 场景一：使用 Codex Agent 完成单项研究任务（V1.0）

**用户目标：** 让 Research Agent 调研某家公司，并生成 Markdown 报告。

**参与角色：** Task Initiator、Research Agent、Platform Admin（运维支持）。

**主流程：**

1. 用户进入工作台，选择 Research Agent。
2. 平台展示 Agent 的职责、Runtime、能力和输入要求。
3. 用户填写研究目标、范围、补充说明并上传资料。
4. 平台校验用户权限、Agent 状态、Runtime 健康和 Capability。
5. 平台创建 Task、Execution、Session 和独立 Workspace。
6. Harness 生成 Execution Spec 与 Context Snapshot。
7. Policy 检查工作目录、工具白名单和执行限制。
8. Codex Adapter 启动/连接 App Server，创建或恢复 Thread，并提交 Turn。
9. Runtime 事件经 Adapter 转为 Canonical Event，持久化后推送给前端。
10. 用户查看文本输出、工具调用、运行状态和日志。
11. Runtime 结束后，平台扫描 Workspace 并登记 Artifact。
12. Artifact Validator 检查文件存在性、格式和基础结构。
13. 用户预览、下载报告并结束任务。

**成功条件：** Execution 进入成功终态，报告文件真实存在、可读取并登记为 Artifact，事件和产物均关联到任务。

## 7.2 场景二：使用 Pi Agent 完成文件处理任务（V1.0）

**用户目标：** 让 Pi Agent 分析一个文件目录，生成整理后的结果文件。

**产品要求：**

- 用户不需要理解 Pi RPC 的 JSONL 协议。
- 平台通过 Pi RPC Adapter 管理子进程和会话。
- stdout 只承载协议消息，stderr 独立采集为诊断日志。
- 平台使用受控 Workspace，不允许客户端任意传入本机路径。
- Pi 的工具权限通过 Tool Gateway、Extension 或 Sandbox 约束。
- Pi 不具备与 Codex 相同的原生审批语义时，UI 必须显示平台模拟/降级能力，不能宣称原生审批。
- Pi Session 恢复以实际 Capability 为准。

## 7.3 场景三：一个复杂目标由多个 Agent 协作完成（V1.1）

**用户目标：** 完成某公司的产品、市场和竞争对手调研，并输出综合报告。

**参与 Agent：** Company Research Agent、Product Research Agent、Competitor Research Agent、Report Writer Agent、Reviewer Agent。

**主流程：**

1. 用户创建 Mission，描述目标、范围、交付物和约束。
2. Planner 生成结构化 Task DAG。
3. 系统校验 Task 唯一性、依赖合法性、DAG 无环、能力可用性、权限和预算。
4. 用户查看计划，必要时调整或确认。
5. Router 按 Capability、Runtime 能力、健康、授权和负载筛选 Agent。
6. Dispatcher 将无依赖的研究 Task 并行投递。
7. 各 Agent 独立执行，事件和产物归属各自 Task/Execution。
8. 依赖管理器检测研究 Task 完成情况。
9. 研究任务全部成功后，报告任务进入 Ready 并自动执行。
10. Reviewer 或规则评估器检查内容完整性、证据和格式。
11. Aggregator 生成最终 Artifact。
12. Mission 达到验收条件后标记 Completed。

## 7.4 场景四：工具调用触发审批（V1.0 基础 / V1.1 完整）

**用户目标：** Agent 需要执行一项受策略约束的文件写入或外部操作。

**主流程：**

1. Runtime 发出工具调用或原生审批请求。
2. Adapter 将请求转换为平台 Tool Request / Approval Interaction。
3. Policy Engine 根据用户、Agent、任务、工具、参数、Workspace 和风险等级决策。
4. `deny`：拒绝执行并向 Runtime 返回受支持的拒绝结果。
5. `allow`：允许通过受控执行入口执行。
6. `ask`：创建 ApprovalRequest，暂停相关操作并展示审批信息。
7. 授权用户批准或拒绝。
8. 批准后重新校验 Policy、参数摘要、资源状态和授权有效期。
9. 只有校验通过才继续执行工具。
10. 审批结果、决策者、策略版本和工具结果均写入审计。

**重要约束：** 审批针对具体操作和参数摘要，不是给 Agent 一张长期通行证；审批不能替代 Sandbox。

## 7.5 场景五：Runtime 连接中断或 Worker 崩溃（V1.0 识别 / V1.1 恢复）

1. Worker 心跳超时或连接断开。
2. 平台将 Runtime Instance 标记为 Suspect/Disconnected。
3. Execution 进入 Recovering 或 Unknown，不直接标记成功或失败。
4. Recovery Coordinator 检查进程、Runtime Session、Execution 状态和最近事件序号。
5. 若 Runtime 仍运行，先重连并对账。
6. 若 Runtime 已退出，检查 Session 持久化和恢复能力。
7. 只有确认输入未被接受且具备幂等保证，才允许安全重放。
8. 无法确认副作用时，进入 Needs Attention，要求人工处理。
9. 恢复结果和事件缺口记录在执行时间线上。

## 7.6 场景六：用户停止任务

1. 用户点击停止。
2. 平台记录 Interrupt Command 和请求原因。
3. Adapter 按 Runtime Capability 发起原生中断或 best-effort 中断。
4. 平台等待 Runtime 终态确认。
5. 若宽限期内确认停止，Execution 标记 Interrupted。
6. 若未确认，进入 Reconciliation；必要时由 Supervisor 终止受控进程。
7. 只有确认进程/执行停止后，才向用户展示“已停止”；否则展示“正在停止”或“状态待确认”。

---

# 8. 端到端业务流程设计

## 8.1 V1.0：Agent 创建与发布流程

```text
Developer 创建 Agent
        ↓
填写基础信息和职责
        ↓
选择 Runtime Profile
        ↓
配置模型 Profile
        ↓
配置 Instructions / Context
        ↓
声明 Capabilities
        ↓
绑定 Tools / Skills
        ↓
设置执行限制和 Policy Profile
        ↓
Schema / Capability / Permission 校验
        ↓
保存 Draft
        ↓
测试执行
        ↓
发布不可变 Agent Version
        ↓
Agent 变为 Active，可供用户选择
```

**规则：**

- Draft 可以修改；Published 版本不可原地修改。
- 发布前必须校验 Runtime Profile、Required Capabilities、Tools/Skills 引用。
- 已运行 Execution 固定引用创建时的 Agent Version。
- Agent 停用不删除历史任务和产物。
- 新版本发布不能影响正在执行的旧版本任务。

## 8.2 V1.0：单 Agent 任务执行流程

```text
用户选择 Agent
      ↓
输入任务目标和附件
      ↓
提交请求
      ↓
校验用户/Agent/Runtime/Capability
      ↓
创建 Task / Session / Execution
      ↓
分配 Workspace / Sandbox
      ↓
生成 Execution Spec / Context Snapshot
      ↓
Policy 检查
      ↓
Runtime Adapter 创建/绑定 Runtime Session
      ↓
提交输入
      ↓
Runtime Event → Event Mapper
      ↓
Event Store → Projection → SSE
      ↓
用户实时查看执行
      ↓
Runtime 终态 / Interrupt / Error
      ↓
Artifact Capture / Validation
      ↓
更新 Execution 与 Task 终态
      ↓
结果展示与交付
```

### 执行阶段状态

| 阶段 | 平台状态 | 用户可见信息 |
|---|---|---|
| 等待调度 | Queued | 已提交，等待执行资源 |
| 准备环境 | Preparing | 正在准备工作区和运行环境 |
| 启动 Runtime | Starting | 正在启动/连接 Agent Runtime |
| 执行中 | Running | 实时消息、工具调用、进度事件 |
| 等待审批 | WaitingApproval | 需要授权的操作摘要和处理状态 |
| 中断处理中 | Interrupting | 正在请求停止 |
| 恢复处理中 | Recovering | 正在检查 Runtime 和执行状态 |
| 结果整理 | Finalizing | 正在收集和校验产物 |
| 成功 | Succeeded | 执行完成及产物清单 |
| 失败 | Failed | 错误原因、诊断信息和可执行操作 |
| 状态未知 | Unknown / NeedsAttention | 无法确认是否仍在执行，需要协调处理 |

## 8.3 V1.1：Mission 创建和执行流程

```text
用户提交目标
      ↓
创建 Mission
      ↓
Planner 生成 Task DAG
      ↓
Schema / DAG / Policy / Capability 校验
      ↓
用户确认计划（按策略）
      ↓
Agent Router 匹配 Agent
      ↓
Dispatcher 调度 Ready Tasks
      ↓
并行/串行执行
      ↓
Event & Artifact 持续汇聚
      ↓
Dependency Manager 更新下游任务
      ↓
失败处理 / 重试 / 改派 / 人工介入
      ↓
Aggregator 汇总产物
      ↓
Reviewer / Evaluator 验收
      ↓
Mission Completed / NeedsAttention / Failed
```

### Mission 完成规则

Mission 不能因为 Planner、Supervisor 或某个 Agent 说“完成”就自动成功。必须满足：

- 所有 Required Task 均达到成功或允许的跳过状态。
- 所有关键依赖已满足。
- 必需 Artifact 已登记并通过规定校验。
- Mission 验收条件全部通过。
- 不存在未处理的阻塞审批或未知执行状态。
- 如果需要人工验收，必须有 Reviewer 的明确决定。

---

# 9. 功能需求说明

优先级定义：

- **P0**：MVP 必须交付；缺少该能力则核心闭环不成立。
- **P1**：重要增强；可在 V1.1 或 MVP 后续迭代交付。
- **P2**：企业治理或规模化能力，规划在 V1.2 及以后。

## 9.1 工作台与任务入口

| 编号 | 功能 | 优先级 | 需求说明 | 验收标准 |
|---|---|---|---|---|
| WB-001 | 工作台首页 | P0 | 展示用户可用 Agent、最近任务、执行中任务和异常任务 | 用户登录后可直接找到任务入口和最近工作 |
| WB-002 | Agent 选择 | P0 | 按名称、职责、Capability 和 Runtime 展示可用 Agent | 只能选择 Active 且当前用户有权使用的 Agent |
| WB-003 | 任务输入 | P0 | 支持文本目标、补充说明和受控附件引用 | 输入经过 Schema、大小和权限校验 |
| WB-004 | 运行限制预览 | P1 | 展示超时、工具范围、Workspace 和审批策略摘要 | 提交前用户可理解关键执行限制 |
| WB-005 | 任务列表 | P0 | 按状态、Agent、时间和所有者筛选任务 | 列表状态与后端持久化状态一致 |
| WB-006 | 任务搜索 | P1 | 按任务标题、Agent 和 ID 搜索 | 搜索结果遵循资源权限 |
| WB-007 | 任务重试 | P1 | 对可重试失败任务创建新的 Execution Attempt | 不覆盖原 Execution 和历史事件 |

### 9.1.1 Workspace 管理

| 编号   | 功能                | 优先级 | 需求说明                              | 验收标准                      |
| ------ | ------------------- | ------ | ------------------------------------- | ----------------------------- |
| WS-001 | Workspace 创建      | P0     | 用户可以创建独立 Workspace            | 创建后生成唯一 Workspace ID   |
| WS-002 | Workspace 管理      | P0     | 支持查看、编辑、归档 Workspace        | 状态和权限正确                |
| WS-003 | 多 Task 管理        | P0     | 一个 Workspace 可以创建多个 Task      | 多个 Task 可以独立存在        |
| WS-004 | Task 隔离           | P0     | 每个 Task 使用独立工作目录和执行状态  | Task 之间不会意外覆盖临时文件 |
| WS-005 | Workspace 共享资源  | P1     | 支持共享文件和 Artifact 引用          | 访问遵循 Workspace 权限       |
| WS-006 | Workspace Task 状态 | P0     | 汇总显示 Workspace 下所有 Task 状态   | 状态与 Task 实际状态一致      |
| WS-007 | Workspace 并发限制  | P1     | 限制同一 Workspace 的最大运行 Task 数 | 超出限制时进入 Queued         |
| WS-008 | Task 依赖关系       | P1     | 支持 Task 间基础依赖关系              | 上游未完成时下游不能启动      |
| WS-009 | Workspace 归档      | P1     | 归档 Workspace 并保留历史数据         | 归档后不能创建新 Task         |

## 9.2 Agent 管理

| 编号 | 功能 | 优先级 | 需求说明 | 验收标准 |
|---|---|---|---|---|
| AG-001 | Agent 列表 | P0 | 展示名称、描述、Runtime、当前版本、状态和 Capability 摘要 | 可筛选 Draft/Active/Disabled |
| AG-002 | 创建 Agent | P0 | 创建平台统一 Agent Definition | 必填字段和引用关系校验正确 |
| AG-003 | 编辑 Agent | P0 | 修改草稿中的角色、指令、模型和执行配置 | 发布版本不可被直接覆盖 |
| AG-004 | Runtime 绑定 | P0 | 选择 Runtime Profile 和 Adapter | Runtime 必须可用且满足硬性 Capability |
| AG-005 | 模型绑定 | P0 | 通过 Model Profile 引用模型配置 | 不在 Agent Definition 中明文保存密钥 |
| AG-006 | Capability 声明 | P0 | 声明 Agent 能力供 Router 匹配 | Capability 使用受控标识并可检索 |
| AG-007 | Tool 绑定 | P0 | 设置 Agent 允许使用的工具 | 绑定不等于最终授权，执行时仍需 Policy 检查 |
| AG-008 | Skill 绑定 | P0 | 为 Agent 绑定一个或多个 Skill 版本 | 运行时固定 Skill 版本或内容摘要 |
| AG-009 | Agent 测试 | P1 | 在隔离测试 Workspace 运行测试任务 | 测试运行不污染生产任务数据 |
| AG-010 | Agent 发布 | P0 | 发布不可变 Agent Version | 发布前校验通过，版本可追溯 |
| AG-011 | Agent 停用/归档 | P0 | 停止新任务使用该 Agent | 历史执行和 Artifact 保留 |
| AG-012 | Agent 回滚 | P2 | 将旧版本重新设为当前发布版本 | 不修改旧版本内容，记录操作者和原因 |

## 9.3 Runtime 管理与 Adapter

| 编号 | 功能 | 优先级 | 需求说明 | 验收标准 |
|---|---|---|---|---|
| RT-001 | Runtime Profile 管理 | P0 | 管理 Runtime 类型、启动模式、版本约束和配置引用 | Profile 配置可校验、启用和停用 |
| RT-002 | Codex Adapter | P0 | 通过 App Server 完成初始化、Session、Turn、事件和中断 | 可端到端执行任务并输出统一事件 |
| RT-003 | Pi RPC Adapter | P0 | 通过 Pi RPC 子进程执行任务并采集事件 | stdout 协议与 stderr 日志分离 |
| RT-004 | Pi SDK Adapter | P2 | 提供同进程 SDK 集成模式 | 与 Runtime Contract 兼容，单独隔离 Worker |
| RT-005 | Capability Probe | P0 | 探测 Runtime 与 Adapter 的能力和版本 | 显示 supported/emulated/degraded/unsupported/unknown |
| RT-006 | Runtime 健康状态 | P0 | 展示可用、降级、断连和不可用 | 连接状态不能被误认为 Execution 状态 |
| RT-007 | Runtime 版本兼容 | P0 | 锁定并记录 Runtime、Adapter、Schema 版本 | 不兼容版本禁止进入生产执行 |
| RT-008 | Runtime 诊断 | P1 | 提供启动日志、协议错误和诊断摘要 | 日志脱敏且可按 Runtime Instance 查询 |
| RT-009 | Runtime 关闭 | P0 | 支持优雅关闭、超时和强制终止 | 关闭后资源被释放，Execution 状态经过对账 |

## 9.4 Session 与 Execution 管理

| 编号 | 功能 | 优先级 | 需求说明 | 验收标准 |
|---|---|---|---|---|
| EX-001 | 创建平台 Session | P0 | 为 Agent 任务建立平台会话 | Session 与 Agent Version、Owner、Runtime Binding 关联 |
| EX-002 | Native Session Binding | P0 | 保存平台 Session 与 Codex Thread/Pi Session 映射 | 原生 ID 不作为平台主键 |
| EX-003 | 创建 Execution | P0 | 每次任务运行创建独立 Execution | 有唯一 ID、状态机和执行规格 |
| EX-004 | Execution Spec | P0 | 固定 Agent Version、Runtime、Workspace、Policy 和限制 | 执行中配置变更不影响当前任务 |
| EX-005 | 实时状态 | P0 | 展示排队、准备、执行、等待、终态和未知状态 | 状态来自持久化投影而非前端猜测 |
| EX-006 | 发送消息 | P0 | 将用户输入转换为 Runtime Message | 输入包含 commandId/idempotencyKey |
| EX-007 | 补充指令 | P1 | 在 Runtime 支持 steer/follow-up 时追加指令 | 不支持时明确提示或排队为下一次执行 |
| EX-008 | 中断执行 | P0 | 支持优雅中断并确认停止 | 未确认时不能显示已停止 |
| EX-009 | 关闭 Session | P1 | 关闭或归档不再使用的会话 | 不删除关联历史和产物 |
| EX-010 | 查询执行详情 | P0 | 查询状态、错误、Runtime 元信息和产物 | 详情字段权限正确、来源可追溯 |
| EX-011 | Execution Attempt | P1 | 同一 Task 的重试创建新的 Execution | 保留尝试次数和前序失败记录 |

## 9.5 Tools、Skills 与 MCP

| 编号 | 功能 | 优先级 | 需求说明 | 验收标准 |
|---|---|---|---|---|
| TS-001 | Tool Registry | P0 | 管理工具名称、描述、参数 Schema、版本和状态 | 工具参数在调用前校验 |
| TS-002 | Tool Binding | P0 | 将工具绑定到 Agent | Agent 只能请求已绑定工具 |
| TS-003 | Tool Policy | P0 | 在工具执行前进行 allow/deny/ask 判断 | 所有平台管理工具调用必须经过策略入口 |
| TS-004 | Tool Invocation 记录 | P0 | 记录调用、参数摘要、结果、耗时和错误 | 可从 Execution 时间线追踪 |
| TS-005 | Skill Registry | P0 | 管理 Skill 元数据、文件包和版本 | Skill 可检索、绑定和停用 |
| TS-006 | Skill Binding | P0 | 为 Agent 绑定指定 Skill | 运行时使用固定版本或摘要 |
| TS-007 | MCP Connection 基础管理 | P1 | 配置 MCP Server 连接和可用性 | 凭证加密保存，连接状态可见 |
| TS-008 | MCP Tool Governance | P2 | 工具发现、Schema 变更审核和发布 | 未审核工具不可被生产 Agent 调用 |
| TS-009 | 凭证隔离 | P0 | Agent 和模型输出不得读取明文密钥 | 日志、事件、Prompt 中不出现 Secret |

## 9.6 Context 与执行策略

| 编号 | 功能 | 优先级 | 需求说明 | 验收标准 |
|---|---|---|---|---|
| CT-001 | 基础 Context Builder | P0 | 装配 Agent 指令、Task 输入、授权文件和 Session 历史 | 每次 Execution 有 Context Snapshot 引用 |
| CT-002 | Context 来源记录 | P1 | 记录上下文来源、版本和摘要 | 可定位执行时使用的上下文 |
| CT-003 | Token Budget | P1 | 控制上下文长度并记录裁剪结果 | 超预算时有明确处理，不静默丢弃关键约束 |
| CT-004 | 敏感信息过滤 | P0 | 对上下文和事件中的凭证、敏感字段脱敏 | 测试集验证无明文泄露 |
| CT-005 | Policy Snapshot | P0 | 固定本次执行采用的策略版本和范围 | 执行中策略变化不篡改历史决策 |
| CT-006 | Context Governance | P2 | 管理组织/部门/团队/项目多层上下文 | 权限、版本、有效期和优先级可控 |

## 9.7 Event 与实时执行体验

| 编号 | 功能 | 优先级 | 需求说明 | 验收标准 |
|---|---|---|---|---|
| EV-001 | Canonical Event | P0 | 将 Runtime 原生事件映射为平台事件 | UI 不消费 Codex/Pi 原始协议 |
| EV-002 | 原始事件保留 | P0 | 保留必要原生事件及安全摘要 | 可诊断映射错误和版本变化 |
| EV-003 | Event Store | P0 | 事件持久化并建立关联 ID、Sequence | 服务重启后事件仍可查询 |
| EV-004 | SSE 推送 | P0 | 将已持久化事件推送给客户端 | 事件入库后才发布 |
| EV-005 | 断线续传 | P0 | 使用 Last-Event-ID 或游标续传 | 客户端断线后可补齐事件 |
| EV-006 | 事件时间线 | P0 | 按时间展示消息、工具、审批、文件和状态事件 | 同 Session 顺序稳定 |
| EV-007 | 事件筛选 | P1 | 按类型、时间、Agent 和 Task 筛选 | 不改变事件事实记录 |
| EV-008 | 高频事件合并 | P1 | 对文本 Delta 做批量或合并推送 | 不影响最终消息完整性 |
| EV-009 | 事件版本兼容 | P0 | 事件 Schema 带版本 | 新旧消费者能明确处理兼容性 |

## 9.8 Artifact 产物管理

| 编号 | 功能 | 优先级 | 需求说明 | 验收标准 |
|---|---|---|---|---|
| AR-001 | Workspace 输出扫描 | P0 | 扫描受控输出目录并发现文件 | 不扫描或暴露工作区外路径 |
| AR-002 | Artifact 登记 | P0 | 创建 Artifact 元数据和来源关联 | 每个 Artifact 关联 Task/Execution/Agent |
| AR-003 | Artifact 存储 | P0 | 文件上传至对象存储或受控文件存储 | 校验大小、MIME 和 checksum |
| AR-004 | Artifact 下载 | P0 | 授权用户获取文件 | 下载地址短期有效且鉴权 |
| AR-005 | Artifact 版本 | P1 | 同一逻辑产物产生新版本，不覆盖旧版本 | 版本可查、来源可追踪 |
| AR-006 | 基础格式校验 | P0 | 检查存在、可读、格式和大小 | 校验失败有明确原因 |
| AR-007 | 结构/内容验收 | P1 | 按任务要求校验章节、字段、证据 | 可配置验收规则 |
| AR-008 | Artifact 预览 | P1 | 支持文本、Markdown、JSON 等预览 | 不执行不可信文件内容 |
| AR-009 | Artifact 来源链 | P0 | 记录产生它的 Task、Execution、Agent 和事件 | 可从产物追溯执行来源 |

## 9.9 Approval 与安全治理

| 编号 | 功能 | 优先级 | 需求说明 | 验收标准 |
|---|---|---|---|---|
| AP-001 | 基础策略决策 | P0 | 对工具和文件操作进行 allow/deny/ask 决策 | 默认拒绝未配置的高风险操作 |
| AP-002 | Codex Approval Bridge | P0 | 接收 Codex server-initiated approval request | 能按原始请求 ID 和可用决策响应 |
| AP-003 | Pi Tool Approval | P0 | 对平台托管工具在 Gateway 执行前进行策略检查 | Pi 内置工具不能被误认为天然受控 |
| AP-004 | 简单确认 | P0 | 对 MVP 范围内的高风险操作提供确认或拒绝 | 确认绑定具体操作和参数摘要 |
| AP-005 | 持久化审批中心 | P1 | 审批可跨 Worker 重启保存、分派和续跑 | Pending 状态持久化，决策可审计 |
| AP-006 | 审批超时 | P1 | 超时后按策略拒绝、取消或请求重新确认 | 不允许无限等待 |
| AP-007 | 审批后复核 | P1 | 执行前重新检查策略、参数摘要和资源状态 | 参数变化时原批准失效 |
| AP-008 | 审批授权边界 | P0 | Session 级授权不能自动变成永久授权 | 权限作用域清晰可审计 |

## 9.10 V1.1 多 Agent 协作

| 编号 | 功能 | 优先级 | 需求说明 | 验收标准 |
|---|---|---|---|---|
| MA-001 | Mission 创建 | P1 | 将用户完整目标建模为 Mission | Mission 有目标、约束、所有者和状态 |
| MA-002 | Planner 计划生成 | P1 | 输出结构化 Task DAG | 符合 Schema 且有输入/输出/验收条件 |
| MA-003 | DAG 校验 | P1 | 校验依赖存在、无环、规模和预算限制 | 非法计划不能执行 |
| MA-004 | 计划确认 | P1 | 按策略要求用户确认计划 | 未确认的计划不进入执行 |
| MA-005 | Agent Router | P1 | 按 Capability、权限、Runtime 能力和健康筛选 | 选择依据可解释、可追踪 |
| MA-006 | Dispatcher | P1 | 将 Ready Task 投递到执行队列 | 仅调度依赖已满足任务 |
| MA-007 | 并行执行 | P1 | 并发运行独立 Task | 并发不超过用户/项目/系统配额 |
| MA-008 | Dependency Manager | P1 | 维护 DAG 状态和下游阻塞传播 | 上游失败时下游不能误启动 |
| MA-009 | Supervisor | P1 | 监督进度、失败、重试、改派和重规划 | 重试和重规划次数有上限 |
| MA-010 | Handoff | P1 | Agent 间传递任务、上下文 Manifest 和产物引用 | 目标 Agent 只接收授权上下文 |
| MA-011 | Result Aggregator | P1 | 汇总子任务 Artifact | 汇总产物保留来源关系 |
| MA-012 | Mission Acceptance | P1 | 验证目标和必需产物 | Mission 完成条件可解释 |
| MA-013 | Mission Cancel | P1 | 取消 Mission 并传播到 Task/Execution | 未启动任务取消，运行中任务按策略中断 |

## 9.11 V1.2 企业治理

| 编号 | 功能 | 优先级 | 需求说明 | 验收标准 |
|---|---|---|---|---|
| GOV-001 | 组织/部门/团队 | P2 | 建立组织结构和成员关系 | 资源范围可关联组织单元 |
| GOV-002 | 项目权限 | P2 | 管理项目成员和资源授权 | 越权读取被拒绝 |
| GOV-003 | RBAC/ABAC | P2 | 角色、资源、动作和属性策略 | 策略可测试、版本化和审计 |
| GOV-004 | Context Governance | P2 | 多层上下文管理 | 来源、权限、有效期和版本可查 |
| GOV-005 | Evaluation Center | P2 | 管理数据集、评估器、结果和报告 | 评估可重复执行 |
| GOV-006 | Cost Center | P2 | 按组织/项目/Agent/Runtime 归集成本 | 精确值与估算值明确区分 |
| GOV-007 | Audit Center | P2 | 管理配置、授权、审批和执行审计 | 审计链可检索、不可随意篡改 |
| GOV-008 | Agent 发布治理 | P2 | 发布审批、灰度、回滚和兼容性验证 | 生产 Agent 版本有明确发布状态 |
| GOV-009 | 配额管理 | P2 | 管理并发、超时、预算和工具额度 | 超额时按策略拒绝或排队 |

---

# 10. 业务规则

## 10.1 Agent 管理规则

1. Agent 必须有唯一 ID、名称、职责描述和生命周期状态。
2. Agent 发布后形成不可变 AgentVersion。
3. 每个 Execution 固定引用一个 AgentVersion，不允许运行中自动切换版本。
4. Agent 绑定的 Runtime 必须处于可用状态，并满足 Required Capabilities。
5. Agent 绑定 Tool/Skill 仅表示可申请使用，不代表自动获得最终授权。
6. Agent 停用后禁止新任务使用，但不影响历史 Session、Execution 和 Artifact。
7. Agent 归档不等于删除历史数据；删除应遵循数据保留策略。

## 10.2 Runtime 与 Capability 规则

1. Runtime Profile 必须指定 Runtime 类型、Adapter、版本约束和启动配置引用。
2. Adapter 启动时必须执行版本/协议兼容检查。
3. Capability 状态区分 supported、emulated、degraded、unsupported、unknown。
4. 任务硬性要求的能力为 unsupported/unknown 时，不得开始执行。
5. 软性能力不足时，只有存在明确降级方案且用户/策略允许，才可继续。
6. 不允许在业务代码中散布按 Runtime 名称判断的能力分支。
7. Runtime Instance 状态与 Execution 状态分开维护。

## 10.3 Task / Execution 规则

1. Task 表示用户要完成的工作；Execution 表示一次具体执行尝试。
2. 同一 Task 的重试必须创建新 Execution，不覆盖历史执行。
3. 每个 Execution 在启动前必须生成 Execution Spec。
4. 长任务通过异步方式运行，HTTP 请求只返回资源 ID，不等待执行完成。
5. 终态只能由领域服务根据 Runtime 最终状态、工具状态和验收结果确认。
6. 用户取消、Runtime 中断、进程终止是不同事件和状态。
7. 未确认停止的 Execution 不得标记为 Interrupted/Cancelled。
8. 状态 Unknown/NeedsAttention 不能被当作成功或普通失败自动处理。

## 10.4 事件规则

1. Event 是不可变事实；更正通过追加事件完成。
2. 事件先持久化，再推送 SSE。
3. 每个事件至少包含 event_id、event_version、event_type、source、occurred_at、received_at、sequence、关联 ID。
4. 同一 Session 内必须提供稳定可恢复的事件顺序。
5. 消费者按 at-least-once 语义设计，并使用 event_id 去重。
6. 原生事件与规范化事件应双轨保留必要信息。
7. 原生 payload 必须进行敏感字段脱敏和大小限制。
8. 高频 Delta 可以合并，但最终消息快照必须完整。

## 10.5 Tool 与 Approval 规则

1. 平台管理的 Tool 调用必须经过 Tool Gateway 或等价受控执行入口。
2. 默认拒绝未登记、未绑定或未授权的工具。
3. 策略决策输入包括 actor、Agent、Agent Version、Task、Project、Tool、参数摘要、Workspace、风险等级和 Policy Version。
4. `allow` 只允许本次明确操作；不能隐式扩大到其他工具或资源。
5. `ask` 必须创建可追踪的 ApprovalRequest。
6. Approval 绑定具体参数摘要/哈希，参数发生变化必须重新审批。
7. Approval 通过后执行前应重新校验策略和资源状态。
8. `acceptForSession` 等 Runtime 原生语义不得自动变成平台永久授权。
9. Approval 不替代 Sandbox；Sandbox 不替代业务授权。
10. Pi 内置工具若无法被平台拦截，必须通过禁用、受限 Workspace 或外部隔离方式处理，不能假设已受平台策略保护。

## 10.6 Artifact 规则

1. Artifact 是平台管理的正式交付物，不等同 Runtime Item 或聊天消息。
2. Agent 自述“文件已生成”不能作为 Artifact 创建成功的唯一依据。
3. Artifact 必须经过真实文件发现或可信工具返回进行登记。
4. Artifact 保存 checksum、MIME、大小、版本和来源关联。
5. 同一逻辑 Artifact 更新内容时创建新版本，不覆盖旧版本。
6. 只有达到任务要求的验收条件，才可将 Artifact 标记为 Valid/Accepted。
7. 失败或无效产物可保留用于诊断，但不能作为已验收交付。

## 10.7 并发、重试与调度规则（V1.1）

1. Task 仅在所有必需依赖成功后进入 Ready。
2. DAG 必须无环；非法依赖不能执行。
3. 同一 Task 同一时刻最多存在一个有效执行尝试，除非显式配置对照/竞速执行。
4. 重试次数、退避、最大总时长和成本上限必须有限制。
5. 非幂等工具调用不得盲目重放。
6. 失败 Task 的下游任务按策略 Blocked、重试等待或重新规划。
7. Mission 取消必须阻止新 Task 调度，并向运行中 Task 传播中断请求。
8. Supervisor 不能绕过状态机、Policy 或 Approval 修改执行状态。
9. 并发上限按系统、项目、用户和 Runtime 共同约束。

## 10.8 数据和版本规则

- 平台 ID 与 Runtime 原生 ID 分离。
- Execution、Event、Artifact、Approval 均有稳定的关联 ID。
- 配置快照和审计记录不得保存明文 Secret。
- 重要配置、事件和产物版本不可原地覆盖。
- 数据保留、归档和删除策略由平台配置控制。
- 所有时间戳使用 UTC 存储，前端按用户时区展示。

## 10.9 **业务规则与异常边界**

| 编号   | 业务规则                     | 处理要求                                         |
| ------ | ---------------------------- | ------------------------------------------------ |
| WS-R01 | Workspace 可以包含多个 Task  | 不限制 Task 数量，但受系统配额约束               |
| WS-R02 | Task 独立执行                | 单个 Task 失败不得导致其他 Task 失败             |
| WS-R03 | Workspace 默认共享只读上下文 | 写入共享资源必须经过权限检查                     |
| WS-R04 | Task 独立工作目录            | 不允许不同 Task 默认共用临时目录                 |
| WS-R05 | Workspace 并发限制           | 超出并发上限时进入排队状态                       |
| WS-R06 | Task 依赖检查                | 依赖未满足时禁止启动下游 Task                    |
| WS-R07 | 共享文件冲突                 | 多 Task 修改同一共享文件时必须进行冲突检测       |
| WS-R08 | Workspace 归档               | 不允许新建任务，但保留历史执行记录和产物         |
| WS-R09 | Workspace 删除               | 存在运行中的 Task 时禁止直接物理删除             |
| WS-R10 | Task 取消                    | 取消一个 Task 不应自动取消 Workspace 中其他 Task |

---

# 11. 异常与边界条件

## 11.1 Runtime 启动与协议异常

| 异常场景 | 系统行为 | 用户可见状态/提示 | 是否自动重试 |
|---|---|---|---|
| Runtime 未安装或找不到可执行文件 | 启动前失败，保留诊断信息 | Runtime 未安装或路径不可用 | 否，需管理员修复 |
| Runtime 版本不兼容 | 拒绝生产执行 | 当前版本不受支持 | 否 |
| 初始化握手超时 | 关闭连接并记录协议错误 | Runtime 初始化失败 | 可按有限策略重试 |
| JSON-RPC/JSONL 格式错误 | 隔离连接，保存脱敏原始片段 | Runtime 协议异常 | 通常否 |
| Runtime 认证失败 | 不继续提交任务 | 认证失败，请检查凭证 | 修复凭证后重试 |
| Runtime 启动后立即退出 | 收集 exit code/stderr，清理资源 | Runtime 启动失败 | 视错误分类 |
| Pi stdout 混入非协议日志 | 解析失败，判定 Worker/Adapter 协议故障 | Runtime 通信异常 | 修复实现后重试 |

## 11.2 执行过程异常

| 异常场景 | 系统行为 | 用户可见状态/提示 | 处理原则 |
|---|---|---|---|
| 模型限流 | 按 Retry-After/退避策略等待或失败 | 模型服务繁忙 | 有上限重试 |
| 模型上下文超限 | 触发上下文压缩/裁剪策略或失败 | 输入内容过长 | 不静默丢弃关键约束 |
| 工具超时 | 查询外部操作状态 | 工具执行超时，正在确认结果 | 不盲目重放非幂等操作 |
| 工具参数 Schema 错误 | 拒绝调用并记录 | 工具参数不合法 | 不重试相同参数 |
| 工具越权 | Policy 拒绝 | 操作未获授权 | 不允许 Runtime 绕过 |
| 审批拒绝 | 阻止工具执行并向 Runtime 返回拒绝 | 操作已被拒绝 | 不自动改写参数绕过 |
| 审批过期 | 标记 Expired 并按策略停止动作 | 审批已过期 | 需重新发起审批 |
| Workspace 空间不足 | 停止继续写入，保留诊断 | 工作空间容量不足 | 清理/扩容后新尝试 |
| Sandbox 拒绝 | 记录策略和资源边界 | 操作被运行环境阻止 | 需调整权限或任务范围 |

## 11.3 连接与恢复异常

| 异常场景 | 系统行为 | 用户可见状态/提示 | 处理原则 |
|---|---|---|---|
| 浏览器/SSE 断开 | 后台任务继续执行，客户端可按游标恢复 | 连接中断，重连后恢复时间线 | 不影响 Execution |
| API 进程重启 | 从数据库恢复状态投影和命令 | 任务状态重新加载 | 数据库为平台真相 |
| Worker 心跳丢失 | 标记 Suspect，检查进程和租约 | 执行状态待确认 | 不立即判定失败 |
| Runtime 仍运行但连接断开 | 重连并对账 | 正在恢复连接 | Reconcile First |
| Runtime 已退出但 Session 可恢复 | 重新创建进程并恢复 Session | 正在恢复执行环境 | 依据 Capability |
| Runtime 不支持恢复 | 标记失败或 NeedsAttention | 当前 Runtime 无法恢复 | 不伪造恢复成功 |
| 命令已发送但响应丢失 | Command 标记 UNKNOWN，查询 Runtime 状态 | 正在确认任务是否已接收 | 未确认前不重放 |
| 事件缺口无法补齐 | 标记 Gap，保存快照和缺口信息 | 部分执行细节无法恢复 | 终态以可信快照为准 |
| Worker 崩溃后重复投递 | 幂等键和 Execution 锁防重复执行 | 不重复创建副作用 | 至少一次投递安全 |

## 11.4 任务与产物边界条件

| 边界条件 | 预期行为 |
|---|---|
| 用户提交空任务 | 阻止提交并提示补充目标 |
| 用户提交超大输入/附件 | 在入口限制大小和类型，明确提示 |
| Agent 在提交后被停用 | 已创建 Execution 继续按固定版本执行；新任务不可使用 |
| Agent 发布新版本 | 仅新 Execution 使用新版本 |
| Runtime 能力在执行前变化 | 重新 Probe；不满足硬性能力时拒绝启动 |
| 执行期间 Runtime Profile 被修改 | 当前 Execution 继续使用已冻结快照 |
| 用户重复点击提交 | 通过幂等键防止重复创建任务 |
| 用户重复点击停止 | 返回当前停止状态，不创建多个冲突命令 |
| Artifact 同名 | 通过 Artifact ID 和版本区分，不覆盖 |
| Artifact 上传中断 | 单独重试上传，不重跑整个 Agent |
| Artifact 无法读取 | 标记 Invalid，保留错误和来源 |
| Artifact 超过大小限制 | 拒绝登记或进入受限存储流程 |
| Artifact 中包含不可信脚本 | 预览时不得自动执行 |
| 任务结束但无产物 | 若任务要求交付文件则验收失败；纯对话任务按任务类型判断 |
| Agent 返回完成但 Runtime 状态未知 | 不能标记成功，进入 Unknown/NeedsAttention |

## 11.5 V1.1 多 Agent 边界条件

- Planner 生成重复 Task Key：拒绝计划并要求修正。
- DAG 存在环：拒绝执行。
- Task 无可用 Agent：标记 Blocked，提示能力缺口。
- Agent 被停用或 Runtime 不健康：调度前重新路由；运行中不自动替换执行身份。
- 上游 Task 失败：下游不得提前启动，除非明确配置允许失败继续。
- 并行 Task 中部分成功、部分失败：Mission 进入部分完成/需处理状态，不得简单判为成功。
- Supervisor 连续重规划：设置次数、成本和时间上限。
- Handoff 上下文超出目标 Agent 权限：过滤或拒绝交接。
- Aggregator 缺少必需产物：Mission 不通过验收。
- Mission 取消时某个 Runtime 无法确认停止：Mission 进入 NeedsAttention，保留该执行的隔离和监控。

---

# 12. 非功能需求（NFR）

## 12.1 安全性

| 编号 | 要求 | 说明与验收方向 |
|---|---|---|
| NFR-SEC-01 | 服务端鉴权授权 | 所有 API 和资源读取都必须执行服务端权限校验 |
| NFR-SEC-02 | 最小权限 | Runtime、Agent、Tool、Workspace 只获得完成任务所需的最小权限 |
| NFR-SEC-03 | 默认拒绝 | 未登记、未授权或能力未知的敏感操作默认拒绝 |
| NFR-SEC-04 | Sandbox 隔离 | Runtime 使用独立工作目录和受限执行环境 |
| NFR-SEC-05 | Secret 管理 | 密钥存储在 Secret Store/环境安全引用中，不进入 Prompt、Artifact、Event 和普通日志 |
| NFR-SEC-06 | 参数脱敏 | 审批摘要、日志、事件和诊断信息不暴露敏感参数 |
| NFR-SEC-07 | Prompt Injection 防护 | Runtime 输出、网页内容、文件内容和 MCP 返回均视为不可信数据 |
| NFR-SEC-08 | 路径安全 | 文件访问限制在授权 Workspace；处理符号链接和路径穿越 |
| NFR-SEC-09 | 网络安全 | 对外部网络访问实施允许列表/代理策略；避免 SSRF 和内网探测 |
| NFR-SEC-10 | 审批不可绕过 | 所有平台管理的高风险工具必须在执行前完成策略与审批检查 |
| NFR-SEC-11 | 审计 | 记录关键授权、拒绝、配置变更和管理操作 |
| NFR-SEC-12 | 运行时隔离 | 不可信 Runtime 扩展不得直接获得宿主高权限 |

## 12.2 可靠性与恢复

- 任务状态、Execution、Command、Event、Approval 和 Artifact 元数据必须持久化。
- SSE 客户端断开不得导致后台任务被取消。
- Runtime Worker 必须有健康检查、心跳和进程退出检测。
- 命令和事件按 at-least-once 设计，关键操作必须幂等或具备对账能力。
- 不确定状态必须显式表达，不得自动转换为成功。
- 任务重试必须创建新的 Execution Attempt。
- Artifact 上传失败应与 Agent 执行重试解耦。
- 数据库和对象存储应有备份与恢复策略。

## 12.3 性能与容量

具体阈值通过压测确定，首版至少建立以下性能基线：

| 指标 | 产品要求 | 验证方式 |
|---|---|---|
| API 响应 | 创建任务等接口快速返回资源 ID，不等待 Runtime 完成 | API 压测 |
| 事件延迟 | Runtime 事件入库后及时推送给在线客户端 | 端到端时间戳测量 |
| 并发执行 | 支持按配置限制并发，不允许无界启动 Runtime | 并发压测 |
| 事件吞吐 | 高频 Delta 合并/批量写入，避免事件表被无意义碎片占满 | 压测与数据库监控 |
| 大文件 | Artifact 上传采用流式/分片或受控上传机制 | 大文件测试 |
| 资源限制 | 对 CPU、内存、磁盘、进程数和执行时长设限 | Worker/Sandbox 压测 |

## 12.4 可观测性

每次任务必须能够通过统一 ID 追踪：

- mission_id（V1.1 起）
- task_id
- execution_id
- session_id
- runtime_instance_id
- runtime_type
- adapter_version
- native_session_id（受控展示）
- command_id
- event_id
- correlation_id

日志、指标和 Trace 至少覆盖：

- Runtime 启动、握手、断连、退出和重连。
- Session 创建、恢复、关闭。
- Execution 开始、完成、中断、失败和未知。
- Tool 调用、策略决策和审批。
- Artifact 发现、上传和验证。
- Worker 心跳、资源使用和队列延迟。
- 模型/工具用量（数据可用时）。

## 12.5 可维护性与可扩展性

- 新增 Runtime 应通过实现 Runtime Contract 完成，不修改 Orchestrator 和前端主流程。
- Runtime 私有类型不得渗透到 Domain/Application 公共接口。
- Runtime/Adapter/Schema 版本必须记录并锁定。
- Canonical Event 和 API 使用显式版本。
- Adapter 必须具备 Contract Test、Fixture Test 和真实 Runtime 集成测试。
- 模块依赖遵循 Domain/Application/Infrastructure 分层，避免循环依赖。
- V1 采用模块化单体，只有在吞吐、部署或团队边界确实需要时再拆分服务。

## 12.6 兼容性与可移植性

- Runtime 版本不兼容时必须阻止生产执行。
- 运行环境应明确支持的操作系统、Shell、文件系统和 Sandbox 能力。
- 任务输入、Artifact 和事件协议尽量采用跨 Runtime 的平台格式。
- 对不支持的功能给出可解释的降级说明。
- 不承诺不同 Runtime 的输出内容、工具行为和恢复语义完全一致。

## 12.7 隐私与数据保留

- 仅收集完成任务和审计所需的数据。
- 对原始 Runtime Payload、日志和 Artifact 设置访问权限和保留期限。
- Secret、访问令牌和不必要的个人敏感信息不得进入事件和普通日志。
- 删除和归档应遵循平台的数据保留策略，并保留必要的审计元数据。
- 用户下载 Artifact 时必须执行资源授权校验。

---

# 13. MVP 交付方案与阶段计划

## 13.1 MVP 产品交付目标

MVP 的目标不是演示两个 Runtime 能够启动，而是让真实用户能够完成一个可追踪、可控制、可验收的任务。

**MVP 完成定义：** 用户可以创建/使用一个已发布 Agent，选择 Codex 或 Pi，提交一个任务，实时查看统一执行过程，在必要时停止任务，最终获得可下载的 Artifact；如果运行失败，能够看到明确状态和诊断信息，且所有任务、事件、会话、运行时映射和产物均可追溯。

## 13.2 MVP Epic 拆分

| Epic | 主要内容 | 关键交付 | 优先级 |
|---|---|---|---|
| E0 基础工程 | 应用骨架、配置、数据库迁移、日志、CI | 可运行服务和基础环境 | P0 |
| E1 身份与资源 | 基础用户、角色、Workspace | 可鉴权的任务入口 | P0 |
| E2 Agent Platform | Agent Registry、Definition、Version、Binding | Agent 管理闭环 | P0 |
| E3 Runtime Control | Runtime Profile、Adapter Registry、Capability Probe | 可发现和选择 Runtime | P0 |
| E4 Codex Adapter | App Server 生命周期、Thread/Turn、事件、中断 | Codex 端到端执行 | P0 |
| E5 Pi RPC Adapter | 子进程、JSONL、Session、事件、中断 | Pi 端到端执行 | P0 |
| E6 Execution & Session | Task、Execution、Session、状态机、Execution Spec | 单任务执行闭环 | P0 |
| E7 Event System | Canonical Event、Event Store、SSE、断线续传 | 实时执行时间线 | P0 |
| E8 Tool & Skill | Registry、Binding、基础 Policy | Agent 能力可配置和受控 | P0 |
| E9 Workspace & Artifact | 隔离目录、扫描、登记、存储、下载、校验 | 产物交付闭环 | P0 |
| E10 Security & Diagnostics | Secret 隔离、日志脱敏、错误映射、健康检查 | 基础安全和可诊断性 | P0 |
| E11 Acceptance & Hardening | Contract/E2E/故障注入/文档 | 可交付版本 | P0 |

## 13.3 推荐开发顺序

```text
1. Domain Model / API Schema / State Machine
          ↓
2. Runtime Contract + Capability Model
          ↓
3. Runtime Worker + Process Supervisor
          ↓
4. Codex Adapter
          ↓
5. Pi RPC Adapter
          ↓
6. Session / Execution / Command Persistence
          ↓
7. Event Mapper / Event Store / SSE
          ↓
8. Tool Registry / Policy / Skill Registry
          ↓
9. Workspace / Artifact / Validation
          ↓
10. Workbench UI / Agent Management UI
          ↓
11. Contract Tests / E2E / Failure Injection
```

产品界面不应先于执行模型和状态机冻结。建议先用最小页面验证端到端任务，再逐步完善 Agent 管理和管理控制台。

## 13.4 MVP 端到端验收用例

| 编号 | 用例 | 通过条件 |
|---|---|---|
| MVP-01 | 创建 Research Agent 并绑定 Codex | Agent 发布成功，Runtime 能力满足配置 |
| MVP-02 | 创建 Product Agent 并绑定 Pi RPC | Agent 发布成功，Pi RPC 可正常通信 |
| MVP-03 | 使用 Codex 发起任务 | 创建 Task/Session/Execution，状态进入 Running |
| MVP-04 | 使用 Pi 发起任务 | 平台 API 和 UI 流程与 Codex 一致 |
| MVP-05 | 实时事件 | 消息、工具、状态和错误事件统一展示 |
| MVP-06 | SSE 断线重连 | 客户端重连后可从游标补齐事件 |
| MVP-07 | 中断执行 | Runtime 确认停止后才显示 Interrupted |
| MVP-08 | Artifact 交付 | 文件真实存在、登记、校验并可下载 |
| MVP-09 | Runtime 断连 | 状态进入 Disconnected/Recovering/Unknown 等真实状态，不误报成功 |
| MVP-10 | 工具权限 | 未授权工具调用被拒绝，授权范围可追踪 |
| MVP-11 | Agent 版本固定 | 发布新版本不影响正在运行的 Execution |
| MVP-12 | 运行时可替换 | 同一任务入口可使用 Codex 或 Pi，不改前端业务协议 |
| MVP-13 | Secret 安全 | 日志、事件、Artifact 和模型输出中无明文凭证 |
| MVP-14 | 产物来源 | 可从 Artifact 追踪到 Task、Execution、Agent Version 和来源事件 |
| MVP-15 | 一个 Workspace 创建多个 Task | 同一个 Workspace 可以创建多个独立 Task         |
| MVP-16 | 多 Task 独立执行             | 一个 Task 失败或中断不影响其他 Task            |
| MVP-17 | Task 工作目录隔离            | 不同 Task 的临时文件和执行目录相互隔离         |
| MVP-18 | Workspace 状态汇总           | Workspace 可以正确展示所有 Task 的状态         |
| MVP-19 | Workspace 并发限制           | 超过并发上限的 Task 正确进入排队状态           |
| MVP-20 | Task Artifact 关联           | 每个 Artifact 可以追溯到对应 Task 和 Execution |

## 13.5 V1.1 里程碑

- Mission 与 Task DAG 模型冻结。
- Planner Schema 和 DAG Validator 通过测试。
- Router 只选择已授权且满足 Capability 的 Agent。
- Dispatcher 和 Dependency Manager 正确处理并行、依赖和阻塞。
- Approval Broker 可跨 Worker 重启。
- Recovery Coordinator 能识别 R1-R4 恢复等级。
- Supervisor 重试、改派和重规划有边界。
- Aggregator 与 Mission Acceptance 能产出可验收结果。

## 13.6 V1.2 里程碑

- 组织和项目资源范围生效。
- Context 有来源、版本、权限和有效期。
- RBAC/ABAC 策略有测试、发布和审计。
- Evaluation 可重复执行并比较 Agent 版本。
- Cost Center 可区分精确计量与估算。
- 审计记录能还原关键授权和执行决策。
- Agent/Skill 发布与回滚可控。

---

# 14. 验收标准与质量门禁

## 14.1 产品验收维度

| 维度 | 验收标准 |
|---|---|
| 功能完整性 | P0 功能均可通过 UI/API 完成，不依赖手工改数据库 |
| Runtime 兼容性 | Codex/Pi Adapter 契约测试和真实集成测试通过 |
| 状态准确性 | UI 不把 Unknown、Disconnected 或 NeedsAttention 显示为成功 |
| 事件可靠性 | 事件持久化、顺序、幂等和断线续传满足约定 |
| 权限安全 | 越权任务、工具调用和产物访问被拒绝 |
| 产物可靠性 | Artifact 有来源、checksum、格式和可读性校验 |
| 故障恢复 | 故障注入后状态可识别，不能安全恢复时明确要求人工处理 |
| 可诊断性 | 通过核心 ID 能定位一次执行的 API、Worker、Runtime、事件和产物 |
| 版本一致性 | Execution 固定 Agent、Adapter、Runtime 和策略版本快照 |
| 文档交付 | API、运行环境、故障处理、升级和安全限制文档完整 |

## 14.2 测试分层

- Unit Test：领域状态机、Capability Resolver、Policy、Event Mapper、Error Mapper、Artifact Validator。
- Adapter Contract Test：每个 Adapter 对 Runtime Contract 的实现一致性。
- Fixture Test：Codex JSON-RPC、Pi JSONL 事件和错误样本。
- Integration Test：数据库、队列、对象存储、Worker、Runtime 进程。
- E2E Test：Agent 创建、任务执行、事件展示、中断、Artifact 交付。
- Security Test：越权、路径穿越、Secret 泄漏、Prompt Injection、审批绕过。
- Resilience Test：Runtime 退出、Worker 崩溃、网络断开、重复命令、事件重复和存储故障。
- Regression Test：Runtime/Adapter/Agent Version 升级后的兼容性。

## 14.3 发布门禁

任何 V1.x 版本发布前至少满足：

1. P0 验收项全部通过。
2. 不存在未解决的严重安全问题。
3. Codex 和 Pi Adapter 契约测试通过。
4. 关键状态机与故障场景测试通过。
5. 数据迁移和备份恢复方案经过验证。
6. Runtime 版本、Adapter 版本和协议 Schema 已锁定。
7. 运行手册、故障诊断和升级说明已更新。
8. 对无法恢复、无法确认的状态有明确的用户提示和人工处理路径。

---

# 15. 产品风险与应对

| 风险 | 影响 | 应对策略 |
|---|---|---|
| Runtime API 快速变化 | Adapter 兼容性破坏 | 版本锁定、Schema 生成、Contract Test、兼容矩阵 |
| 不同 Runtime 能力不一致 | 用户误以为所有 Agent 能力相同 | Capability Profile、显式降级和任务前校验 |
| Runtime 内置工具绕过平台策略 | 越权和数据风险 | 禁用不受控工具、Tool Gateway、Sandbox 和最小权限 |
| 恢复语义被过度承诺 | 重复执行和副作用 | Reconcile First、UNKNOWN 状态、幂等键和人工协调 |
| Event 数据量过大 | 存储和 UI 性能下降 | Delta 合并、事件分层、归档和保留策略 |
| Agent 输出不可验收 | 用户无法信任交付物 | Artifact Validator、Schema、证据和人工验收 |
| 多 Agent 过早引入 | 系统复杂度和调试成本暴涨 | V1.0 严格单任务闭环，V1.1 再引入 DAG |
| 过早微服务化 | 部署、调试和数据一致性成本增加 | 模块化单体 + 独立 Runtime Worker |
| 审批被误认为安全隔离 | 仍可能发生越权副作用 | 明确审批与 Sandbox 是不同控制层 |
| LLM Planner 生成非法计划 | 任务死锁、循环或越权 | Schema/DAG/Policy/Capability 多重校验 |
| 成本数据不准确 | 错误预算决策 | 标记数据来源和精确度，估算值不得伪装精确值 |

---

# 16. 产品决策与待确认事项

## 16.1 已建议冻结的产品决策

| 决策编号 | 决策 | 原因 |
|---|---|---|
| PD-001 | V1.0 定位为多 Runtime 单 Agent 任务执行平台 | 先验证执行协议和数据闭环 |
| PD-002 | 首批 Runtime 为 Codex App Server 和 Pi RPC | 两种不同协议形态可验证抽象边界 |
| PD-003 | Pi SDK 不作为 MVP 必须实现的第二套 Pi 接入 | 先用 RPC 获得进程隔离和跨语言边界 |
| PD-004 | 平台 Agent Definition 独立于 Runtime 配置 | 避免被单一 Runtime 锁定 |
| PD-005 | 平台 Session 与 Runtime Native Session 分离 | 支持多 Runtime 和会话映射 |
| PD-006 | Event 与 Artifact 分离建模 | 执行事实和正式交付物职责不同 |
| PD-007 | V1.0 基础 Policy 与受控确认；V1.1 完整 Approval Broker | 保持安全底线，同时控制 MVP 复杂度 |
| PD-008 | V1.0 不做完整 Mission DAG | 多 Agent 协作依赖可靠单 Agent 底座 |
| PD-009 | 模块化单体 + 独立 Runtime Worker | 减少分布式复杂度，同时隔离 Runtime 进程 |
| PD-010 | 不以 Agent 自述或 Runtime 进程存活作为成功标准 | 终态必须依据执行状态和产物验收 |

## 16.2 待确认事项

| 编号 | 待确认问题 | 建议默认值 | 决策影响 |
|---|---|---|---|
| Q-001 | V1.0 是单用户本地部署还是团队共享部署？ | 单部署实例、基础用户与角色；暂不做完整多租户 | 身份、数据隔离和部署模型 |
| Q-002 | V1.0 是否需要多用户同时使用？ | 支持基础用户鉴权，但先限制并发和管理能力 | Worker、Session 和权限 |
| Q-003 | V1.0 是否需要远程 Runtime Worker？ | 首版本机/同一受控环境 Worker，接口预留远程化 | 部署和网络安全 |
| Q-004 | Workspace 的默认隔离级别？ | 每次 Execution 独立目录，禁止任意宿主路径 | Sandbox 和文件访问 |
| Q-005 | MVP 是否允许 Agent 访问公网？ | 默认按 Tool/Runtime Profile 配置，未授权不开放 | 网络策略和研究场景 |
| Q-006 | V1.0 是否需要模型供应商管理界面？ | 先使用 Model Profile 引用，不建设完整 Model Gateway | 模型配置范围 |
| Q-007 | Artifact 默认保留多久？ | 可配置；开发试点期先不自动删除 | 存储成本和审计 |
| Q-008 | 高风险操作是否必须人工审批？ | 默认拒绝或受控确认，具体按风险策略 | Approval UX 和执行治理 |
| Q-009 | V1.1 是否引入 Temporal？ | 先以数据库任务队列验证；长流程可靠性需求明确后选定 Temporal | Workflow 架构 |
| Q-010 | V1.2 是否支持多租户 SaaS？ | 不纳入当前基线，待商业模式和隔离需求明确后决策 | IAM、数据隔离和部署 |

---

# 17. 与上位架构文档的对应关系

## 17.1 产品模块与五大自研核心映射

| 产品模块 | 对应自研核心 | 说明 |
|---|---|---|
| Runtime 管理 | Agent Runtime Adapter | 用户配置和查看 Runtime；Adapter 负责协议与进程 |
| Agent 中心 | Agent Platform | Agent Definition、版本、能力和生命周期 |
| 任务执行治理 | Harness Governance | Context、Policy、Approval、Execution、Recovery |
| Mission 协作中心 | Multi-Agent Orchestrator | Mission、Task DAG、Router、Dispatcher、Supervisor |
| 事件时间线 | Event System | Canonical Event、持久化、SSE 和历史回放 |
| 产物中心 | Artifact System | 文件登记、版本、存储和验收 |
| 运行环境管理 | Harness / Infrastructure | Workspace、Sandbox、Secret 和资源隔离 |
| 治理中心 | V1.2 横向能力 | Context Governance、Evaluation、Cost、Audit |

## 17.2 Runtime Adapter 关键能力到产品行为映射

| Runtime Adapter 能力 | 产品行为 | 用户可见表现 |
|---|---|---|
| `probe()` / Capability Probe | 执行前验证 Runtime 可用性和能力 | Runtime 健康状态、能力标签 |
| `createRuntime()` / `attachRuntime()` | 创建或连接 Runtime 实例 | 任务准备/启动状态 |
| `createSession()` / `resumeSession()` | 创建或恢复 Runtime 会话 | 平台 Session 详情 |
| `sendMessage()` | 提交任务输入 | 任务开始执行 |
| Event Mapper | 将原生事件转换为统一事件 | 消息、工具和状态时间线 |
| `interrupt()` | 请求停止执行 | 正在停止/已停止/无法确认 |
| `resolveApproval()` | 将平台审批决策传递给 Runtime | 审批结果和执行继续 |
| `getExecutionStatus()` | 查询执行状态并对账 | 运行中、失败、未知或恢复中 |
| `closeSession()` / `closeRuntime()` | 关闭会话或 Runtime | 资源释放和会话归档 |
| Error Mapper | 归一化底层错误 | 可理解的错误提示和诊断详情 |

## 17.3 两份架构文档对 PRD 的核心约束

1. **统一契约，不统一 Runtime 内部实现。** 产品统一的是任务、会话、事件、审批和产物体验，不承诺 Codex 与 Pi 的每项能力完全相同。
2. **能力协商先于任务执行。** 用户选择 Agent 后，平台必须验证 Runtime 能力、环境能力和任务要求。
3. **Adapter 不负责业务编排。** Mission/Task DAG、Agent 路由、重试和交接由 Orchestrator 负责。
4. **Harness 不等于 Runtime。** Policy、Approval、Context、Recovery 和 Audit 属于平台控制面。
5. **Runtime 进程与 API 隔离。** 运行时进程由独立 Worker 管理，不能由前端或 API 直接控制。
6. **事件先持久化再推送。** UI 断线不能影响任务执行和事件记录。
7. **恢复必须先对账。** 未确认 Runtime 是否已接受命令或是否产生副作用时，禁止盲目重放。
8. **产物验收独立于 Runtime 完成。** Execution 完成不自动代表 Artifact 合格或 Mission 达成。

---

# 18. 最终产品建议与结论

## 18.1 产品建设主线

```text
统一 Agent 定义
      ↓
统一 Runtime 接入
      ↓
可靠单 Agent 执行
      ↓
统一事件与产物
      ↓
基础工具权限与运行隔离
      ↓
Mission / Task DAG
      ↓
多 Agent 路由、并行与交接
      ↓
审批、恢复和质量验收
      ↓
企业 Context / Policy / Evaluation / Cost / Audit
```

## 18.2 MVP 最重要的五个产品闭环

| 闭环 | 用户获得的价值 | 不可缺少的系统能力 |
|---|---|---|
| Agent 管理闭环 | 可以创建、配置、发布和复用 Agent | Definition、Version、Registry、Capability |
| Runtime 执行闭环 | 可以使用 Codex/Pi 完成真实任务 | Adapter、Worker、Session、Execution |
| 实时过程闭环 | 可以理解 Agent 正在做什么 | Canonical Event、Event Store、SSE |
| 安全控制闭环 | 可以限制工具、文件和外部操作 | Policy、Tool Gateway、Sandbox、基础 Approval |
| 产物交付闭环 | 可以获得可访问、可追溯、可验收的结果 | Workspace、Artifact Capture、Version、Validator |

## 18.3 首版成功标准

MVP 不以页面数量、Agent 数量或 Runtime 数量作为主要成功标准，而以以下结果衡量：

- 用户能否通过统一入口使用至少两种不同 Runtime。
- 用户能否在一次执行中看到可靠、连续的状态和事件。
- 用户能否在必要时停止执行，并得到真实停止确认。
- 平台能否阻止未授权的工具和文件操作。
- 任务结束后能否交付真实存在、可下载、来源可追踪的 Artifact。
- Runtime 或 Worker 故障时，平台能否准确表达未知状态并避免危险的重复执行。
- 新增 Runtime 时，是否可以只增加 Adapter，而不重写 Agent 管理、任务 API 和前端主流程。

**最终建议：** 先把 V1.0 做成一个可信赖的 Multi-Runtime Agent Execution Platform，而不是急于包装成完整的 Multi-Agent 自治组织系统。只有当 Agent 定义、Runtime Adapter、Execution 状态机、Event、Approval 和 Artifact 六个基础能力稳定后，再进入 V1.1 的 Mission DAG 和多 Agent 协作。企业级权限、评估、成本和上下文治理则应建立在可追溯的执行数据之上，在 V1.2 系统化交付。

---

## 附录 A：V1.0 MVP 需求检查清单

- [ ] Agent Registry 与 Agent Definition
- [ ] Agent Version 不可变发布
- [ ] Codex App Server Adapter
- [ ] Pi RPC Adapter
- [ ] Runtime Profile 与 Capability Probe
- [ ] Runtime Worker / Process Supervisor
- [ ] Platform Session 与 Native Session Binding
- [ ] Task / Execution 状态机
- [ ] Execution Spec Snapshot
- [ ] Workspace / Sandbox 基础隔离
- [ ] Tool Registry / Skill Registry
- [ ] 基础 Policy allow/deny/ask
- [ ] Codex Approval Bridge 基础接入
- [ ] Pi Tool Gateway 审批拦截
- [ ] Canonical Event / Event Store
- [ ] SSE / Last-Event-ID 断线续传
- [ ] Artifact Capture / Storage / Download
- [ ] Artifact 基础格式校验和来源链
- [ ] 中断、超时和 Runtime 错误映射
- [ ] 结构化日志、Correlation ID 和脱敏
- [ ] Adapter Contract / Integration / E2E / Security 测试

## 附录 B：V1.1 多 Agent 协作检查清单

- [ ] Mission Manager
- [ ] Task DAG Schema
- [ ] Planner 与计划校验
- [ ] 用户计划确认
- [ ] Agent Router / Capability Matching
- [ ] Dispatcher / Dependency Manager
- [ ] 并行执行和配额限制
- [ ] Supervisor / 有限重规划
- [ ] Approval Broker 持久化
- [ ] Retry / Backoff / Idempotency
- [ ] Checkpoint / Recovery Coordinator
- [ ] Handoff / Context Manifest
- [ ] Result Aggregator
- [ ] Mission Acceptance

## 附录 C：V1.2 企业治理检查清单

- [ ] Organization / Department / Team / Member
- [ ] Project Governance
- [ ] Context Governance
- [ ] RBAC / ABAC / Agent Identity / Delegation
- [ ] Policy Center
- [ ] Evaluation Dataset / Evaluator / Evaluation Run
- [ ] Cost Center / Budget / Quota
- [ ] Audit Center
- [ ] Agent / Skill 发布、灰度和回滚
- [ ] Knowledge Governance

## 附录 D：版本与范围变更原则

- 本文定义的是产品需求基线；技术接口的精确字段以对应架构文档和锁定版本 Schema 为准。
- 对 V1.0 P0 范围的变更必须说明对 MVP 闭环、安全性和验收标准的影响。
- 新增 Runtime 时必须先通过 Runtime Contract Test，不允许直接在业务模块中增加 Runtime 特判。
- V1.1/V1.2 能力可以提前预留领域接口和数据字段，但不应提前实现完整复杂度。
- 任何功能若无法明确用户、触发条件、状态、权限、异常行为和验收标准，不应直接进入开发。

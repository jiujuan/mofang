# ADR-0003 重新评估与改进建议

> 2026-12-22 · 评估稿 · ADR-0006 已发布并按 [05 号实施方案](./05-adr-0006-implementation-plan.md) §8 落地 · 评估对象：[ADR-0003 助手对话视图、文档面板与 Agent-UI 协议选型](../../ADR/ADR-0003-Assistant-Conversation-Panel-and-Agent-UI-Protocols.md)（2026-12-15 已采用）

## 1. 结论

**ADR-0003 的核心技术判断仍然成立，但两条前提表述已经过期，需要发修订；现在不该为回答界面的三个问题引入 AG-UI，也不该把桌面端提示从 IPC 改成 SSE 正文流。**

- **SSE 已经进了项目**：本地 Web 已回环监听并落地两条 SSE 提示路由，Web 客户端已用 `EventSource` 消费。它们推的是「内容无关的 `session_id` 提示」，与 ADR-0003 的 IPC 提示语义相同。
- **AG-UI 1.0 已稳定，但层级不匹配**：它规范「Agent ↔ 前端」的一次 run，而 mofang 的权威契约是「平台 ↔ 前端」的持久化、可回放、带代际校验的 `SessionEvent` 事实日志。AG-UI 不适合取代主契约。
- **该修的是事实陈述与该补的消息边界**：发 ADR-0006 修订过期前提，补 `assistant.*` 的 start/end 与 `message_id`，不动传输层。

## 2. ADR-0003 的前提与现状对照

| ADR-0003 当时（2026-12-15） | 现在的代码事实（2026-12-22） | 判断 |
|---|---|---|
| 「本项目没有公共 HTTP 监听，桌面端不引入 SSE」（§3.5、§4.2） | R2 决策与 [ADR-0005](../../ADR/ADR-0005-Landed-Design-Deviations.md) §2 已改变前提：本地 Web 在 `127.0.0.1` 监听（`apps/web/src/server/index.ts:200`），`listenLocal` 强制 loopback（`apps/platform-host/src/transports/http/index.ts:294-297`）；`createHttpApp` 注册 `/api/v1/events/stream` 与 `/api/v1/sessions/:session_id/events/stream`（同文件 `:242,264`）；`packages/client/src/http/client.ts:25` 用 `EventSource` 订阅提示 | **表述过期**。SSE 只承载内容无关提示，不推 `SessionFrame` 正文；鉴权、游标与回放仍集中在 `sessions.events` |
| 「只有单一 Pi 引擎、单一预置 Agent、单轮交付、默认无工具、无人工审批」（§4.2） | `packages/runtime/src/engines.generated.ts` 已有 `codex` 与 `pi`；多轮续聊、`tasks.retry`、目录绑定已落地；`packages/contracts/src/public/approvals.ts` 与 `tool.*` 事件契约已存在（引擎 capabilities 仍声明 `approval: 'unsupported'`、`tools: 'unsupported'`） | **表述部分过期**，重估触发条件 2 部分满足 |
| 「内容无关变更提示 + 立即读取 `sessions.events` + 慢速兜底轮询」（§3.5.2） | Desktop 走 `host.session_changed` → Main → Preload IPC；Web 走 SSE 提示；两条通道汇入同一个 `createSessionWatcher`（`packages/client/src/subscriptions/session-events.ts`） | **仍然成立**，且被双入口验证 |
| 「不引入 A2UI / OpenUI；`assistant.*` 语义与 AG-UI 对齐」（§4、§4.5） | 产品仍是固定三栏 + Markdown 文档卡片，无模型生成交互式界面需求 | **仍然成立** |
| §5.1 已知取舍：「120 ms 或 2 KB 聚合，观感是高频分段刷新而非逐 token 流；可在不改传输的前提下补齐事件分支」 | 正是 [01 · 回答界面三问题诊断与改进方案](./01-answer-streaming-diagnosis-and-plan.md) 中问题 2 的直接来源 | **预判准确，属于已知取舍，不是架构错误** |

## 3. ADR-0003 重估触发条件核对

ADR-0003 §4.5 列出 4 条重新评估条件：

| 条件 | 当前状态 | 触发结果 |
|---|---|---|
| 1. 提供 Web/远端前端，需要标准 HTTP/SSE 事件流与跨厂商互操作（优先 AG-UI） | **已满足 Web 与 HTTP/SSE 前提**（本地 Web 已落地回环 HTTP + SSE 提示） | 触发的是「SSE 落地」，且已经按内容无关提示的方式落地；不自动推出「引入 AG-UI」 |
| 2. 引入多引擎（Codex 等）、工具调用、审批或子 Agent，事件种类超出 `assistant.*` 与生命周期事件 | **部分满足**（Codex 适配器、工具/审批契约与骨架事件已存在，引擎能力尚标 unsupported） | 应补齐内部事件语义（消息边界、工具生命周期），尚不足以让 AG-UI 替代平台契约 |
| 3. 产品需要模型生成交互式卡片、表单或仪表盘 | 未满足 | 不评估 A2UI / OpenUI |
| 4. 需要复用 CopilotKit 等现成前端组件生态 | 未满足 | 无立项依据 |

## 4. SSE 评估：已经引入，不必为流式改传输

- **接入成本已付过**：回环监听、会话与 `Host`/浏览器来源校验、写请求 CSRF、`listenLocal` 地址白名单、15 秒心跳、断连退订均已在 `apps/platform-host/src/transports/http/index.ts` 实现。
- **桌面端保留 IPC**：Electron 的 `host.session_changed` → Main → Preload 白名单与现有操作通道同源，不增加本地 HTTP 鉴权面。改用 `EventSource` 只增加连接生命周期与授权维护成本，不改善流式观感。
- **流式慢的根因不是传输**：`progressFlushMs = 120` / `maxProgressDeltaBytes = 2048`、Host 侧 `progressWindowMs = 100` / `progressBufferLimit = 64`、提示丢失后 2000 ms 兜底轮询，才是导致「分段刷新、不像打印机」的参数。调细这些参数后，IPC 与 SSE 两条通道会同时改善。
- **长期分工**：沿用 ADR-0003 的「内容无关提示 + 立即读取 `sessions.events`」语义，不要在 SSE 里另起一套事件正文推送，否则会复制鉴权、去重、游标与缺口快照逻辑。

## 5. AG-UI 评估：1.0 已稳定，但定位不匹配

### 5.1 规范现状（2026-12-22 核对）

AG-UI 1.0 已发布且向后兼容：8 个事件族、31 种事件（运行与步骤、文本消息、工具调用、状态、推理、活动、子 Agent、透传），默认 HTTP + SSE，另有 HTTP + Protobuf 二进制绑定；1.0 新增 interrupts（人工介入暂停与恢复）、token usage、多模态工具结果、capabilities 声明与严格 JSON Schema（未知字段拒绝、未知事件跳过并告警）。ADR-0003 §4.2 对 1.0 规模与定位的描述今天仍准确。

### 5.2 为什么不作为主契约

1. **层级不同**。AG-UI 规范「Agent ↔ 前端」的一次 run：客户端发 `RunAgentInput`，Agent 回传 `RUN_STARTED` / `TEXT_MESSAGE_CONTENT` / `TOOL_CALL_*` 等事件。mofang 的权威边界是「平台 ↔ 前端」：任务、轮次、执行、尝试、交付、审计与授权构成状态机，`SessionEvent` 带 `sequence`、`task_revision`、`generation`、`attempt_no`、`source_key`、`diagnostic_id`，先落 SQLite 事务再推送，可回放、可去重、有缺口快照。Pi 与 Codex 只是执行层的一个进程，不是平台本身。
2. **语义覆盖不足**。代际校验、幂等键、事务提交后提示、交付核验、本地目录授权、角色与权限裁决，都不在 AG-UI 事件模型内；把它设为事实源等于把可审计事件日志降级成 UI 事件流。
3. **维护两套语义的成本仍在**。项目已有 61 项公共操作、Zod 严格契约、v1 样本与 OpenAPI 导出，桌面分发与 HTTP 路由同由处理器表生成。引入 AG-UI 需要新增 run 语义与事件映射层，收益与成本不成比例。
4. **A2UI / OpenUI 同理不引入**。产品要求稳定的三栏布局与可审计 Markdown 交付物，没有模型生成界面的需求。

### 5.3 真正值得借鉴的部分

- **消息生命周期边界**：当前 `assistant.thinking` / `assistant.answer` 只有 delta，没有 `start` / `end` 与 `message_id`。补 `assistant.*.start/end` + `message_id`（以及可选的 token usage）可对齐 AG-UI 的 `TEXT_MESSAGE_START` / `CONTENT` / `END`，解决未闭合 Markdown 渲染抖动，并为未来映射留出结构，且完全不动传输层。
- **前向兼容约定**：未知事件跳过并告警而不中断流，与现有 `mapStoredEvent` 对未知事件返回缺口快照的做法方向一致，可作为后续契约演进的参考。

## 6. 改进建议与动作

| 动作 | 内容 | 说明 |
|---|---|---|
| 发 ADR-0006 修订 ADR-0003 | 明确「SSE 已用于本地 Web 的内容无关提示，Desktop 保留 IPC；`SessionEvent` 仍是唯一权威事实源」；作废「无 HTTP 监听 / 不引入 SSE」的旧表述；记录多引擎现状 | 避免后续按过期 ADR 决策；保留 ADR-0003 的历史取证，不改写基线结论 |
| 补齐 `assistant.*` 消息边界 | 在 `packages/contracts/src/public/events.ts` 增加 start/end 事件与 `message_id`，更新 v1 样本与正反例，适配器与 `assistantContent` 同步消费 | 属于既有事件契约演进，不新增传输、不改 `task_revision` 语义 |
| 按 [01 号方案](./01-answer-streaming-diagnosis-and-plan.md) 修复三项体验问题 | 输出预算、自动续写、兜底不误报、回填优先级、流式粒度、贴底跟随 | 全部在现有事件与订阅边界内完成 |
| 收紧 AG-UI 立项条件 | 仅在确定要接第三方 Agent、对外暴露标准 Agent 事件流，或复用 CopilotKit 前端组件时立项 | 立项时只在 Host 出口做 `SessionEvent → AG-UI` 映射层，不改 `platform-core`、SQLite 事件模型与现有公共操作 |

## 7. 参考来源

- 项目内：[ADR-0003](../../ADR/ADR-0003-Assistant-Conversation-Panel-and-Agent-UI-Protocols.md)、[ADR-0005](../../ADR/ADR-0005-Landed-Design-Deviations.md)、[ADR-0001](../../ADR/ADR-0001-Public-API-Contracts-and-Multi-Transport.md)、[架构文档 07 技术栈](../../architecture/07-Technology-Stack.md)。
- 外部（2026-12-22 核对）：[AG-UI 1.0 发布说明](https://www.copilotkit.ai/blog/ag-ui-1.0)、[AG-UI 开发者指南](https://www.copilotkit.ai/blog/developers-guide-to-the-ag-ui-protocol)、[AG-UI 概览与事件参考](https://docs.ag-ui.com/)、[A2UI 规范版本](https://a2ui.org/)。

# ADR-0006 助手事件边界与传输口径澄清（修订 ADR-0003）

- 状态　已采用（修订 [ADR-0003](./ADR-0003-Assistant-Conversation-Panel-and-Agent-UI-Protocols.md) 的过期前提，不改写其历史结论）
- 日期　2026-12-22

## 背景

[ADR-0003](./ADR-0003-Assistant-Conversation-Panel-and-Agent-UI-Protocols.md)（2026-12-15）记录了中栏助手对话视图的选型，其中两条前提在 2026-12-22 已与代码事实不符：

1. 「本项目没有公共 HTTP 监听，不引入 SSE」——本地 Web 入口已在 `127.0.0.1` 回环监听（`apps/web/src/server/index.ts:200` 调用 `listenLocal`），`apps/platform-host/src/transports/http/index.ts:242,264` 注册 `/api/v1/events/stream` 与 `/api/v1/sessions/:session_id/events/stream`，`packages/client/src/http/client.ts:24` 以 `EventSource` 消费。但这两条 SSE 推的仍是**内容无关的 `session_id` 提示**，与 ADR-0003 §3.5 的 IPC 提示语义一致，不推事件正文。
2. 「只有单一 Pi 引擎、单轮交付、默认无工具」——`packages/runtime/src/engines.generated.ts` 已有 `codex` 与 `pi` 双引擎；多轮续聊、`tasks.retry`、目录绑定已落地；`approvals.ts` 与 `tool.*` 事件契约已存在，Pi 已按受控原生工具运行（`capabilities.tools = 'native'`），双方引擎的 `approval` 仍标 `unsupported`。

[02 号重新评估](../features/llm-answer-ui/02-adr-0003-reassessment.md) 与 [05 号实施方案](../features/llm-answer-ui/05-adr-0006-implementation-plan.md) 给出了逐条对照与任务拆分。本 ADR 只修订过期陈述与治理边界，不否定 ADR-0003 已采用的核心判断。

## 决策

### 1. 传输口径：SSE 已落地，Desktop 保留 IPC，`SessionEvent` 仍是唯一权威事实源

- **本地 Web 用 SSE 推提示**：`127.0.0.1` 回环监听，强制 `listenLocal`，校验会话、`Host` 与浏览器来源，写请求实施 CSRF 防护，15 秒心跳与断连退订沿用现有实现。SSE 只承载内容无关的 `session_id` 提示，正文仍经授权的 `sessions.events` 读取。
- **Desktop 保留 IPC**：`host.session_changed` → Main → Preload 白名单 → `webContents.send`，与 ADR-0003 §3.5 一致。为了流式观感把桌面端改成 `EventSource` 只会多一层本地鉴权与连接生命周期，不改善任何渲染表现。
- **事实源唯一**：`SessionEvent` 带 `sequence`、`task_revision`、`generation`、`attempt_no`、`source_key`、`diagnostic_id`，先落 SQLite 事务再推送，可回放、可去重、有缺口快照，并与任务/执行/交付/审计状态机绑定。两类提示通道都只是「可能已变化」的唤醒信号，不拥有事件语义。
- **作废条款**：ADR-0003 §1、§3.5.1、§4.2 中「无 HTTP 监听」「不引入 SSE」的事实陈述作废；其「内容无关提示 + 立即读取 + 兜底轮询」和「不引入 A2UI / OpenUI」的结论保留。

### 2. 事件语义：补齐消息边界，不扩大传输面

- 在既有 `event_version: 1` 内新增 `assistant.message.start` / `assistant.message.end` 两个事件类型，payload 为 `{ message_id, channel }`；`assistant.thinking` / `assistant.answer` 的 delta 增加**可选** `message_id`。
- 顺序为 `start` → N × delta（同一 `message_id`）→ `end`。边界事件与 delta 一样推进 `session.sequence`、不改 `task_revision`，未知事件仍按现有 `mapStoredEvent` 返回缺口快照。
- `message_id` 可选保证旧样本、旧客户端与历史 SQLite 数据无 start/end 时保持原拼接与渲染行为。
- 不新增 SSE 正文流、不改 Desktop IPC 白名单、不引入 token usage 与 AG-UI 事件类型。

### 3. AG-UI / A2UI / OpenUI：收紧立项条件

AG-UI 1.0 已稳定，但规范的是「Agent ↔ 前端」的一次 run，与 mofang「平台 ↔ 前端」的可审计事实日志不在同一层。不引入为当前主契约；只有以下任一条件成立时才立项评估：

1. 确定要接入第三方 Agent，需要跨厂商标准事件流；
2. 确定要对外暴露标准 Agent 事件流；
3. 确定要复用 CopilotKit 等现成前端组件生态。

立项时只在 Host 出口做 `SessionEvent → AG-UI` 映射层，`platform-core`、SQLite 事件模型与现有 61 项公共操作保持不变，并另立 ADR 与任务。A2UI / OpenUI 的立项条件仍是「产品需要模型生成交互式卡片、表单或仪表盘」，当前固定三栏 + Markdown 文档卡片不满足该条件。

## 相对 ADR-0003 的变化

| 主题 | ADR-0003（2026-12-15） | ADR-0006（2026-12-22） |
|---|---|---|
| HTTP 监听 | 无公共 HTTP 监听，不引入 SSE | 本地 Web 回环监听 + SSE 内容无关提示；Desktop 保留 IPC |
| 引擎规模 | 单一 Pi、单轮、默认无工具 | Pi + Codex 双引擎、多轮续聊、`tasks.retry`、目录绑定、Pi 受控原生工具 |
| 助手事件 | 仅 `assistant.thinking` / `assistant.answer` delta | 增加 `assistant.message.start` / `assistant.message.end` 与 delta 可选 `message_id` |
| AG-UI 立项 | 多前端、多引擎、第三方 Agent 任一即可 | 收紧为上述三条，且只在 Host 出口做映射 |

## 重估触发条件

出现以下任一情况时，须重新评估本 ADR 的传输与事件选型：

1. 桌面端之外需要跨机器访问，回环监听不再满足部署形态；
2. 出现同一会话多前端并发订阅，内容无关提示不足以对账；
3. 获取 AG-UI 立项条件中的任一项能力需求；
4. 产品形态从固定三栏转向模型生成界面。

## 关联

- [ADR-0003 助手对话视图、文档面板与 Agent-UI 协议选型](./ADR-0003-Assistant-Conversation-Panel-and-Agent-UI-Protocols.md) · [ADR-0005 已落地的设计偏离](./ADR-0005-Landed-Design-Deviations.md)
- [02 · ADR-0003 重新评估与改进建议](../features/llm-answer-ui/02-adr-0003-reassessment.md) · [05 · ADR-0006 实施方案计划](../features/llm-answer-ui/05-adr-0006-implementation-plan.md)
- [架构文档 09 工作空间目录与执行隔离](../architecture/09-Workspace-Directory-and-Execution-Isolation.md)

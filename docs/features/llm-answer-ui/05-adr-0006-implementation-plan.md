# ADR-0006 实施方案计划：ADR-0003 修订、消息边界事件与执行任务规划

> 2026-12-22 · 实施计划 · 已按 ADR6-T1..T5 落地（验收见 §8）。上游依据：[02 · ADR-0003 重新评估与改进建议](./02-adr-0003-reassessment.md)。
> 体验修复的代码计划见 [03 · P0](./03-p0-implementation-plan.md) 与 [04 · P1](./04-p1-implementation-plan.md)，本文引用而不重复。
> 行号对应分析时的工作区，定位以符号名为准。

## 1. 范围与结论

02 号文档给出四条动作：发 ADR-0006 修订 ADR-0003、补齐 `assistant.*` 消息边界、按 01 号方案修三项体验问题、收紧 AG-UI 立项条件。

**结论：ADR-0006 可以先发，不必等代码；`assistant.*` 消息边界是一次独立的跨包契约演进，须拆成内部协议、公共契约、前端消费三个任务；AG-UI 只写治理条款，不落代码。**

相对 02 号文档的三处补充与收紧：

| # | 02 号文档表述 | 本计划判断 | 理由 |
|---|---|---|---|
| 1 | 发 ADR-0006 修订 ADR-0003 的过期前提 | 补充同步 [ADR-0005 §2](../../ADR/ADR-0005-Landed-Design-Deviations.md) 与[架构文档 09 §303](../../architecture/09-Workspace-Directory-and-Execution-Isolation.md) | ADR-0005 写于 12-20，记「V211-T08 待实施、HTTP 工厂无 listen」；12-22 本地 Web 已回环监听并落地 SSE 提示。不同步会留下互相矛盾的文档 |
| 2 | 补 `assistant.*.start/end` + `message_id`，适配器与 `assistantContent` 同步消费 | 内部 `workerProgressSchema` 扩展 → 公共事件演进 → 前端消费，三段独立；delta 加**可选** `message_id`，只引入 2 个新事件类型 | 消息边界由适配器从原生 `message_start`/`message_end` 发出才可靠；Host 侧从 delta 推断无法区分 thinking/answer 与多段消息。可选字段保证旧样本与历史事件回放不破 |
| 3 | 可选 token usage | 不纳入本轮 | 02 号文档已标「可选」，当前无消费方；等有真实需求再随事件版本演进（YAGNI） |

## 2. 模块边界（单一职责划分）

| 关注点 | 归属模块 | 唯一变化原因 | 明确不改 |
|---|---|---|---|
| 架构事实与决策修订 | `docs/ADR/ADR-0006-*.md` + 两份过期文档回写 | 文档与代码事实对齐 | 不改写 ADR-0003 的已采用历史结论 |
| 内部进度消息边界 | `contracts/internal/worker.ts` + `runtime/adapters/contract.ts` + 两个适配器 | 适配器如何把消息边界送过 Worker→Host | 不改 `worker.report` / `worker.tool_*` / 进程协议 |
| 公共事件契约 | `contracts/public/events.ts` + `platform-core/events/event-repo.ts` | 消息边界事件的结构与兼容范围 | 不改 `SessionEvent` 的 `sequence` / `task_revision` / 缺口快照语义 |
| 前端消息边界消费 | `task-detail/task-progress.ts` + `task-conversation.tsx` + `ui/streaming-answer.tsx` | 流式渲染如何按消息边界切换 | 不改 `MarkdownContent`；兼容无边界的旧事件 |
| 治理条款 | ADR-0006「重估触发条件」与「不立项理由」 | 何时才评估 AG-UI / A2UI / OpenUI | 不新增映射层、不动 61 项公共操作 |

设计原则对照：

- **单一职责**：文档修订与契约演进分开；内部协议与公共事件各自独立演进，不把适配器的消息边界逻辑塞进 `evidence-ingestion.ts`。
- **开闭**：公共事件用新增 `assistant.message.start` / `assistant.message.end` 扩展，现有 `assistant.thinking` / `assistant.answer` 仅增加可选字段，不改既有分支语义。
- **KISS / YAGNI**：只加 2 个事件类型与 1 个可选字段，不引入 token usage、不建 AG-UI 映射层、不抽通用事件翻译框架。
- **传输面不变**：沿用 ADR-0003 的「内容无关提示 + `sessions.events` 读取」与 `createSessionWatcher`，Desktop 保持 IPC、Web 保持 SSE 提示，不推事件正文。

## 3. 执行任务 Task 规划

| Task | 内容 | 依赖 | 产物 | 验收门禁 |
|---|---|---|---|---|
| **ADR6-T1** | 发 ADR-0006 修订 ADR-0003；同步 ADR-0005 §2、架构文档 09 §303 的「待实施」口径；写入 AG-UI 收紧后的立项条件 | 无（可立即执行） | `docs/ADR/ADR-0006-*.md` 及 2 处文档回写 | 相对链接有效；每条现状断言能在代码中定位；ADR-0003 原文保留不改写 |
| **ADR6-T2** | 内部进度协议扩展：`workerProgressSchema` 增 `phase: 'start' \| 'delta' \| 'end'` 与 `message_id`；`createProgressBuffer` 与 Pi/Codex 适配器发边界 | P0 已完成 | 内部契约 + 运行时适配器代码 | `tests/contracts/worker.test.mjs` 正反例；`tests/integration/pi-worker.test.mjs` 边界顺序断言 |
| **ADR6-T3** | 公共事件契约演进：新增 `assistant.message.start` / `assistant.message.end`，delta 可选 `message_id`，更新 v1 样本与正反例 | ADR6-T2 + P1 B | `contracts/public/events.ts`、`event-repo.ts`、`v1.json` | `pnpm test:contracts` 通过；`pnpm api:export` 核对已启用路径无意外变化 |
| **ADR6-T4** | 前端消费消息边界：`assistantContent` 按 `message_id` 分组、以 `end` 界定消息完成；`TaskConversation` / `StreamingAnswer` 按边界切换渲染态 | ADR6-T3 | React 视图与 `task-progress.ts` | 老事件（无 start/end）回放保持原行为；桌面冒烟断言完成态切换 |
| **ADR6-T5** | 全量验证与文档回写：`pnpm check`、`pnpm test:e2e:desktop`；更新 [02 号文档](./02-adr-0003-reassessment.md) 状态与关联文档引用 | ADR6-T1..T4 | 验收记录与文档状态更新 | 两套门禁退出码 0；无未同步的「待实施」过期表述 |

依赖关系：

```text
ADR6-T1（文档修订，独立可并行）
P0 计划 ──> ADR6-T2 ──> ADR6-T3 ──> ADR6-T4 ──> ADR6-T5
P1 B ────────────────────────────> ADR6-T4
```

ADR6-T1 与 P0/P1 无强依赖，建议先做，尽快消除「照过期 ADR 决策」的风险；T2–T4 在 P0 与 P1 B 之后按序推进。

## 4. 文件清单

### ADR6-T1 · 文档修订

| 文件 | 动作 | 改动要点 |
|---|---|---|
| `docs/ADR/ADR-0006-Assistant-Event-Boundaries-and-Transport-Clarification.md` | 新增 | 状态「已采用」；明确「SSE 已用于本地 Web 的内容无关提示，Desktop 保留 IPC；`SessionEvent`（先落 SQLite 事务再推送）仍是唯一权威事实源」；记录 `pi` + `codex` 双引擎、多轮续聊、`tasks.retry`、目录绑定与工具/审批契约现状；收紧 AG-UI / A2UI / OpenUI 立项条件；列出重估触发条件 |
| `docs/ADR/ADR-0005-Landed-Design-Deviations.md` | 修改 | §2 的「V211-T08 待实施、HTTP 工厂无 listen」与 12-22 代码事实冲突，改为已落地并指向 ADR-0006 |
| `docs/architecture/09-Workspace-Directory-and-Execution-Isolation.md` | 修改 | §303「P5 实测后启用」改为已启用口径，与 `pnpm api:export` 已导出路径一致 |
| `docs/features/llm-answer-ui/README.md` | 修改 | 索引增加 ADR-0006 与本文 |

### ADR6-T2 · 内部进度协议扩展

| 文件 | 动作 | 改动要点 |
|---|---|---|
| `packages/contracts/src/internal/worker.ts` | 修改 | `workerProgressSchema` 增 `phase: z.enum(['start', 'delta', 'end'])` 与 `message_id: stableIdSchema`；`delta` 在 `start`/`end` 时允许为空 |
| `packages/runtime/src/adapters/contract.ts` | 修改 | `createProgressBuffer` 支持 `begin(channel, messageId)` / `end(channel, messageId)`，与既有 `push` / `flush` / `close` 共存 |
| `packages/runtime/src/adapters/pi-rpc/pi-execution.ts` | 修改 | `message_start` / `message_end` 发边界，`message_update` delta 带 `message_id`；不往 `observe` 加业务分支，仅映射协议字段 |
| `packages/runtime/src/adapters/codex/codex-execution.ts` | 修改 | 对应 `item/agentMessage/start` 与 `delta` 完成边界映射 |

### ADR6-T3 · 公共事件契约演进

| 文件 | 动作 | 改动要点 |
|---|---|---|
| `packages/contracts/src/public/events.ts` | 修改 | 新增 `assistant.message.start` / `assistant.message.end` 到 `sessionEventSchema` 联合，payload 为 `{ message_id, channel }`；`assistant.thinking` / `assistant.answer` payload 增 `message_id: idSchema.optional()`；注释明确「推进 session cursor，不改 task_revision」 |
| `packages/platform-core/src/events/event-repo.ts` | 修改 | `ContentEventType` 联合纳入两个新事件类型（用于内容过滤与回放投影） |
| `packages/platform-core/src/execution/evidence-ingestion.ts` | 修改 | `enqueueProgress` 将 `start` / `delta` / `end` 一一映射为公共事件，仍复用 30 ms / 16 条合批窗口；终态前保证 flush |
| `tests/fixtures/contracts/v1.json` | 修改 | 增加 start/end 正反例与带 `message_id` 的 delta 样本，保留旧样本兼容用例 |

### ADR6-T4 · 前端消费消息边界

| 文件 | 动作 | 改动要点 |
|---|---|---|
| `packages/react-app/src/features/task-detail/task-progress.ts` | 修改 | `assistantContent` 按 `message_id` 归组 delta，记录完成边界；`progressTitle` 增加两个新事件名称；无 `message_id` 的老事件走原有拼接路径 |
| `packages/react-app/src/features/task-detail/task-conversation.tsx` | 修改 | 以消息边界替代 P1 的 `running` 判定来切换 `StreamingAnswer` / `MarkdownContent`；老任务保持原判定 |
| `apps/desktop/smoke/task-smoke.ts` | 修改 | 断言 start → delta → end 顺序与完成态渲染切换 |

## 5. 关键实现约束

### 5.1 事件顺序与兼容

- 顺序：`assistant.message.start(channel, message_id)` → N × `assistant.thinking` / `assistant.answer`（携带同一 `message_id`）→ `assistant.message.end(channel, message_id)`。
- `start` / `end` 与 delta 一样推进 `session.sequence`、不改 `task_revision`；未知事件仍按现有 `mapStoredEvent` 返回缺口快照，不中断订阅。
- 兼容策略：`message_id` 对 delta 为可选；旧事件、旧样本与历史 SQLite 数据无 start/end 时，`assistantContent` 保持现有累加行为，前端不退化。

### 5.2 不扩大传输面

- 不新增 SSE 正文流、不改 Desktop IPC 白名单、不引入 AG-UI 事件类型或 `RunAgentInput`。
- 如未来确需 AG-UI（见 ADR6-T1 立项条件），只在 Host 出口做 `SessionEvent → AG-UI` 映射，`platform-core`、SQLite 事件模型与 61 项公共操作不变。

## 6. 测试计划

| 层 | 文件 | 断言重点 |
|---|---|---|
| 契约 | `tests/contracts/worker.test.mjs`、`tests/contracts/public.test.mjs` | `start`/`delta`/`end` 正反例；`message_id` 可选与非法值拒绝；旧 delta 样本仍合法；未知事件不中断 |
| 单元 | `tests/unit/task-status.test.mjs`、`tests/unit/workbench-multiturn.test.mjs` | 按 `message_id` 归组；含边界与无边界两条路径结果一致；`progressTitle` 新事件文案 |
| 集成 | `tests/integration/pi-worker.test.mjs`、`tests/integration/execution-recovery.test.mjs` | 适配器发边界顺序；Host 写入与回放顺序一致；缺口快照语义不变 |
| 桌面冒烟 | `apps/desktop/smoke/task-smoke.ts`、`smoke.mjs` | 完成态切换与无边界回退；同步 `smoke.mjs:161-163` 的任务数与结果分布断言 |
| 文档 | 相对链接与命令核对 | ADR-0006、ADR-0005、架构文档 09、本目录 README 之间的链接与「已启用/待实施」口径一致 |

验证命令：`pnpm test:contracts`（T3）、`pnpm check`（T5）、`pnpm test:e2e:desktop`（T5）、`pnpm api:export`（T3 核对）。

## 7. 风险与顺序建议

1. **先发文档再改契约**：ADR-0006（T1）把「SSE 已落地、`SessionEvent` 唯一权威」写清，可避免后续按 ADR-0003 过期表述设计第二套推流。
2. **内部协议与公共契约分两步**：`workerProgressSchema` 与 `sessionEventSchema` 分属可信内部通道和公共契约，分开提交便于独立回滚；T2 上线后即使 T3 延后，适配器也不会破坏现有公共事件。
3. **Codex 适配器边界映射需实测**：P1 的续写实测门禁之外，需确认 Codex `item/agentMessage` 的 start/delta/done 时序，无法确认时先只覆盖 Pi，Codex 保持 delta-only 兼容路径。
4. **AG-UI 仅在触发条件下立项**：接第三方 Agent、对外暴露标准 Agent 事件流或复用 CopilotKit 组件三选一成立时才启动映射层，届时另立 ADR 与任务，不在本计划内扩展。

## 8. 实施记录与验收读数

### 任务落地

| Task | 结果 |
|---|---|
| ADR6-T1 | 新增 [ADR-0006](../../ADR/ADR-0006-Assistant-Event-Boundaries-and-Transport-Clarification.md)：明确本地 Web 回环 SSE 提示与 Desktop IPC 并存、`SessionEvent` 唯一权威事实源、AG-UI 收紧后的三条立项条件；回写 [ADR-0005 §2](../../ADR/ADR-0005-Landed-Design-Deviations.md) 与[架构文档 09 §65、§303](../../architecture/09-Workspace-Directory-and-Execution-Isolation.md) 的已启用口径；ADR-0003 原文未改写，目录 README 增加 ADR-0006 链接 |
| ADR6-T2 | `workerProgressSchema` 增可选 `phase` / `message_id`（边界必带 `message_id` 且 `delta` 为空，`delta` 阶段要求非空），`ProgressBuffer` 增 `begin` / `end` 并在 flush 前排空旧 delta 保证顺序；Pi 按原生 `message_start` / `message_update` / `message_end` 发边界，Codex 按 `agentMessage` 的 `item/started` / `delta` / `item/completed` 发 answer 边界 |
| ADR6-T3 | `sessionEventSchema` 增 `assistant.message.start` / `assistant.message.end`，delta 增可选 `message_id`；`ContentEventType` 与 `enqueueProgress` 同步映射，仍复用 30 ms / 16 条合批窗口；`v1.json` 增 4 个样本并保留旧 delta 兼容用例 |
| ADR6-T4 | `assistantContent` 按 `channel + message_id` 归组 delta 并记录 `started` / `ended`，`progressTitle` 增两个新事件文案；`TaskConversation` 以 `end` 边界判定完成态（老事件仍按 `running` 判定），助手回复区加 `data-answer-state` 供完成态切换验证 |
| ADR6-T5 | 全量门禁与文档链接核对；桌面冒烟因环境凭据限制未能完成（见下） |

### 相对 §4 的实现说明

1. **内部协议的 `phase` / `message_id` 取可选**：旧 Worker 与 8 处既有测试夹具不携带这两个字段，仍按 `delta` 解析，避免滚动升级破坏可信内部通道；边界事件由 schema 的 `.refine()` 强制要求 `message_id` 且空 `delta`。
2. **Codex 只覆盖 answer 通道**：`item/agentMessage` 的 start/delta/completed 时序在夹具中明确；reasoning 通道保持 delta-only 兼容路径，避免依赖未确认的原生时序。
3. **桌面冒烟分层验证事件顺序**：在 `length` 长回答用例中经 `tasks.get` → `sessions.events` 读取真实公共事件，断言每个 `message_id` 的 `start → assistant.answer* → end` 顺序，并断言 `data-answer-state` 从 `streaming` 切到 `settled`。

### 验证读数

- `pnpm check`：退出码 0，单元 185 / 契约 73 / 集成 324，全部通过。新增契约正反例、Unit 归组与文案、Pi/Codex 适配器边界顺序、Host 写入与回放顺序（含结束后进度丢弃、task_revision 不变）用例。
- `pnpm api:export`：退出码 0，`apps/platform-host/openapi.v1.json` 无变化，公共 HTTP 路径未受事件演进影响。
- `pnpm test:e2e:desktop`：**未能跑通**。沙箱拦截桌面端本地凭据文件 `workbuddy-desktop-ai.info` 读取并禁用 `wsl.exe`，任务冒烟启动报 `LocalCredentialError: Local credential is missing`，导致前序任务超时。已在 `apps/desktop/smoke/task-smoke.ts` 补齐边界事件顺序与完成态切换断言，需在有凭据权限的环境复跑确认。
- 相对链接核对：ADR-0006、ADR-0005、架构文档 09 与本目录全部文档的链接均有效；ADR-0003 原文与其他历史任务卡按决策保留。

# 回答界面三问题诊断与改进方案

> 2026-12-22 · 分析稿 · 行号对应分析时的工作区，定位以符号名为准。

## 1. 范围与结论

针对中栏回答界面的三个现象取证：

| 编号 | 现象 | 结论 |
|---|---|---|
| 问题 1 | 大模型回答太长时，中栏出现「执行失败」 | Pi 适配器把单次输出硬顶在 16,384 tokens，返回 `stopReason: 'length'` 即判失败。需要「输出预算由 plan 下发 + 长度触发自动续写 + 兜底不误报失败」三层解决 |
| 问题 2 | 回答不是打印机式流式，而像一下全部显示 | 后端流式通路已贯通；被「视图不跟随」「运行中整篇文档回填」「120 ms / 2 KB 合并窗口」三处抵消 |
| 问题 3 | 回答界面不随内容自动向下滚动 | `.workbench-history` 是全仓唯一的中栏滚动容器，没有任何跟随逻辑 |

**这三个问题属于同一条链路上的不同断点，不是三套独立机制。** 传输层不改动，理由见 [02 · ADR-0003 重新评估](./02-adr-0003-reassessment.md)。

## 2. 现有流式链路

```text
Pi RPC message_update (thinking_delta / text_delta)  或 Codex item/agentMessage/delta
  → 适配器 createProgressBuffer：按通道缓冲，120 ms 或 2 KB 刷新，UTF-8 安全切片
  → worker.progress（内部契约，独立于 worker.report）
  → Host execution-control.receive / evidence-ingestion：100 ms / 64 条窗口合批
  → SQLite events 表 assistant.thinking / assistant.answer（推进 session.sequence，不改 task_revision）
  → sessions.events / watchSession（IPC 提示或 SSE 提示 + 立即读取 + 2000 ms 兜底）
  → useTaskDetail.events → assistantContent(events) 重组 thinking / answer
  → TaskConversation 渲染 MarkdownContent；交付后用已核验 result.md 回填
```

该链路由 [ADR-0003](../../ADR/ADR-0003-Assistant-Conversation-Panel-and-Agent-UI-Protocols.md) §3.1 定义，已有集成测试覆盖（`tests/integration/pi-worker.test.mjs` 的 `stream` 场景、`tests/fixtures/runtime/pi/worker-peer.mjs`）。因此问题 2 不是「流式没实现」，而是「实现了但用户看不到」。

## 3. 问题 1：长回答报「执行失败」

### 3.1 现象与直接原因

中栏显示「本轮执行失败 · 回答达到长度上限被截断（stream_incomplete · 执行）」，`failureHint('stream_incomplete')` 定义在 `packages/react-app/src/features/task-detail/task-progress.ts:219`。

直接触发链：

1. `packages/runtime/src/adapters/pi-rpc/pi-execution.ts:222` 启动 Pi 时写死 `maxTokens: 16_384`。
2. `packages/runtime/src/adapters/pi-rpc/pi-probe-rpc.ts:158` 把 `maxTokens` 写入 `$agentDir/models.json` 的模型条目（默认 128 仅用于 probe，执行时由适配器传入 16,384）。Pi 据此限制单次响应输出 token 数。
3. 回答超过该预算时，Pi 在 `message_end.message.stopReason` 返回 `'length'`。
4. `pi-execution.ts:269` 执行 `if (assistant?.reason === 'length') return settledFailure('stream_incomplete')`。
5. Host 的 `applyRun`（`packages/platform-core/src/execution/evidence-ingestion.ts:270-275`）把 `Failed` + `stream_incomplete` 写入执行状态；中栏 `task-conversation.tsx:331-339` 渲染红色错误行。

### 3.2 后续几道硬上限

即便绕过 16K tokens，还有多层有界限制会中断长回答：

| 位置 | 上限 | 越界后果 |
|---|---|---|
| `packages/runtime/src/adapters/contract.ts:19` | `maxAnswerBytes = 1024 * 1024` | Pi `pi-execution.ts:270`、Codex `codex-execution.ts:385` 判 `invalid_answer` |
| `packages/runtime/src/adapters/contract.ts:22` | `maxStreamedAnswerBytes = 512 * 1024` | 流式预览静默停止接收后续 delta，中栏内容不完整 |
| `packages/runtime/src/adapters/contract.ts:20-21` | `maxProgressDeltaBytes = 2048`、`maxThinkingBytes = 64 * 1024` | 单次块上限与思考预览上限，属预期保护 |
| `packages/contracts/src/internal/worker.ts:157`、`packages/contracts/src/public/events.ts:66` | `delta` 上限 4096 字符 | 超长单条增量被 Zod 拒绝（`worker.progress` 被吞掉，不影响执行） |
| `packages/runtime/src/adapters/engine-process.ts:63-64` | `defaultMaxLineBytes = 2 MB`、`defaultMaxOutputBytes = 64 MB` | JSONL 解码累计超限时抛 `rpc_output_limit` |

### 3.3 改进方案：三层处理

只把 `16_384` 调大只是把天花板往上挪，模型或网关总有上限，长回答仍会撞墙。建议三层一起做：

**第一层 · 输出预算从 start plan 下发，移除适配器硬编码**

- `packages/contracts/src/internal/worker.ts` 的 `startPlanSchema` 新增 `max_output_tokens`（正整数，有上界），由已发布 profile 下发。该 schema 现有注释已写明「Authoritative execution budget from the released profile; adapters must not clamp it locally」，本次将该原则覆盖到输出 token 预算。
- `pi-execution.ts` 用 `plan.max_output_tokens` 替代 `16_384`，传给 `launchPi`；`launchPi` 写入 `models.json` 的 `maxTokens`。
- 同步校准 `maxStreamedAnswerBytes` / `maxAnswerBytes`（建议 2 MB / 4 MB），复核 `defaultMaxOutputBytes` 64 MB 对「长回答 + 工具输出 + 思考」的余量。
- 契约变更须更新 `tests/fixtures/contracts/v1.json` 及正反例，HTTP 路由变更加跑 `pnpm api:export`。

**第二层 · `stopReason === 'length'` 触发同会话自动续写**

在 `pi-execution.ts` 新增独立续写模块（遵守 [AGENTS.md](../../../AGENTS.md) 的单一职责与开闭原则，不往 `observe` 的 switch 里堆分支）：

- `message_end` 收到 `stopReason === 'length'` 且执行未被中断时，不立即结案，而是把已生成文本作为累积前缀。
- 向同一 Pi 会话再发一次 `prompt`，明确要求「从中断处继续、不重复已输出内容、不重新调用工具」；续写产生的 `text_delta` 继续走 `progress.push('answer', ...)`，前端自然增长。
- 终止条件：`stopReason === 'stop'`、达到最大续写次数（建议 2 次）、或达到 `execution_timeout_ms` 预算。
- 每次续写会向原生会话追加一条提示消息，需记录并控制提示词开销，避免污染后续续聊上下文。
- **前置实测**：确认网关（magpie）是否按每次请求重置输出配额；若网关本身限死 16K，则第一层单独无效，必须依赖本层。

**第三层 · 兜底不再误报「执行失败」**

续写次数耗尽仍为 `length` 时，不再返回 `settledFailure('stream_incomplete')`，而是把已累积文本作为 `candidate_text` 正常交付，并附「已达单次输出上限，可继续追问补充」提示。`stream_incomplete` 仅保留给真正不可恢复的截断（如协议中断、无法续写）。这样中栏不会因为「太长」而显示「执行失败」。

## 4. 问题 2：不是打印机式流式

### 4.1 三处抵消流式观感的原因

**原因 A · 视图不跟随（与主诉最强相关）**
长回答生成时滚动位置停在原处，新内容落在视口外，用户看到的是「等待很久 → 交付/手动滚动后一下看到整篇」。详见问题 3。

**原因 B · 运行中整篇文档回填覆盖**
`packages/react-app/src/features/task-detail/task-conversation.tsx:251-254`：

```ts
const latestDocumentText = isLatest && document.markdown ? document.preview.data?.text : undefined
const answer = clarification
  ? (assistantMessage && assistantMessage !== clarification.text ? assistantMessage : stream.answer)
  : (assistantMessage ?? (isLatest ? (latestDocumentText ?? stream.answer) : stream.answer))
```

运行中只要 `document.markdown` 已存在（重试、续聊、或上一轮交付残留），`latestDocumentText` 会直接替换 `stream.answer`，流式预览被瞬间覆盖为整篇 `result.md` 全文。交付后 `assistantMessage` 同样会整篇替换。

**改法**：运行中一律优先 `stream.answer`；仅当 `!running && !stream.answer.trim()` 时才回退 `document.preview.data?.text` 或 `assistantMessage`。若流式内容与核验文档存在差异，只在非运行态切换并给出明确提示，避免中途跳变。

**原因 C · 合并窗口与轮询兜底偏粗**

| 参数 | 当前值 | 位置 | 建议值 |
|---|---|---|---|
| `progressFlushMs` | 120 ms | `adapters/contract.ts:23` | 40 ms |
| `maxProgressDeltaBytes` | 2048 字节 | `adapters/contract.ts:20` | 512 字节 |
| `progressWindowMs` | 100 ms | `platform-core/src/execution/evidence-ingestion.ts:19` | 30 ms |
| `progressBufferLimit` | 64 条 | `platform-core/src/execution/evidence-ingestion.ts:20` | 16 条 |
| `fallbackMs` | 2000 ms（有提示）/ 450 ms（无提示） | `client/src/subscriptions/session-events.ts:13` | 600 ms（有提示时） |

`createSessionWatcher` 在 `data.next_cursor` 非空时已以 0 ms 连续续读（`session-events.ts:73`），因此调细粒度不会因分页积压。按 40 ms / 512 字节估算，中文约每 40~80 ms 出现 5~15 字，接近打印机节奏；16K tokens 约产生数百条事件，SQLite 与回放开销可控。如流式期间事件量成为瓶颈，可将 `listSessionEvents` 的 `limit` 从默认 50 提到 200。

### 4.2 前端渲染观感

- 流式期间在回答末尾加轻量光标提示，增强「正在逐字生成」的反馈。
- 流式内容可能包含未闭合的代码块或表格，建议对未闭合结构做最小容错（流式阶段按纯文本或补齐围栏渲染，结束后切回完整 Markdown），避免半截渲染抖动。
- 上述改动只在 `packages/react-app` 与既有 `assistant.answer` 事件上完成，不新增传输或事件版本。

## 5. 问题 3：回答界面自动向下滚动

### 5.1 现状

中栏内容区是 `packages/react-app/src/layouts/workbench-layout.tsx:347` 的 `<div className="workbench-history">`，样式在 `packages/react-app/src/styles/app.css:161-167` 定义为 `display: flex; flex-direction: column; min-height: 0; overflow: auto`。`packages/react-app/src/app/workbench.tsx:265-280` 将 `TaskConversation` 作为其 children 挂载。全仓除模型选择器和工作区变更跳转外，没有任何滚动跟随代码。

### 5.2 方案：贴底跟随 + 用户意图优先

在 `workbench.tsx` 给 `.workbench-history` 挂 ref，新增独立 hook（建议 `packages/react-app/src/features/task-detail/use-follow-output.ts`）：

- **输入**：最新轮是否运行中、回答文本长度、当前任务 ID、滚动容器 ref。
- **跟随条件**：仅当用户已贴底（距底部 ≤ 48 px）时，随 `scrollHeight` 增长更新 `scrollTop = scrollHeight`。用 `requestAnimationFrame` 合帧，使用 `auto` 而非 `smooth`，避免高频 delta 下动画堆积。
- **用户意图优先**：监听 `scroll` 事件，用户主动向上滚动即暂停跟随，在容器底部显示「回到最新」按钮；点击该按钮或滚回底部附近恢复跟随。
- **切换重置**：切换任务或轮次时重置为跟随态。
- **无障碍**：尊重 `prefers-reduced-motion`；不使用会抢焦点的 `scrollIntoView`。

## 6. 实施顺序与验证

| 阶段 | 内容 | 验收 |
|---|---|---|
| P0 | 输出预算配置化；`length` 兜底不误报失败；中栏回填优先级修正；贴底自动滚动 | `pnpm check`、`pnpm test:e2e:desktop`；用超过 16K tokens 的真实长回答验证不报失败、逐字增长、视图跟到底 |
| P1 | 流式粒度调细；打字机光标与未闭合 Markdown 容错；同会话自动续写 | 长回答续写无重复内容；事件数与回放耗时在可接受范围；桌面冒烟增加长回答滚动用例 |

**需同步更新的测试**：`tests/integration/pi-worker.test.mjs:220`、`tests/integration/execution-recovery.test.mjs:1138`、`tests/unit/workbench-multiturn.test.mjs:332`、`tests/unit/continuation-context.test.mjs:23` 均断言 `stream_incomplete` 的失败语义；改动后按新语义更新，并保留真正的不可恢复截断用例。

## 7. 风险与待确认项

1. **网关实际输出上限**：需要实测 magpie 网关对 `max_tokens` 的接受范围与单次响应上限。若网关侧固定 16K，第一层单独无效，必须上第二层自动续写。
2. **Pi 同会话连续 `prompt` 的时序**：`agent_settled` 与新 `prompt` 的衔接、续写提示对原生上下文的影响，需要用最小脚本实测后再定实现。
3. **上限放大后的体积影响**：4 MB 级回答对 `result.md` 落盘、预览读取、SQLite 事件回放和 Markdown 渲染的性能影响需要实测；若成为瓶颈，应优先缩短流式粒度而非继续放大上限。
4. **不扩大传输面**：所有改动保持在既有 `assistant.*` 事件与 `PlatformClient.watchSession` 边界内，不引入 SSE 正文流或 AG-UI 事件契约。

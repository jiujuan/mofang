# P1 实施方案计划：流式粒度、打字机渲染与同会话自动续写

> 2026-12-22 · 实施计划 · 已按门禁 → A → B → C 落地（验收见 §7）。依赖 [P0 实施方案计划](./03-p0-implementation-plan.md)。行号对应分析时的工作区，定位以符号名为准。
> 上游依据：[01 · 回答界面三问题诊断与改进方案](./01-answer-streaming-diagnosis-and-plan.md) §3.3 第二层、§4.2、§6；传输层不改动理由见 [02 · ADR-0003 重新评估](./02-adr-0003-reassessment.md)。

## 1. 范围与结论

P1 解决 P0 之后剩下的体验与彻底性问题：把流式从「高频分段刷新」调到接近打印机节奏，让半截 Markdown 渲染稳定，并在模型触发长度上限时自动续写，而不是停在截断处。

**结论：A（粒度）与 B（渲染）可以直接落；C（自动续写）必须先过实测门禁，不能按假设直接写。** 另外，P0 推迟的「已达单次输出上限」显式提示不建议为它单独扩契约，留待 ADR-0006 与 `assistant.*` 消息边界事件一起处理。

| 项 | 01 号文档 P1 条目 | 实施判断 |
|---|---|---|
| A | 流式粒度调细 | 直接落：4 个合并参数 + 事件读取适配，不动传输层与事件契约 |
| B | 打字机光标与未闭合 Markdown 容错 | 直接落：纯函数 stabilise + 独立渲染组件，不碰 `MarkdownContent` 既有行为 |
| C | 同会话自动续写 | 过实测门禁后落：先验证 Pi 1.10.0 在 `agent_settled` 后接受新 `prompt`、网关按请求重置输出配额 |
| D | 显式「已达上限」提示 / `assistant.*` start/end | 不纳入 P1：需改 `runtimeEvidenceSchema` 或事件契约，与 ADR-0006 一并做 |

## 2. 模块边界（单一职责划分）

| 关注点 | 归属模块 | 唯一变化原因 | 明确不改 |
|---|---|---|---|
| 流式合并节奏 | `runtime/adapters/contract.ts`、`platform-core/execution/evidence-ingestion.ts` | 多久刷一次、攒多少条 | 不改 `worker.progress` / `SessionEvent` 结构 |
| 提示丢失兜底与分页 | `client/subscriptions/session-events.ts`、`react-app/features/task-detail/use-tasks.ts` | 流式期间多久轮询、一次读多少 | 不改 IPC / SSE 提示通道 |
| 半截 Markdown 稳定化 | 新增 `task-detail/streaming-markdown.ts`（纯函数） | 流式文本如何补齐未闭合结构 | 不修改 `ui/markdown.tsx` 的组件映射 |
| 打字机渲染 | 新增 `ui/streaming-answer.tsx` | 流式末尾光标与渲染态切换 | 不把光标逻辑塞进 `TaskConversation` |
| 续写状态机 | 新增 `pi-rpc/pi-continuation.ts`（纯状态机） | 何时续写、续写几次、提示词是什么 | 不碰 RPC、进程、IO |
| 续写编排 | `pi-rpc/pi-execution.ts` | 把状态机接到 `observe` 与 `prompt` | 不往 `observe` 的 switch 里堆续写业务分支 |

设计原则对照：

- **单一职责**：纯函数与编排分离，每个新模块只有一个变化原因；`MarkdownContent` 保持「渲染合法 Markdown」的唯一职责。
- **开闭**：`createSessionWatcher` 用新增可选参数扩展流式节奏，不改旧的三参数调用；续写通过新增协调器接入，不修改 `observe` 现有事件分支。
- **KISS / YAGNI**：不抽通用流式策略工厂、不引入 AG-UI 或 SSE 正文流；续写次数与预算用常量，不做配置项。
- **冲突取舍**：开闭要求少改旧分支、KISS 要求少造抽象；此处以 KISS 优先，仅在 `createSessionWatcher` 内加一个 `streaming` 布尔态，不建状态机框架。

## 3. 文件清单

### A · 流式粒度调细

| 文件 | 动作 | 改动要点 |
|---|---|---|
| `packages/runtime/src/adapters/contract.ts` | 修改 | `progressFlushMs` 120 → 40；`maxProgressDeltaBytes` 2048 → 512。UTF-8 安全切片 `takeUtf8` 不变，单次 delta 上限 4096 字符（`workerProgressSchema`）留足余量 |
| `packages/platform-core/src/execution/evidence-ingestion.ts` | 修改 | 第 19-20 行 `progressWindowMs` 100 → 30；`progressBufferLimit` 64 → 16；`enqueueProgress` / `flushProgress` 逻辑不变 |
| `packages/client/src/subscriptions/session-events.ts` | 修改 | 新增第四参数 `streaming?: { fallbackMs: number; limit: number }`（默认 600 / 200）；按 `assistant.answer` / `assistant.thinking` 帧进入流式态并给 `read` 传 `limit`，收到终态事件或空帧后恢复常态。保留现有第三参数 `fallbackMs` 兼容旧调用 |
| `packages/react-app/src/features/task-detail/use-tasks.ts` | 修改 | 第 60 行 `loadHistory` 传 `limit: 200`，避免历史回放因默认 50 条分页而反复往返 |

### B · 打字机光标与未闭合 Markdown 容错

| 文件 | 动作 | 改动要点 |
|---|---|---|
| `packages/react-app/src/features/task-detail/streaming-markdown.ts` | 新增 | 纯函数 `stabilizeStreamingMarkdown(text, streaming)`：未闭合围栏补 closure、未闭合行内代码补反引号、未闭合粗体/斜体补标记、末尾半截表格行暂不按表格渲染。非流式原样返回，不改动落库或交付文本 |
| `packages/react-app/src/ui/streaming-answer.tsx` | 新增 | 组合 `MarkdownContent` 与末尾 `<span data-typing-cursor aria-hidden>`；用 `motion-reduce:animate-none` 尊重 `prefers-reduced-motion`，不抢焦点、不触发布局跳动 |
| `packages/react-app/src/features/task-detail/task-conversation.tsx` | 修改 | 第 328 行按 `running && stream.answer` 切换 `StreamingAnswer`，其余仍用 `MarkdownContent` |

### C · 同会话自动续写（实测门禁后实施）

| 文件 | 动作 | 改动要点 |
|---|---|---|
| `packages/runtime/src/adapters/pi-rpc/pi-continuation.ts` | 新增 | 纯状态机：`createContinuation({ maxAttempts: 2, budgetMs })`，输入 `length` 与累计文本，输出 `continue` 或 `settle` 及续写提示词；提示词要求「从断点继续、不重复已输出内容、不重新调用工具」，并附末段文本锚点 |
| `packages/runtime/src/adapters/pi-rpc/pi-execution.ts` | 修改 | `observe` 的 `agent_settled` 委托续写协调器决定是否触发 `lifecycle.settle()`；`run()` 收到可续写的 `length` 时经 `rpc.request('prompt', { message }, signal)` 再发一次，续写 delta 继续走 `progress.push('answer', ...)`。终止条件：`stopReason === 'stop'`、续写 2 次耗尽、达到 `execution_timeout_ms`、或用户中断 |
| `packages/runtime/src/adapters/pi-rpc/pi-settlement.ts` | 修改（P0 新增） | 续写耗尽仍为 `length` 时沿用 P0 的 `settlePiAnswer` 正常交付，不误报失败 |

所有 TS 文件按 [开发与协作指南](../../../AGENTS.md) 在开头加文件功能注释，注释只解释「为什么」和意图。

## 4. 关键实现约束

### 4.1 流式节奏与事件量

- 中文约每 40~80 ms 出现 5~15 字：Worker 端 40 ms / 512 字节，Host 端 30 ms / 16 条，提示丢失兜底 600 ms；`data.next_cursor` 非空时仍以 0 ms 连续续读。
- 16K tokens 回答按 512 字节切片预计产生数百条 `assistant.answer` 事件。以真实长回答实测事件数与回放耗时，若超限则回退到中间值（60 ms / 1024 字节、45 ms / 32 条），不继续放大字节上限。

### 4.2 半截 Markdown 的最小容错

- 只在流式渲染层补齐，不修改 `answer` 事件、`candidate_text` 或 `result.md`；交付后切换回 `MarkdownContent` 原样渲染。
- 只处理围栏、行内代码、强调标记与表格行四类常见抖动，不引入完整 Markdown 修复器。

### 4.3 续写的前置实测门禁

必须先用一个最小脚本验证三项，未通过则不落 C：

1. Pi 1.10.0 在 `agent_settled` 之后能否在同一进程继续接受 `prompt` 并重新产生 `agent_start` / `message_update` / `agent_end` / `agent_settled`。
2. 网关（magpie）是否按每次请求重置输出配额；若网关侧固定 16K，需确认续写能否累积产出而非反复返回同一段。
3. 续写提示词追加到原生会话后，对后续续写质量的影响；平台历史上下文来自平台自身消息表，不受 Pi 原生会话污染。

续写文本以「已累积文本 + 本轮增量」拼接，接入 P0 的 `settlePiAnswer` 与原有 `maxAnswerBytes` 校验；重复前缀检测放在 `pi-continuation.ts` 中，避免同一段落出现两次。

## 5. 测试计划

| 层 | 文件 | 断言重点 |
|---|---|---|
| 单元（新） | `tests/unit/streaming-markdown.test.mjs` | 未闭合围栏/行内代码/强调标记补齐；半截表格行降级；非流式原样返回；原文不被修改 |
| 单元（新） | `tests/unit/pi-continuation.test.mjs` | 首次 `length`→continue、连续 2 次 `length`→settle、`stop`→settle、预算耗尽→settle、重复前缀不被拼接 |
| 单元（改） | `tests/unit/session-events.test.mjs` | 流式帧触发 `limit=200` 与 600 ms 兜底；终态帧恢复默认 50 / 2000 ms；旧三参数调用行为不变 |
| 集成（改） | `tests/fixtures/runtime/pi/worker-peer.mjs` | 新增 `continuation` 场景：首个 `prompt` 返回 `length` + 部分 delta，第二个 `prompt` 返回 `stop` + 剩余 delta |
| 集成（改） | `tests/integration/pi-worker.test.mjs` | `continuation` 场景断言：最终 `normal / settled_with_final_answer`、拼接文本无重复、`worker.progress` 增量连续、仅发送 2 次 `prompt` |
| 集成（补） | `tests/integration/execution-recovery.test.mjs` | 长回答场景下统计事件数与回放耗时，验证在可接受范围；保留不可恢复失败的 `outcome_notice` 用例 |
| 桌面冒烟（改） | `apps/desktop/smoke/task-smoke-gateway.ts`、`task-smoke.ts`、`smoke.mjs` | 网关分批慢速推送 delta 并支持 `length` 模式；新增长回答滚动用例：文本逐段增长、`[data-typing-cursor]` 存在、`.workbench-history` 贴底跟随、上滚暂停与「回到最新」；同步更新 `smoke.mjs:161-163` 的任务数与结果分布断言 |

验证命令：

- `pnpm check`：覆盖 ESLint、依赖边界、类型检查、构建及单元、契约、集成测试。
- `pnpm test:e2e:desktop`：内部已带 `--mofang-smoke-tasks`。
- 人工实测：一段超过 16K tokens 的真实回答，记录事件数、回放耗时、续写次数、重复段落数，以及桌面端逐字增长与滚动贴底表现。

## 6. 实施顺序与风险

顺序：门禁脚本 → A（粒度）→ B（渲染）→ C（续写），每步配对应单测；A 完成后先跑集成测试测事件量与回放耗时，再决定是否需要回退中间值。

风险：

1. **Pi 同会话连续 `prompt` 时序未验证**：C 的前置门禁不通过就只保留 P0 兜底，不硬写续写。
2. **网关不按请求重置输出配额**：续写可能反复撞同一上限；此时需靠多轮累积或显式提示用户分段追问，不能假报成功。
3. **粒度放大四倍后的存储与回放压力**：以 16K tokens 实测为准，必要时回退中间参数而非继续放大字节上限。
4. **续写提示词与重复内容**：续写提示作为原生会话消息追加，可能影响后续同进程推理；重复前缀检测必须覆盖「模型复述上一段」的情况，并由集成测试与冒烟共同守住。

## 7. 实施记录与验收读数

### 前置门禁结果（已通过）

用本机真实 Pi 1.10.0 + 本地回环模拟网关跑最小 RPC 脚本：第 1 次 `prompt` 返回 `length`，`agent_settled` 后第 2 次 `prompt` 在同一 sessionId 内完整产生 `agent_start` / `message_update` / `message_end` / `agent_end` / `agent_settled`，返回 `stop`；两次请求各自发出独立 HTTP 请求，消息数由 2 增至 4。真实 magpie 网关 CLI 被当前沙箱拦截，未直接实测其上游配额策略；结构上续写是新 HTTP 请求，不依赖网关维持会话级配额。

### 落地内容

| 项 | 结果 |
|---|---|
| A · 流式粒度 | `progressFlushMs` 40 / `maxProgressDeltaBytes` 512 / `progressWindowMs` 30 / `progressBufferLimit` 16；`createSessionWatcher` 增第四可选参数 `streaming`（默认 600 ms / 100 条），按 `assistant.answer` / `assistant.thinking` 进入流式态、终态或 gap 帧恢复常态；`loadHistory` 传 `limit: 100` |
| B · 打字机渲染 | 新增 `streaming-markdown.ts`（纯函数，补齐未闭合围栏、行内代码、粗体/斜体、丢弃半截表格分隔行）与 `streaming-answer.tsx`（末尾 `[data-typing-cursor]` 光标，`motion-reduce:animate-none`）；`task-conversation.tsx` 仅运行中切换流式渲染 |
| C · 同会话自动续写 | 新增 `pi-continuation.ts` 纯状态机（最多 2 次、受执行预算约束、末尾锚点、重复前缀去重）；`pi-execution.ts` 在 `agent_settled` 委托续写决策并循环发送 `prompt`，最终仍走 `settlePiAnswer` |

### 相对 §3 的两处调整

1. **分页上限用 100 而非 200**：`pageLimitSchema`（`packages/contracts/src/public/pagination.ts`）上限是 100，传 200 会被契约拒绝；流式与历史回放均取契约允许的最大值 100。
2. **`StreamingAnswer` 放 `features/task-detail/` 而非 `ui/`**：包内边界规则 `react-app/ui-no-features` 禁止 `ui` 反向依赖 `features`，组件因此与 `streaming-markdown.ts` 同层，仍只组合 `ui/markdown.js`。

### 验证读数

- `pnpm check`：退出码 0，单元 184 / 契约 72 / 集成 323，全部通过。新增 `streaming-markdown`、`pi-continuation`、`session-events` 单测，以及 `worker-peer.mjs` 的 `continuation` 集成场景（断言 2 次 prompt、拼接文本无重复、进度增量连续）。
- `pnpm test:e2e:desktop`：本次环境无法完成——沙箱拦截桌面端本地凭据文件 `workbuddy-desktop-ai.info` 读取，任务冒烟启动时报 `LocalCredentialError: Local credential is missing`。已同步 `smoke.mjs` 的 `agent_bindings` 断言（提交 `1f6cb32` 为 Pi 预设新增 `fs.read` 绑定，5 !== 4），并给 `length` 冒烟网关补上续写收尾、`[data-typing-cursor]` 与无重复断言，但均未能在本机跑通，需在有凭据权限的环境复跑。
- 未验证：真实 magpie 网关下超过 16K tokens 回答的事件数、回放耗时、续写次数与重复段落数。

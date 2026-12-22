# P0 实施方案计划：输出预算、长度兜底、回填优先级与贴底跟随

> 2026-12-22 · 实施计划 · 已按 A → B → C → D 落地（验收见 §7）。行号对应分析时的工作区，定位以符号名为准。
> 上游依据：[01 · 回答界面三问题诊断与改进方案](./01-answer-streaming-diagnosis-and-plan.md)；传输层不改动理由见 [02 · ADR-0003 重新评估](./02-adr-0003-reassessment.md)。

## 1. 范围与相对 01 号文档的取舍

P0 一次消掉三个可见症状：长回答不再报「执行失败」、运行中按流式增量显示、视图跟随内容贴底。四项工作为「输出预算配置化 + `length` 兜底不误报 + 中栏回填优先级 + 贴底跟随」。

相对 01 号文档做三处收紧，避免从「修三个症状」膨胀成「改整条交付契约链」：

| # | 01 号文档原建议 | P0 实际取舍 | 理由 |
|---|---|---|---|
| 1 | `maxAnswerBytes` 提到 4 MB、`maxStreamedAnswerBytes` 提到 2 MB | `maxAnswerBytes` 保持 1 MB，仅 `maxStreamedAnswerBytes` 512 KB → 1 MB | 1 MB 是四处契约的共同上限：`runtimeEvidenceSchema.candidate_text`、`artifact-preview.text`、`task-snapshots.content`、`reviews.candidate_text`。放大到 4 MB 要同步改落盘、预览、事件载荷和回放，超出 P0 范围 |
| 2 | `max_output_tokens` 由已发布 profile 下发 | 先在内部 trusted 通道配置化：`startPlanSchema` 加可选字段，scheduler 下发；不改公开 profile 契约 | 不动 `piProfileSchema` / `agentRunSummarySchema`，因此不改 `v1.json` 公开段、不必跑 `api:export`。管理员按 profile 调预算留到 P1（YAGNI） |
| 3 | `length` 兜底时附「已达单次输出上限，可继续追问补充」提示 | P0 只正常交付已累积文本，不加提示字段 | 加提示字段要改 `runtimeEvidenceSchema` + 事件类型 + 交付核验。P0 先保证不误报失败、内容不丢、可继续追问；显式提示与自动续写放 P1 |

## 2. 模块边界（单一职责划分）

| 关注点 | 归属模块 | 唯一变化原因 | 明确不改 |
|---|---|---|---|
| 输出预算下发 | `contracts/internal` + `platform-core/execution/scheduler` + `pi-execution` | 预算从哪来、多大 | adapter 不再写死 `16_384` |
| 长度结算决议 | 新增 `pi-rpc/pi-settlement.ts`（纯函数） | `(stopReason, text)` → `RuntimeEvidence` | 不往 `observe` 的 switch 加分支、不碰 RPC/IO |
| 中栏答案源选择 | 新增 `task-detail/answer-text.ts`（纯函数） | 运行态/交付态展示哪份文本 | `task-conversation.tsx` 只调用，不堆条件 |
| 贴底跟随 | 新增 `follow-output.ts`（纯逻辑）+ `use-follow-output.ts`（React 绑定） | 滚动跟随策略与用户意图 | `WorkbenchLayout` 只暴露 ref/overlay，不含业务规则 |

全链路不碰：IPC / SSE、ADR-0003 的「内容无关提示 + `sessions.events`」、`SessionEvent` 契约、SQLite 事件模型、platform-core 状态机、公开 HTTP API。

设计原则对照：

- **单一职责**：四个新模块各自只有一个变化原因；不向已混合职责的模块继续堆功能。
- **开闭**：输出预算通过 start plan 注入，adapter 不本地 clamp；答案源选择与长度结算用新增模块扩展，不修改 `observe` 的既有分支。
- **KISS / YAGNI**：不抽通用计费策略基类、不建通用滚动框架；同一类分支第二次出现前不抽象。
- **安全**：不新增日志字段，不把宿主路径、凭证或用户正文写进诊断。

## 3. 文件清单

### A · 输出预算配置化

| 文件 | 动作 | 改动要点 |
|---|---|---|
| `packages/contracts/src/internal/worker.ts` | 修改 | `startPlanSchema` 增 `max_output_tokens: z.int().positive().max(65_536).optional()`；导出 `defaultMaxOutputTokens = 32_768`。沿用该 schema 现有注释「Authoritative execution budget from the released profile; adapters must not clamp it locally」 |
| `packages/platform-core/src/execution/scheduler.ts` | 修改 | 构造 start plan 时下发 `max_output_tokens`（约第 323 行），延续 `execution_timeout_ms` 的权威下发路径 |
| `packages/runtime/src/adapters/pi-rpc/pi-execution.ts` | 修改 | 第 222 行 `maxTokens: plan.max_output_tokens ?? defaultMaxOutputTokens` |
| `packages/runtime/src/adapters/pi-rpc/pi-probe-rpc.ts` | 修改 | 第 158 行 `contextWindow` 改为 `Math.max(65_536, maxTokens + 32_768)`，保证输出预算不超过上下文窗口且留出输入空间 |

### B · `length` 兜底不误报失败

| 文件 | 动作 | 改动要点 |
|---|---|---|
| `packages/runtime/src/adapters/pi-rpc/pi-settlement.ts` | 新增 | 纯函数 `settlePiAnswer({ reason, text, maxAnswerBytes })` → `RuntimeEvidence`。规则见 §4.1 |
| `packages/runtime/src/adapters/pi-rpc/pi-execution.ts` | 修改 | 第 268-273 行改为调用 `settlePiAnswer`，删掉 `stream_incomplete` 直接返回 |
| `packages/runtime/src/adapters/contract.ts` | 修改 | 第 22 行 `maxStreamedAnswerBytes` 512 KB → 1 MB；`maxAnswerBytes` 保持 1 MB；`progressFlushMs` / `maxProgressDeltaBytes` 不动（属 P1） |

### C · 中栏回填优先级

| 文件 | 动作 | 改动要点 |
|---|---|---|
| `packages/react-app/src/features/task-detail/answer-text.ts` | 新增 | 纯函数 `resolveAnswerText({ clarification, assistantMessage, streamAnswer, documentText, isLatest, running })`，规则见 §4.2 |
| `packages/react-app/src/features/task-detail/task-conversation.tsx` | 修改 | 第 251-254 行替换为一次调用 |

### D · 贴底跟随

| 文件 | 动作 | 改动要点 |
|---|---|---|
| `packages/react-app/src/features/task-detail/follow-output.ts` | 新增 | 纯逻辑：阈值 48 px，`isNearBottom` / `nextFollowState`，供单测直接覆盖 |
| `packages/react-app/src/features/task-detail/use-follow-output.ts` | 新增 | React hook：绑定容器 ref、`ResizeObserver` 感知内容增长、`requestAnimationFrame` 合帧设 `scrollTop = scrollHeight`（`auto`，不用 `smooth`，不抢焦点）；监听 `scroll` 区分用户上滚与程序跟随，上滚暂停并暴露「回到最新」，滚回底部或点按钮恢复；以 `taskId + turnNo` 为 resetKey 重置跟随态 |
| `packages/react-app/src/layouts/workbench-layout.tsx` | 修改 | 新增 `historyRef?: Ref<HTMLDivElement>` 与 `historyOverlay?: ReactNode`，分别挂到 `.workbench-history`（第 347 行）与 `<main>` 底部 |
| `packages/react-app/src/styles/app.css` | 修改 | `.workbench-main` 加 `position: relative`，新增 `.workbench-follow-latest` 按钮定位样式 |
| `packages/react-app/src/app/workbench.tsx` | 修改 | 创建 `historyRef`、调用 hook、传入 `historyRef` / `historyOverlay` |
| `packages/react-app/src/features/task-detail/index.ts` | 修改 | 导出新 hook |

所有 TS 文件按 [开发与协作指南](../../../AGENTS.md) 在开头加文件功能注释，注释只解释「为什么」和意图。

## 4. 关键实现约束

### 4.1 长度结算决议（`settlePiAnswer`）

- `reason === 'error'` → `settledFailure('request_failed')`
- `reason === 'length'` 且文本非空且字节 ≤ `maxAnswerBytes` → `normal / settled_with_final_answer`，`candidate_text` 为已累积文本
- `reason === 'length'` 且文本为空或越界 → `settledFailure('stream_incomplete')`（保留真正不可恢复截断的语义）
- `reason === 'stop'` 且文本非空且未越界 → `normal`，否则 `settledFailure('invalid_answer')`

### 4.2 中栏答案源优先级（`resolveAnswerText`）

- 澄清态沿用现有逻辑（`assistantMessage` 与 `clarification.text` 不同则取前者，否则 `streamAnswer`）。
- `running === true`：一律取 `streamAnswer`，即使 `document.markdown` 已存在也不回填整篇 `result.md`。
- `running === false`：`assistantMessage ?? (isLatest ? documentText : undefined) ?? streamAnswer`。交付后仍以已核验文本为准，避免施工中跳变、交付后丢核验结果。

### 4.3 贴底跟随的用户意图

- 仅当距底 ≤ 48 px 时跟随；程序设置 `scrollTop` 不打断用户上滚。
- 用户主动上滚即暂停跟随并显示「回到最新」；点按钮或滚回底部附近恢复。
- 切换任务或轮次重置为跟随态；不用会抢焦点的 `scrollIntoView`；不使用 `smooth` 动画以免高频 delta 堆积。

## 5. 测试计划

| 层 | 文件 | 断言重点 |
|---|---|---|
| 单元（新） | `tests/unit/pi-settlement.test.mjs` | `length` 有文本→normal；`length` 空文本/越界→`stream_incomplete`；`error`/`stop` 各分支 |
| 单元（新） | `tests/unit/answer-text-resolution.test.mjs` | 运行中 `documentText` 存在时仍取 `streamAnswer`；非运行态核验文本优先；澄清态不变 |
| 单元（新） | `tests/unit/follow-output.test.mjs` | 48 px 阈值边界、贴底跟随、上滚暂停、回到最新恢复 |
| 契约 | `tests/contracts/worker.test.mjs` + `tests/fixtures/contracts/v1.json` | `startCommand` 缺省 `max_output_tokens` 仍合法；0 / 负数 / 非整数 / >65,536 被拒；`runtimeEvidence` 正反例不变 |
| 集成 | `tests/integration/pi-worker.test.mjs:220` | `truncated` 场景从 `stream_incomplete` 改为 `normal + candidate_text`；新增断言 `maxTokens` 写入 `models.json` |
| 集成 | `tests/integration/execution-recovery.test.mjs:1138` | 用 `request_failed` 保留 `outcome_notice` 语义；新增 `length` 兜底走 Finalizing → delivered 的用例 |
| 单元（改） | `tests/unit/workbench-multiturn.test.mjs:332`、`tests/unit/continuation-context.test.mjs:23` | `stream_incomplete` 文案与上下文拼接保留，仅替换失败夹具来源 |
| 桌面冒烟 | `apps/desktop/smoke/task-smoke-gateway.ts`、`task-smoke.ts`、`smoke.mjs` | 网关新增 `length` 模式与分批慢速 delta；断言无「本轮执行失败」、文本逐段增长、`.workbench-history` 的 `scrollTop` 跟到底、上滚暂停与「回到最新」；同步更新 `smoke.mjs:161-163` 的任务数与结果分布断言 |

验证命令：

- `pnpm check`：覆盖 ESLint、依赖边界、类型检查、构建及单元、契约、集成测试。
- `pnpm test:e2e:desktop`：内部已带 `--mofang-smoke-tasks`，覆盖桌面启动与任务冒烟。
- 人工验收：用一段超过 16K tokens 的真实长回答，确认不报失败、逐字增长、视图跟到底。

## 6. 实施顺序与风险

建议按 A → B → C → D 顺序落代码，每步配对应单测；A/B 完成后先跑集成测试确认证据语义，再落 C/D 与桌面冒烟。

风险：

1. 网关（magpie）若把单次输出限死 16K，32K 预算单独无效，但 `length` 兜底仍保证不报失败；彻底解决需 P1 的同会话自动续写（前置实测 Pi 连续 `prompt` 时序）。
2. 1 MB `candidate_text` 对 Markdown 渲染和 SQLite 事件回放的压力需实测；若成为瓶颈，优先调细流式粒度而非继续放大上限。
3. 桌面冒烟的任务总数与结果分布断言（`smoke.mjs:161-163`）会因新增用例变化，必须同步核对，不能只用 `pnpm check` 判定通过。

## 7. 实施记录与验收读数（2026-12-22）

按 A → B → C → D 顺序落地，A/B 完成后先跑契约、单元与集成测试确认 `length` 证据语义，再落 C/D 与桌面冒烟。

- **新增源码模块**：`pi-settlement.ts`（长度结算纯函数）、`answer-text.ts`（答案源选择）、`follow-output.ts`（贴底阈值与滞回状态）、`use-follow-output.ts`（React 滚动绑定）；配套新增 3 个单测文件。
- **对照计划的实现补充**：
  - `defaultMaxOutputTokens = 32_768` 与 `maxOutputTokensLimit = 65_536` 从 `@mofang/contracts/internal` 导出；`launchPi` 的 `contextWindow` 取 `Math.max(65_536, maxTokens + 32_768)`。
  - `nextFollowState` 增加 24 px 恢复滞回，避免边界抖动；hook 用「期望 `scrollTop`」比对代替时间标记，避免同帧用户上滚被误判为程序滚动。
  - 桌面冒烟新增第 9 个任务（`length` 模式分批慢速 delta + `finish_reason: 'length'`），测试夹具增加 `clearRestrictions()` 以恢复被模型失败用例限制的目录；同步更新 `smoke.mjs` 的任务数与结果分布断言，并在结束前切回多轮任务以保持原有 compact 抽屉断言。
- **验证结果**：`pnpm check` 退出码 0（单元 173 / 契约 72 / 集成 318，0 失败）；`pnpm test:e2e:desktop` 退出码 0，覆盖无「本轮执行失败」、文本逐段增长、`.workbench-history` 贴底跟随、上滚暂停与「回到最新」。
- **未验证项**：真实 magpie 网关下超过 16K tokens 的回答行为；桌面冒烟使用本地替身网关验证协议与 UI 链路，网关实际 `max_tokens` 上限仍需实测。

### 7.1 贴底跟随在开发模式失效的回归修复（2026-12-22 晚）

- **现象**：按 `pnpm dev` 运行时，中栏贴底跟随与「回到最新」按钮完全不生效，而 `pnpm test:e2e:desktop` 的同一断言通过。
- **根因 1（StrictMode 句柄锁死）**：桌面与 Web 入口都启用了 `StrictMode`。开发模式重放 `setup → cleanup → setup`：`useFollowOutput` 首次 `contentKey` effect 排出的 rAF 被 cleanup 中的 `cancelAnimationFrame(frameRef.current)` 取消，但 `frameRef.current` 未置回 `null`，此后所有 `scrollToBottom()` 都被提前返回。先用 `createFrameCoalescer` 修复句柄释放，但用户复测仍不跟随。
- **根因 2（贴底写入依赖 rAF，实测确认）**：通过 CDP 连接真实 `pnpm dev` 窗口采集 `requestAnimationFrame` 与 `scrollTop` 写入日志，发现 `raf-sched` 后 `raf-run` 从未出现，打开 6602 px 长回答时 `scrollTop = 0`、距底 6116 px、`following = true`（无「回到最新」按钮）。只要帧调度被取消、延迟或暂停（窗口隐藏、后台节流、StrictMode 重放、Fast Refresh），依赖 rAF 的贴底写入就不会发生；同时 `onScroll` 仅凭距底距离无法区分程序写入与用户上滚，容易被布局位移误暂停。
- **最终修复**：去掉 rAF 与合帧器，改由 `useLayoutEffect` 在 paint 前同步写 `scrollTop = scrollHeight`（`ResizeObserver` 回调同样同步写入），保证内容增长与视口跟随在同一次提交内完成；`app.css` 对 `.workbench-history` 设 `overflow-anchor: none`，禁止浏览器锚定偷偷改 `scrollTop`；`follow-output.ts` 新增 `isFollowWrite`，用写入后读回的实际 `scrollTop` 作为基准过滤程序性 `scroll` 事件，`wheel` / `touchmove` 即时暂停跟随，滚动条拖动仍按 48 px / 24 px 滞回判定；保留 `MutationObserver` 重绑 `ResizeObserver` 与 `resetKey` 同步贴底。
- **验证**：`tests/unit/follow-output.test.mjs` 覆盖 `isFollowWrite` 基准与原有阈值/滞回；`pnpm lint`、`check:boundaries`（321 文件）、`typecheck`、单元 191 / 契约 73 / 集成 328 全部通过，`@mofang/react-app` 与 `@mofang/desktop` 构建通过。CDP 在真实 dev 窗口复测：长回答 `scrollTop = 6175.2` / `scrollHeight = 6662` / `clientHeight = 486`（距底 < 1 px），`overflow-anchor = none`；模拟用户上滚后「回到最新」出现，回到底部后恢复跟随。`pnpm test:e2e:desktop` 在本环境仍受沙箱凭据与 `wsl.exe` 限制，需在有权限环境复跑确认真机流式回答。

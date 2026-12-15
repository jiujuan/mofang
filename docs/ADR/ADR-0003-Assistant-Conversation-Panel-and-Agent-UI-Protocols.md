# ADR-0003 助手对话视图、文档面板与 Agent-UI 协议选型

- 状态　已采用（Desktop MVP v0.1 增量）
- 日期　2026-12-15

## 背景

任务页原先把「原问题 + 任务进度」放在中栏，右栏展示执行摘要与交付物，AI 的回答只在交付后通过右栏弹窗查看纯文本。任务运行期间成员看不到思考与回答，也无法在对话流中直接打开已交付的 Markdown 文档。同时需要判断是否引入 AG-UI、A2UI、OpenUI 等 Agent-UI 协议来承载流式事件与生成式界面。

## 决策

1. 中栏改为助手对话视图，展示 AI 思考过程与 Markdown 回答；已核验的 `result.md` 显示为 Markdown 文档卡片，点击后在右栏打开全文；任务进度时间线迁入右栏。
2. 流式预览沿用现有会话事件通路：内部增加 `worker.progress`，公共事件增加 `assistant.thinking` / `assistant.answer`，不新增公共操作、HTTP 路由或事件版本，不改变 `task_revision`。
3. 当前阶段不引入 AG-UI、A2UI、OpenUI；保持事件语义与 AG-UI 推理/文本事件对齐，并记录未来重新评估的触发条件。
4. 会话事件读取由「固定 450 ms 轮询」升级为「提交后提示 + 立即读取 + 慢速兜底轮询」：Host 在事务提交后向 Main 发送不含内容的 `host.session_changed`，Main 经既有白名单 IPC 通知渲染进程，渲染进程仍通过 `sessions.events` 读取。不引入渲染端 MessagePort，不引入 SSE。

## 1. 结论摘要

- 已实现：任务进度时间线从中栏移到右栏；中栏改为助手对话视图，实时展示 AI 思考过程与回答，回答按 Markdown 渲染；交付的 `result.md` 在中栏显示为可点击的 Markdown 文档卡片，点击后在右栏打开全文，并支持返回任务详情。
- 数据链路沿用现有「Pi RPC → Worker → Host → SQLite 会话事件 → `sessions.events` / `watchSession` → React」通路，只在内部 Worker 契约增加 `worker.progress`、在公共会话事件增加 `assistant.thinking` / `assistant.answer` 两种增量事件。没有新增公共操作、HTTP 路由或事件版本。
- 协议评估结论：**当前阶段不引入 AG-UI、A2UI 或 OpenUI**。本阶段需要的是固定产品界面的流式展示与文档查看，不是模型生成 UI；现有 Zod 版本化契约 + Electron IPC + 本地事件日志已覆盖需求。`assistant.*` 事件语义与 AG-UI 的 `REASONING_MESSAGE_*` / `TEXT_MESSAGE_*` 对齐，后续需要多前端、多引擎或第三方 Agent 接入时可在客户端/事件层增加适配器，无需重写业务。
- 推送审计结论：**采用「内容无关的会话变更提示（Host → Main → Renderer IPC）+ 渲染端立即读取 `sessions.events` + 2000 ms 兜底轮询」**。渲染端 MessagePort 需要额外的端口生命周期、白名单与窗口/重连管理，收益仅是省一次 `ipcRenderer` 事件转发；SSE 需要在本机新增 HTTP 监听与 `sessions.watch` 操作，与现有 `parentPort`/IPC 架构重复。两者均不采用，详见 3.5 节。

## 2. 需求拆解与现状差距

| 需求 | 改造前 | 差距 |
|---|---|---|
| 任务进度移到右栏 | `TaskHistory` 在中栏，包含「原问题 + 任务进度」 | 右栏需新增进度区块，中栏移除时间线 |
| 中栏显示 AI 思考过程 | 仅有生命周期事件，Pi 的 `message_update` 被丢弃 | 需要从 Pi RPC 捕获 `thinking_delta` 并贯通到前端 |
| 中栏显示 AI 回答并按 Markdown 格式化 | 运行中无回答；完成后仅右栏「预览」弹窗展示 `<pre>` 原文 | 需要回答增量事件、Markdown 渲染器与最终答案回填 |
| 写 Markdown 时中栏显示卡片 | 无卡片，只有交付物列表 | 需要从交付清单识别已核验 Markdown 产物并渲染卡片 |
| 点击卡片在右栏显示全文 | 右栏只有执行摘要与交付物 | 需要右栏视图切换（任务详情 ↔ 文档内容）与窄屏抽屉联动 |

关键事实：

- Pi 1.10.0 RPC 的 `message_update` 携带 `assistantMessageEvent`：`thinking_delta` / `text_delta` / `thinking_end` / `text_end` 等，`message_end.message` 是权威完整消息；`agent_settled` 表示本轮结束。
- 现有 `worker.report` 只承载运行状态与结束证据，且既有测试明确要求报告不泄漏正文（包括思考文本）。因此流式预览必须走独立消息类型，不能混入 `worker.report`。
- 现有 `sessions.events` 以会话内单调 `sequence` 为游标，改造前渲染端每 450 ms 轮询一次；新增内容事件只要推进 `sessions.last_sequence` 即可自动被历史回放与实时订阅消费。本次进一步把固定轮询改为提交后提示驱动（见 3.5）。

## 3. 实现方案

### 3.1 数据流

```text
Pi RPC message_update (thinking_delta / text_delta)
  → pi-execution 进度收集器：按通道缓冲，120 ms 或 2 KB 刷新，UTF-8 安全切片
  → worker.progress（内部契约，独立于 worker.report）
  → Host execution-control.receive：校验代际/命令/修订/状态 → tasks.appendContent
  → events 表 assistant.thinking / assistant.answer（session.sequence + 1，task_revision 不变）
  → sessions.events / watchSession → useTaskDetail.events
  → assistantContent(events) 重组 thinking / answer → 中栏渲染
交付：verified result.md → previewArtifact.text 作为权威回答回填；卡片点击 → 右栏 DocumentViewer
```

设计要点：

1. **预览与证据分离**。`worker.progress` 不含任何状态或结束证据；`worker.report` 仍只含运行状态与最终证据。进度发送失败、被丢弃都不影响执行与交付判定。
2. **增量事件不改任务修订号**。`assistant.thinking` / `assistant.answer` 写入时沿用当前 `task_revision`，只推进 `sessions.last_sequence`。渲染端仅在 `task_revision` 增大时刷新任务与交付查询，因此流式输出不会造成任务详情/交付清单的请求风暴。
3. **可去重、可回放、有界**。`source_key = command_id + '-p' + n` 配合 `(session_id, source, source_key)` 唯一约束去重；`delta` 上限 4096 字符，发射块 ≤ 2048 字节；单次执行思考预览上限 64 KB、回答预览上限 512 KB。事件落库后刷新页面或重启应用仍可恢复已生成内容。
4. **最终答案以核验产物为准**。流式回答只是预览；`result.md` 通过核验且可用时，中栏与右栏统一使用 `previewArtifact` 返回的文本渲染，避免流式截断、乱序或模型重试造成的差异。未交付（失败/停止）时保留已生成内容，并标注「本次执行未交付完整回答」。
5. **校验边界**。Host 仅接受当前占用执行、当前代际、`command_id`/`revision` 与启动命令匹配且状态为 `Starting`/`Running` 的进度；错误代际、旧修订、重复 `source_key`、结束后到达的进度全部忽略。
6. **公共契约向后兼容**。`sessionEventSchema` 新增两个事件分支，仍属于 `event_version: 1`；旧客户端遇到未知事件会按既有逻辑请求快照刷新，不破坏 v1 样本。

### 3.2 界面结构

中栏（`TaskConversation`）：

- 「我的问题」：`task.goal` 气泡。
- 助手标识：`Pi`、模型标签与运行状态（准备回答 / 正在思考 / 正在生成回答）。
- 「AI 思考过程」：可折叠区域，默认在无回答时展开，回答出现后自动收起（用户手动切换后尊重用户选择），复用 Markdown 渲染的紧凑样式。
- 「AI 回答」：Markdown 渲染；等待/失败/停止等空态给出明确状态文案；流式阶段用轻微脉冲圆点提示。
- Markdown 文档卡片：仅当交付清单存在 `status = verified`、`availability = available` 且 `media_type = text/markdown`（或 `.md`）的产物时显示，包含文件名、已核验标记、大小、正文摘要与跳转提示。

右栏（任务详情视图）：

1. 执行摘要（原样保留，含停止/核查操作）。
2. 任务进度（原中栏时间线迁入；过滤 `assistant.*` 增量事件，只保留生命周期与交付事件，避免刷屏）。
3. 交付物（原样保留，预览/复制/另存与弹窗行为不变）。

右栏（文档内容视图，点击卡片后切换）：

- 顶部返回按钮「返回任务详情」、文件名、Markdown / 大小 / 已核验元信息、Markdown 全文。
- 面板标题由「任务详情」切换为「文档内容」，关闭按钮标签同步变化；返回后恢复原视图。
- 窄屏（< 960 px）点击卡片会通过 `revealContextSignal` 自动打开右栏抽屉；桌面端若右栏被手动关闭也会重新展开并聚焦关闭按钮。
- ≥ 1280 px 打开文档时右栏宽度由 292 px 放宽到 420 px（默认宽度不变，保持现有布局验收尺寸）。

状态覆盖：

| 状态 | 中栏表现 |
|---|---|
| 排队/准备/启动 | 「任务已受理，等待模型开始回答。」 |
| 运行中，尚无输出 | 「模型正在生成回答…」 |
| 思考流到达 | 展开思考过程，状态「正在思考…」 |
| 回答流到达 | 渲染 Markdown，思考过程自动收起，状态「正在生成回答…」 |
| 正在核验交付 | 保留流式回答，提示正在核验并整理 Markdown 文档 |
| 已交付 | 以 `result.md` 全文渲染回答 + 显示 Markdown 卡片 |
| 失败/停止/超时 | 有部分内容则展示并标注未交付完整回答，否则显示未生成回答与状态 |
| 文档预览失败 | 中栏提示在右侧重试；右栏显示「无法读取文档全文」与「重新读取」 |
| 旧任务（无增量事件） | 直接从已核验 `result.md` 渲染回答并显示卡片 |

### 3.3 Markdown 渲染与安全

- 新增 `react-markdown@10.1.0` + `remark-gfm@4.0.1`（GFM 表格、任务列表、删除线、自动链接）。
- `skipHtml` 丢弃原始 HTML；链接渲染为不可跳转的样式文本（标题保留 URL），避免 Electron 渲染进程被导航；图片渲染为 `[图片：alt]` 占位（与现有 CSP `img-src 'self' data:` 一致，且不发起外网请求）。
- 标题映射为 `h3–h6` 维持页面标题层级；代码块、表格、引用、分隔线均使用现有语义 token（`border`、`muted`、`foreground`、`primary`），不新增配色体系。
- 思考过程与右栏文档复用同一 `MarkdownContent` 组件（`compact` 变体）。

### 3.4 代码变更清单

| 位置 | 变更 |
|---|---|
| `packages/contracts/src/internal/worker.ts`、`internal/index.ts` | 新增 `workerProgressSchema` 与 `WorkerProgress` |
| `packages/contracts/src/public/events.ts` | 新增 `assistant.thinking`、`assistant.answer` 事件分支 |
| `packages/runtime/src/adapters/pi-rpc/pi-execution.ts` | 捕获 `message_update` 思考/文本增量，缓冲、限流、UTF-8 切片，`message_end` 补全缺省增量，结束前 flush |
| `packages/runtime/src/runner/runtime-worker.ts`（原 `pi-worker.ts`）、`apps/worker/src/start-worker.ts` | 新增 `onProgress` 回调，发送带关联字段与递增 `source_key` 的 `worker.progress` |
| `packages/platform-core/src/tasks/task-repo.ts`、`execution/execution-control.ts` | 新增 `appendContent`；`receive` 识别进度并校验后写入事件 |
| `packages/storage/src/sqlite/tasks-repo.ts` | 实现 `appendContent`（唯一键去重、推进会话序列、不改任务修订号） |
| `packages/react-app/src/ui/markdown.tsx` | 安全 Markdown 渲染组件 |
| `packages/react-app/src/features/deliveries/markdown-artifact.ts`、`use-task-document.ts`、`document-viewer.tsx` | 识别已核验 Markdown 产物、共享交付/预览查询、右栏全文视图 |
| `packages/react-app/src/features/task-detail/task-conversation.tsx`、`task-details.tsx`、`task-progress.ts` | 中栏对话视图；任务进度迁入右栏组件；增量事件重组与标题 |
| `packages/react-app/src/app/app.tsx`、`layouts/workbench-layout.tsx`、`styles/app.css` | 文档视图状态、右栏标题/宽度/抽屉联动、进度与对话装配 |
| `packages/react-app/src/features/deliveries/delivery-panel.tsx` | 复用 `useTaskDeliveries`，保持原有预览/复制/另存行为 |
| `packages/contracts/src/internal/bootstrap.ts`、`internal/index.ts` | 新增 `hostSessionEvent`（`host.session_changed`，严格对象，仅含 `session_id`） |
| `packages/storage/src/sqlite/index.ts`、`sqlite/tasks-repo.ts` | `openStorage` 新增提交后钩子 `onSessionChanged`；`appendContent` / `add` / `change` 标记已变更会话，回滚不触发 |
| `apps/platform-host/src/embedded.ts` | 通过 `process.parentPort` 发送会话变更提示 |
| `apps/desktop/src/main/processes.ts`、`main/index.ts`、`bridge/public-api.ts`、`preload/index.ts` | Main 分发提示并在窗口转发；Preload 暴露 `onSessionChanged` 并校验负载 |
| `packages/client/src/subscriptions/session-events.ts`、`index.ts`、`apps/desktop/src/renderer/desktop-client.ts` | `createSessionWatcher` 支持提示订阅、立即读取、并发合并与 2000 ms 兜底；`watchSession` 接入 |

### 3.5 实时推送：MessagePort / IPC / SSE 审计与实现

#### 3.5.1 候选通路审计

现状约束：Desktop 的 `platform-host` 以 utilityProcess 运行，经 `process.parentPort` 与 Main 通信；Main 的 `HostRpc` 只识别 `desktop.reply`，其余消息忽略；渲染进程只能经 Preload 白名单（`contextBridge.exposeInMainWorld('desktop', ...)`）访问 Main；Desktop 没有公共 HTTP 监听，`sessions.watch` / `sessions.unwatch` 仅在契约中定义、未在 `desktop-dispatch` 注册。

| 维度 | Electron MessagePort（渲染端） | Main → Renderer 单向 IPC（采用） | SSE |
|---|---|---|---|
| 新增传输/生命周期 | 需 `MessageChannelMain` + `webContents.postMessage` + Preload 新 API，并管理端口随窗口重建、Host 重连的转移 | 复用既有 `webContents.send` / `ipcRenderer.on`，与现有操作通道同源 | 需在本机新增 HTTP 监听、注册 `sessions.watch`/`unwatch` 操作、跨进程流转发，并放开渲染端 CSP `connect-src` |
| 安全边界 | 端口消息不走现有白名单校验，需另立校验 | 与既有通道一致：负载仅短字符串，渲染端仍只经授权操作读数据 | 新增网络面与本地鉴权 |
| 断线与重连 | 重连需重建端口并重新握手 | 提示丢失仅退化到兜底轮询，无状态 | 需处理断流重连与游标恢复 |
| 内容与游标 | 若直接推事件，会把鉴权、去重、游标、缺口快照逻辑复制一份到 Host 侧 | 提示不含内容，读取仍走 `sessions.events`，游标与权限逻辑唯一 | 同 MessagePort，需在流内重建去重与快照 |
| 改动范围 | Main/Preload/渲染端 + 端口状态机 | 契约 1 条内部消息 + 提交钩子 + 转发 + 订阅 | 契约注册、Host HTTP、Preload、渲染端流客户端 |
| 结论 | 不采用：收益只是省一次 `ipcRenderer` 事件转发，成本是端口状态机 | **采用** | 不采用：无 HTTP 架构，收益不成比例 |

#### 3.5.2 采用方案

```text
storage.transaction 提交
  → hooks.onSessionChanged(sessionId)（每个已变更会话一次；回滚、重复写入不触发）
  → Host：process.parentPort.postMessage(host.session_changed { version: 1, session_id })
  → Main：host.on('message') 同时喂给 HostRpc 与 hostSessionEvent.safeParse
  → startServices.notify → subscribeSessionChanges 监听器
  → webContents.send('mofang:session-changed', sessionId)
  → Preload onSessionChanged（校验非空、≤128 字符）→ DesktopBridge.onSessionChanged
  → createSessionWatcher 立即 poll()（读取中则记为 queued，合并为一次）
  → sessions.events 读取 → 按 sequence 去重分发 → next_cursor 非空立即续读，否则 2000 ms 兜底轮询
```

语义与安全要点：

1. **提示不含内容**。`host.session_changed` 是严格对象，只含 `kind`、`version`、`session_id`；正文仍只能经授权的 `sessions.events` 读取，权限撤销仍由读取结果（`SESSION_EXPIRED` / `RESOURCE_NOT_FOUND` / `ACCESS_DENIED`）判定并转为 `access_revoked` 帧。
2. **提示是「可能已变化」而非「一定已变化」**。重复、乱序只多触发一次读取（按 `sequence` 去重）；丢失由 2000 ms 兜底轮询与失败后 1000 ms 重试补齐；`next_cursor` 非空时以 0 ms 立即续读，不依赖提示。
3. **提示是可选增强**。`createSessionWatcher` 未获得订阅函数或订阅抛错时退回 450 ms 轮询，非 Electron 传输与测试环境行为不变。
4. **订阅生命周期**。`watchSession` 返回的关闭函数取消定时器并退订；窗口 `destroyed` 时 Main 移除监听；Host 重连后新的连接复用同一 `notify`，不会重复注册。
5. **抑制提示风暴**。一次事务内按会话去重（`Set`），批量写入只发一条提示；提示发送失败被吞掉，只丢失一次加速机会，不影响写入结果。

## 4. Agent-UI 协议评估

### 4.1 协议地图

| 层次 | 代表协议 | 解决的问题 |
|---|---|---|
| 运行时事件协议 | **AG-UI** | Agent 后端如何把文本增量、工具调用、状态、推理过程等事件实时传给前端应用 |
| 声明式生成 UI | **A2UI**（Google）、**OpenUI**（Thesys）、MCP Apps / Open-JSON-UI | Agent 如何输出结构化 UI 描述（组件树 / DSL），由受信任渲染器原生渲染 |
| 相邻协议 | MCP、A2A | 工具与上下文接入；Agent 之间的协作。与 UI 展示不直接重叠 |

### 4.2 AG-UI

- **定位**：CopilotKit 发起的开放、轻量、事件驱动协议，规范 Agent 到用户界面的双向事件流。1.0 规范包含 8 类约 31 种事件：运行/步骤生命周期、文本消息（START/CONTENT/END/CHUNK）、工具调用、共享状态（快照/JSON Patch）、推理（REASONING_START / REASONING_MESSAGE_* / REASONING_END）、活动、子 Agent、透传；传输与框架无关，官方定义 HTTP+SSE 与二进制 HTTP+Protobuf，提供 TypeScript / Python / .NET SDK。
- **与本项目的契合点**：`assistant.thinking` / `assistant.answer` 在语义上对应 `REASONING_MESSAGE_CONTENT` / `TEXT_MESSAGE_CONTENT`；我们已在做「事件流驱动 UI」。
- **当前不采用的原因**：
  1. 传输不匹配：本项目没有公共 HTTP 监听，渲染进程经 Preload 白名单 + Electron IPC 访问本机 Host，事件经 SQLite 事件日志与本机 IPC 提示读取；引入 AG-UI 需要新增 HTTP/SSE 或自写适配层，等于维护两套事件语义。
  2. 规模不匹配：只有单一 Pi 引擎、单一预置 Agent、单轮交付、默认无工具、无人工审批；31 种事件中绝大多数（工具调用、共享状态、子 Agent、审批）当前没有生产方。
  3. 安全模型已自洽：Zod 严格契约 + 代际/修订校验 + 幂等与事件游标已经覆盖跨边界要求，AG-UI 的开放事件负载会扩大校验面。
- **可借鉴**：事件命名与生命周期语义（message start/content/end、reasoning start/content/end）；后续若做真正的流式 start/end 与工具调用，可按此补齐 `assistant.*` 事件，降低未来映射成本。

### 4.3 A2UI

- **定位**：Google 开源的 Agent-to-UI 声明式协议（2026 年已发布 0.9 版本，Apache 2.0）。Agent 输出 JSON 消息（`surfaceUpdate`、`dataModelUpdate`、`beginRendering`、`deleteSurface`），以扁平邻接表描述组件、用 JSON Pointer 绑定数据；客户端用受信任组件目录原生渲染，Agent 不发送可执行代码。提供 Web 核心库与 React/Lit/Angular/Flutter 渲染器生态。
- **与本项目的契合点**：安全模型（声明式数据 + 受信任渲染器）符合桌面端要求；未来若需要模型输出交互式表单、审批面板、结果卡片可考虑。
- **当前不采用的原因**：当前 UI 是固定产品结构（对话、进度、交付物、文档），并非模型生成布局；引入需要接入渲染器、定义组件目录、调整模型提示与产物校验，并重新做可访问性与品牌一致性验收。当前收益接近零、复杂度显著增加。

### 4.4 OpenUI

- **定位**：Thesys 开源的生成式 UI 标准（OpenUI Lang，MIT）。模型输出紧凑的组件 DSL，前端流式渲染 React 组件，强调 Token 效率与自由布局。
- **当前不采用的原因**：适合「模型自由生成界面」场景；本项目要求稳定的三栏产品体验与可审计交付物（`result.md`），模型生成 UI 会带来样式漂移、组件越权、测试与可访问性成本。现有 Markdown 卡片已满足「文档入口 + 全文查看」需求。

### 4.5 对比与决策

| 维度 | AG-UI | A2UI | OpenUI |
|---|---|---|---|
| 解决的问题 | Agent→前端运行时事件流 | Agent 输出声明式 UI 结构 | Agent 输出 UI DSL |
| 当前需求匹配度 | 中（事件语义相近，传输/规模不匹配） | 低（固定 UI，无需生成布局） | 低（无需模型生成界面） |
| 接入成本 | 高（新增传输与事件映射） | 高（渲染器、目录、提示词、验收） | 中高（DSL 约束、渲染器、品牌一致性） |
| 当前收益 | 低（现有契约已覆盖） | 低 | 低 |
| 安全/治理影响 | 扩大外部事件面 | 需审查组件目录与数据绑定 | 需限制可生成组件范围 |
| 结论 | 不接入，借鉴事件语义 | 不接入，保留未来适配可能 | 不接入，保留未来适配可能 |

**触发重新评估的条件**（满足任一再立项）：

1. 提供 Web/远端前端或第三方 Agent 接入，需要标准 HTTP/SSE 事件流与跨厂商互操作（优先 AG-UI）。
2. 引入多引擎（Codex 等）、工具调用、审批或子 Agent，事件种类超出当前 `assistant.*` 与生命周期事件（按 AG-UI 事件族补齐内部契约，再评估适配器）。
3. 产品需要模型生成交互式卡片、表单或仪表盘（评估 A2UI / OpenUI 的组件目录与渲染器）。
4. 需要复用 CopilotKit 等现成前端组件生态。

**保持「可适配」的边界**：所有外部可见的流式语义收敛在 `assistant.thinking` / `assistant.answer` 两种事件与 `PlatformClient.watchSession` 入口；未来若接入 AG-UI，只需在 Host 事件出口或渲染端订阅层做事件名映射，不触碰 Pi 适配器、存储与业务规则。

## 5. 验证、风险与后续

已运行检查：

- `pnpm lint`、`pnpm check:boundaries`（120 个源文件）、`pnpm typecheck`、`pnpm build` 通过。
- `pnpm test:unit`：19/19 通过；新增 `assistantContent` 重组、`markdownArtifactOf` 选择，以及推送唤醒/退订与兜底轮询用例。
- `pnpm test:contracts`：27/27 通过；新增助手事件、`workerProgressSchema` 与 `hostSessionEvent` 正反例（拒绝未知字段、错误版本、非法 `session_id`、越界增量）。
- `pnpm test:integration`：91/92 通过；新增 Host 进度事件用例（修订号不变、游标推进、去重、错误代际/修订/结束后丢弃、分页连续）、提交后提示用例（事务提交发一次、回滚不发、重复写入不发、`add`/`change`/进度均触发）与 Pi Worker 流式用例（思考/回答预览、关联字段、与 `worker.report` 隔离）。唯一失败为既有 `start deduplicates…` 中的子进程环境隔离断言：当前运行环境会向每个新进程注入 `LSBOX_SHMEM_NAME`、`LSBOX_AUDIT_SHMEM`、`SANDBOX_IPC_TRACE_PARENT`、`SANDBOX_IPC_TRACE_SESSION`，即使从父进程移除也会被重新注入；与本次改动无关，未放宽该安全断言。
- `pnpm test:e2e:desktop`：本机环境 Electron 进程启动即报 `electron.app` 未定义（与本次改动无关的运行环境限制），桌面端交互与视觉未在本轮实测；推送链路的 Main/Preload/Renderer 转发逻辑由单元与集成测试覆盖。

已知取舍与后续：

1. **推送粒度与延迟**：会话事件已由提交后提示驱动（Host 事务提交 → IPC 提示 → 立即读取），不再固定等待 450 ms；但 Pi 侧进度仍按 120 ms 或 2 KB 聚合发送，且没有 `assistant.*` 的 start/end 事件，观感是高频分段刷新而非逐 token 流。若后续需要逐 token 或补齐消息生命周期，可在不改传输的前提下增加事件分支（与 AG-UI 的 `*_START` / `*_END` 对齐）。
2. **兜底轮询开销**：即使提示正常，每个打开的会话仍每 2000 ms 读一次 `sessions.events` 作为对账；后续可在提示稳定后拉长兜底间隔或按窗口可见性暂停。
3. **预览落库**：为支持刷新/重启恢复，思考与回答预览事件会写入本地 SQLite（有界、非正式产物）；正式成果仍只来自核验后的 `result.md`。
4. **前端包体**：Markdown 渲染库使渲染包增大（Vite 提示 >500 kB），后续可对文档视图与 Markdown 组件做按需加载。
5. **思考过程依赖模型**：不返回推理内容的模型不会显示思考区，属预期行为；旧任务没有增量事件时直接回退到已核验文档全文。
6. **渲染增强**：代码高亮、复制按钮、原始 Markdown 切换可按需追加，需继续遵守无原始 HTML 的安全约束。

[平台架构](../architecture/02-Platform-Architecture.md) · [Schema 与契约架构](../architecture/08-Schema-and-Contracts-Architecture.md) · [测试与验收](../product/05-Test-and-Acceptance.md)

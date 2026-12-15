# V02-T11 工作台多轮会话、附件与按轮交付

> 计划日期 2026-12-15 · 状态 已实现并验证 · [v0.2.0 实现任务计划](../00-Implementation-Plan.md) · [任务索引](../README.md)
>
> 前置任务为 [V02-T06](06-attachments-and-input-refs.md)、[V02-T07](07-events-and-timeline.md)、[V02-T09](09-per-turn-delivery-and-provenance.md)、[V02-T10](10-codex-adapter-and-dual-engine.md)。
> 追踪需求 WB-001、WB-003、WB-004、WB-005、WB-008、WS-003、WS-006、IN-001、DL-001、AR-004。对应 MVP-16、MVP-21、MVP-22、MVP-23。

## 1. 任务目标

在桌面工作台落地多轮会话、附件与按轮交付：默认与自建空间可新建会话和文件提交，恢复原任务对话，按轮显示澄清、进度与文件，支持追加受控资料与按轮下载、核验来源。

## 2. 背景与当前问题

v0.1 工作台是单轮任务，ADR-0003 已把中栏改为助手对话视图、右栏承载进度与文档。v0.2.0 需要按轮展示与续聊交互，并接入附件、双引擎选择与并发排队状态。

## 3. 要实现的功能

- **中栏对话**：原任务续聊输入、每轮澄清 / 进度 / 回答、附件添加与受控资料追加、草稿保留与失败恢复。
- **右栏**：按轮进度时间线、按轮交付物（下载 / 预览 / 来源核验）。
- **左栏**：任务列表按轮摘要与状态、同空间并发排队状态。
- **引擎选择**：Codex / Pi 按发布版本可选，展示引擎、限制与必交清单（WB-004）。
- **恢复与约束**：刷新 / 重启续聊（MVP-22）；待确认时禁止新轮提示；旧停止不作用于新轮的提示。

## 4. 不在本任务范围与功能边界约束

不做完整 Agent 管理中心、审批界面或任务搜索（后置）；不引入 AG-UI / A2UI / OpenUI（ADR-0003 结论）；保持 Markdown 无原始 HTML、链接不可跳转的安全约束；页面不直接访问 Node、Electron 或数据库。

## 5. 实现步骤

主要落点为 `packages/react-app/src/features/{task-detail,task-create,workbench,deliveries}/`、`packages/react-app/src/app/app.tsx`、`packages/react-app/src/ui/`、`packages/client/src/`、`apps/desktop/src/{bridge,preload,renderer}/`、`tests/unit/`。

1. 扩展 `TaskConversation` 为按轮渲染，新增续聊 composer 状态与提交。
2. 新增附件选择 / 上传组件与错误提示（重名、超限、过期）。
3. 右栏按轮时间线与交付物列表，接入按轮下载与来源信息。
4. 接入引擎选择与限制展示，保持窄屏抽屉联动。
5. 补充单元与桌面 e2e 测试。

## 6. 测试要求

- 单元：轮次投影、状态与草稿恢复。
- 桌面 e2e：续聊、附件、按轮下载、并发排队展示、重启恢复、键盘焦点与异常态。
- 界面在 Electron 中检查关键操作与窄屏抽屉联动。

## 7. 完成标准(DoD)

- [x] 默认与自建空间可新建会话、续聊并按轮查看交付物。
- [x] 附件上传与错误提示可用，按轮下载与来源信息可核验。
- [x] Codex / Pi 选择与限制展示正确，刷新 / 重启可恢复对话。

## 8. 验收方式

```powershell
pnpm check
pnpm test:e2e:desktop
```

保留桌面 e2e 用例、关键操作与异常状态的检查记录。

## 9. 实现记录

| 记录项 | 实施结果 |
|---|---|
| 实施日期、分支和提交 | 2026-12-15，`main`，基线提交 `4eef6b7`（仓库开发与协作指南）；按约定未自动提交。 |
| 实际修改与关键决策 | 契约（向后兼容，不新增路由）：`public/tasks.ts` 的 `taskListItemPick` 增加可选 `turn_summaries: true`，`tasks.list`/`tasks.recent` 列表项可携带按轮摘要（字段 `turn_summaries?: TurnSummary[]`，不改变必填字段，旧读取方保持兼容）；`public/events.ts`/`index.ts` 导出 `SessionEvent` 类型。平台投影：`tasks/task-repo.ts` 的 `TaskListItem` 增加 `turn_summaries`，`task-view.ts` 的 `taskListItem(row, now, turns)` 输出轮次摘要，`application/submit-task.ts` 在 `listTasks`/`listRecentTasks` 读取真实 `turns` 并传入，避免列表补字段时虚构轮次。中栏对话（`features/task-detail/`）：`task-progress.ts` 重写为纯函数投影（`continuationGate` 镜像宿主未结态 `unsettled` 与待确认 `pending_confirmation` 阻塞、`newestSnapshot`/`mergeEvents`、`mergeTurnProgress` 按轮合并并过滤 `assistant.*`、`assistantContent` 按轮重组流式输出、`commandForExecution` 按执行号隔离旧命令反馈、`summarizeTurns`/`turnStatusLabel`/`turnStatusTone`/`progressTitle` 等展示辅助）；新建 `use-task-timeline.ts` 共享按轮时间线查询（待执行时 1500ms 轮询）；新建 `use-continue-submission.ts` 按任务保存续聊草稿（`message`/`inputRefs`/`revision`）、必填幂等键提交 `tasks.continue`、发送中/待确认/失败状态与 `requests.lookup` 核对重试；`use-task-commands.ts` 让停止意图与回执绑定发起时的 `execution_id`（`reconcile` 只复用同执行待核对意图）并在完成后失效时间线；`use-tasks.ts` 新增 `timelineKey`，`watchSession` 取消 `execution_id` 过滤（仅按 `session_id`/`task_id` 接收跨轮事件，修复续聊轮次不更新），并在 `refresh`/`access_revoked` 同时失效/清理时间线；`task-conversation.tsx` 按 `turns` 渲染每轮用户消息（首轮“我的问题”、续轮“第 N 轮追问”）、澄清块、AI 思考过程（按轮折叠覆盖）、Markdown 回答（优先完整 assistant 消息，否则用已核验文档预览或流式回答）、失败诊断、本轮交付摘要与本轮进度 `<details>`，时间线缺失时仅对首轮回退任务快照；尾部续聊区展示阻塞/校验原因、上传中/附件错误/续聊失败/待确认，并复用 `Composer`（`ariaLabel="续聊输入区"`）；`task-details.tsx` 的 `TaskProgress` 改为按 `turn_timeline` 分组渲染每轮状态、失败与合并后进度（保留旧全局时间线回退），`ExecutionSummary` 保持原逻辑。任务创建与附件（`features/task-create/`）：新建 `input-attachments.ts`（上传错误码到“附件重名/数量超限/大小超限/类型不支持/已过期或不可用”等中文分类并带诊断编号、本地重名冲突时保留已成功附件、32 项上限、过期判断与大小/有效期描述）、`use-attachment-field.ts`（封装 `HostFiles.chooseAndUpload`、上传中/错误/移除）与 `attachment-list.tsx`（已添加附件列表、元数据、过期提示与移除按钮）；`task-intent.ts` 为 `TaskDraft` 增加 `inputRefs`、新增续聊草稿类型/`prepareContinuation`/`clearSentContinueDraft`/`clearSentDraft`、`runtimeLabel` 与仅依据 `AgentRunSummary` 的 `describeAgentLimits`（引擎、工具、审批、网络、中断、超时、必交清单），不伪造能力；`task-composer.tsx` 接入附件按钮/错误/上传中、动态必交清单、引擎限制与命令原因，并把 `useAttachmentField` 钩子移到 `!workspace` 早退之前以保持 Hooks 顺序（修复启动后工作空间定义切换时 hooks 数量变化）；`agent-picker.tsx` 为已发布 Agent 显示引擎徽标；`model-picker.tsx` 对不可用/冷却候选禁止选择（`aria-disabled`、原因与冷却文案、禁用样式）。右栏交付（`features/deliveries/delivery-panel.tsx`）：按 `turns` 渲染每轮交付物（`data-delivery-turn`/`data-delivery-item`），展示必交/可选、状态与 `reason_code`、产物大小/SHA-256/来源事件/执行/Agent 版本/可用性与有效期，保留安全预览/复制/另存（复用 `files.*`），新增“核验来源”按钮与 Modal 展示 `artifactProvenance` 来源链（任务/会话/轮次/执行/Agent 版本/上下文快照/输入引用/交付项/尝试/来源事件与消息/摘要/大小/可用性），并在 `allowed_actions` 含 `retry_delivery` 且存在 `last_attempt_id` 时提供“重新交付”入口（必填幂等键调用 `deliveries.retry`，不确定回执保留待核对并用同键重试原请求，成功后失效任务/列表/最近/交付/时间线查询）；保留旧 `items` 回退。左栏与状态（`task-list.tsx`/`task-details`/`app/workbench-status.tsx`/`app.tsx`）：任务行第二行展示 `第 N 轮（共 M 轮） · 状态`、排队与冷却原因（`data-queued`/`data-turn-count`），任务列表顶部显示“同空间 N 个任务排队中”（`data-queued-count`）；`workbench-status.tsx` 改为用 `useQueries` 对每个已发布 Agent 查询 `getAgentRunSummary({refresh:true})`（`agentStates`），刷新目录时按 `run-summary` queryKey 统一重取；`app.tsx` 仅当命令反馈 `executionId` 等于当前任务 `execution_id` 时展示，接入续聊提交并在成功后失效任务详情/交付/时间线/列表/最近查询，右栏 `TaskProgress` 传入 `client`；`ui/composer.tsx` 增加 `ariaLabel`/`className` 以便续聊复用同一输入控件。桌面 e2e 与冒烟脚本：`apps/desktop/src/main/{workbench-smoke,task-smoke,task-smoke-gateway,index}.ts` 与 `apps/desktop/smoke.mjs` 修复与新架构不一致的旧选择器/布局宽度/并发假设（侧栏菜单改名、CSS 宽度 64/220/292 与 1px 边框、允许亚像素对齐、点击文本诊断），网关桩支持多路 hold 与 `holding()`；新增桌面附件选择桩（smoke 下由 `taskSmokeFixture.queueUpload/chooseUploadFiles` 返回受控文件路径，不改变正式对话框路径）、多轮并发与同空间满额排队/取消（8 个新任务覆盖默认与自建空间并发、排队取消）、续聊与附件错误分类（类型不支持、重名、超 1MiB、成功上传、移除）、按轮预览/来源核验、待执行轮次禁止新轮、窄屏任务详情抽屉与焦点恢复、重启后三轮对话与按轮交付恢复；`smoke.mjs` 生成受控附件夹具并断言 `tasks.submit` 8、`tasks.continue` 2、三轮 `turn_inputs` 为 0/1/0。单测与契约/集成：新增 `tests/unit/workbench-multiturn.test.mjs`（9 项：续聊门禁/待确认、轮次状态、命令执行隔离、摘要、流式与进度按轮合并、续聊载荷与草稿清理、新建提交附件、引擎限制/必交清单、附件错误分类与合并）；`tests/fixtures/contracts/v1.json` 新增 `taskListPage` 样本；`tests/contracts/public.test.mjs` 增列表操作样本与可选 `turn_summaries` 兼容用例；`tests/integration/task-acceptance.test.mjs` 断言续聊后 `tasks.list`/`tasks.recent` 条目无 `turn_no` 且含两条 `turn_summaries`。未引入 AG-UI/A2UI/OpenUI，未做 Agent 管理中心/审批界面/任务搜索，Markdown 仍无原始 HTML、链接不可跳转，页面仅经 `PlatformClient`/`HostFiles` 访问平台；未修改 T01–T10 业务语义。 |
| 数据与仓储 | 未修改数据库结构与迁移：沿用 T01/T03/T07/T09 已有的 `turns`、`messages`、`turn_inputs`、`delivery_items`、`requests` 表；列表轮次摘要来自既有 `turns` 查询（按任务轮次投影），续聊轮次的输入引用由既有 `turn_inputs` 记录并校验；`pnpm db:generate` 输出 “No schema changes, nothing to migrate”，迁移数保持 10、业务表保持 30。 |
| 验证命令、结果与证据 | `pnpm check` 全绿：ESLint、依赖边界、`tsc -b`、构建（9/9 包）、单元 45/45、契约 38/38、集成 167/167（首次全量检查时 `codex-worker.test.mjs` 的 approval 子用例出现一次未改动代码的偶发断言失败，单独复跑与再次 `pnpm check` 均 167/167 通过）。`env -u ELECTRON_RUN_AS_NODE pnpm test:e2e:desktop` 退出码 0：基础 IPC/目录/任务/产物冒烟、工作台默认/紧凑/最小布局与键盘焦点、工作空间恢复/草稿/修订冲突、重启后离线预览、任务工作台提交/并发排队取消/断线重连/停止/来源/复制/另存/失败分类/模型限制/撤权恢复、续聊与附件上传（含类型不支持、重名、超大、移除）、按轮预览与来源核验、未结轮次禁止提交、窄屏任务详情抽屉与焦点恢复、重启后三轮对话与按轮交付恢复均通过。`pnpm api:export` 通过（5/5，无路由变化）。`pnpm db:generate` 无变更。 |
| 偏差、未验证项及后续处理 | 本机桌面冒烟配置只自动发布 Pi（仓库不自动发布 Codex），因此 Electron 桌面 e2e 未选择 Codex 引擎；Codex 的引擎名称/限制/必交清单展示由 `describeAgentLimits`/`runtimeLabel` 单测覆盖，Codex 后端闭环由 T10 集成测试覆盖，界面已按“仅展示已发布 Agent”通用实现。`deliveries.retry` 的手动“重新交付”入口已接入并带幂等键，但桌面冒烟缺少自然产生的 `transfer_failed` 场景，该按钮与待核对状态未在 Electron 中实际点击；T09 集成测试覆盖重传语义与幂等重放，`requests.lookup` 当前未映射 `deliveries.retry`，故回执不确定时通过同幂等键重发而非前置 lookup。`Unknown/NeedsAttention` 的待确认禁发由 `continuationGate` 单测覆盖，桌面 e2e 仅实机验证未结轮次（Running）禁发；旧停止提示隔离由 `commandForExecution` 单测覆盖，桌面 e2e 未构造“旧停止待核对后开始新轮”的状态。已修复桌面冒烟基线中已过期的旧断言（侧栏改名按钮选择器、CSS 宽度与亚像素对齐、v0.2.0 每空间 2 并发容量），这些属于测试夹具适配而非业务行为变化。 |


**2026-12-16 后续修正 · 输入区合并**：`TaskConversation` 在对话流尾部另建续聊 `Composer`，而 `WorkbenchLayout` 底部仍固定渲染新建任务 `TaskComposer`，打开任务时中栏同时出现两个输入框，续聊框还会随历史滚出视口。现抽出 `task-detail/task-continue-composer.tsx`，由 `app.tsx` 按「是否选中任务」在底部同一 `composer` 槽位切换：选中任务且详情可用时渲染续聊输入（沿用 `#task-continue`、`[data-continue-composer]` 等标记，只保留一个输入框并固定在底部）；选中任务但详情读取中或已撤权时不显示输入；未选中任务或点击工作空间「新建任务」后恢复新建任务输入。桌面冒烟同步在新建任务前点击「新建任务」切换模式，`pnpm check`（lint、边界、typecheck、构建、单元 45、契约 38、集成 167）与 `env -u ELECTRON_RUN_AS_NODE pnpm test:e2e:desktop` 全部通过。

**2026-12-16 后续修正 · 左栏任务行精简**：`TaskRow` 删除标题下方「第 x 轮（共 x 轮） · 状态」副标题行，仅保留任务标题与右侧状态圆点；状态文案仍由圆点 `aria-label`/`title` 提供，`data-turn-count` 保留给冒烟校验列表轮次刷新。桌面冒烟 `openTask` 与重启用例改按状态圆点 `aria-label` 判定阶段、按 `data-turn-count` 判定轮次。

**2026-12-16 后续修正 · 滚动条仅悬停显示**：三栏滚动条显示条件由 `:hover` / `:focus-within` 改为 `:hover` / `:has(:focus-visible)`。鼠标点击左栏任务后焦点仍留在左栏，`:focus-within` 会让左栏滚动条在鼠标移开后常驻；改为仅真正键盘焦点（`:focus-visible`）才显示，鼠标点击后焦点不再触发，三栏均只在鼠标悬停时出现滚动条。

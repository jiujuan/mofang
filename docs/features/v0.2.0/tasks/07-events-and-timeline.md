# V02-T07 执行事件、时间线与按轮投影

> 计划日期 2026-12-15 · 状态 已实现并验证 · [v0.2.0 实现任务计划](../00-Implementation-Plan.md) · [任务索引](../README.md)
>
> 前置任务为 [V02-T02](02-task-domain-and-continue.md)、[V02-T04](04-scheduler-and-concurrency.md)。
> 追踪需求 EV-001、EV-003、EV-004、EV-005、EV-006、EX-005、EX-010。对应 MVP-22、C11。

## 1. 任务目标

把事件与时间线升级为按轮展示：按会话回放、断线续传、缺口提示，右栏按轮显示澄清、进度与文件，详情按身份裁剪。

## 2. 背景与当前问题

v0.1 已有事件回放与 `assistant.*` 增量事件，但事件以单轮任务为中心，缺少轮次归属与按轮投影。v0.2.0 多轮需要按轮展示澄清、进度与文件，并保证重启后授权用户仍可查询（EV-003）。

## 3. 要实现的功能

- **事件模型**：事件带 `turn_id` 与轮次归属；两种引擎用相同字段呈现消息、工具、审批、文件、状态与错误（EV-001）。
- **回放与续传**：`sessions.events` 按会话游标回放；断线续传补齐保留期内事件，不可恢复缺口提示范围与最近可信状态（EV-005）；唯一编号、关联与序号（EV-003）。
- **时间线**：同会话顺序稳定、无重复显示、最终消息完整（EV-006）；按轮过滤与投影（澄清、进度、文件）。
- **详情**：错误、引擎摘要、产物与诊断编号按身份限制字段（EX-010）；状态按已记录事实呈现（EX-005）。

## 4. 不在本任务范围与功能边界约束

不引入 SSE 或渲染端 MessagePort，沿用 ADR-0003 的「提交后提示 + 立即读取 + 兜底轮询」；不做事件筛选（EV-007）与高频合并（EV-008）；不实现界面细节（T11 消费）；不据未知事件推断成功。

## 5. 实现步骤

主要落点为 `packages/contracts/src/public/events.ts`、`packages/platform-core/src/events/`（新增 event-repo 与 event-service）、`packages/storage/src/sqlite/schema/events.ts`、`packages/storage/src/sqlite/tasks-repo.ts`、`packages/platform-core/src/execution/execution-control.ts`、`packages/client/src/subscriptions/session-events.ts`、`tests/`。

1. 扩展事件类型与轮次关联，保持会话事件游标推进逻辑。
2. 实现按会话回放与按轮投影查询。
3. 实现缺口检测与提示（保留期 / replay floor）。
4. 实现按轮聚合的详情投影与字段裁剪。
5. 补充多轮事件顺序、去重、续传、缺口与重启回放测试。

## 6. 测试要求

- 多轮事件顺序稳定、无重复，按轮投影只包含该轮事件。
- 断线续传补齐保留期内事件；缺口提示范围与最近可信状态。
- 重启后授权用户仍可查询；不同引擎事件同构。
- 未知事件不推断成功；受限字段不对普通用户泄露。

## 7. 完成标准(DoD)

- [x] 事件带轮次归属，按会话回放与按轮投影可用。
- [x] 断线续传与缺口提示有自动化测试覆盖。
- [x] 详情按身份裁剪，重启后仍可查询。

## 8. 验收方式

```powershell
pnpm test:contracts
node --test tests/integration/execution-recovery.test.mjs
pnpm check
```

保留多轮回放、续传、缺口与投影的测试证据。

## 9. 实现记录

| 记录项 | 实施结果 |
|---|---|
| 实施日期、分支和提交 | 2026-12-15，`main`，基线提交 `586cc3c`（T06 提交）；按约定未自动提交。 |
| 实际修改与关键决策 | 契约（`packages/contracts/src/public/events.ts`）：`sessions.events` 输出增加可选 `replay_floor`（保留窗口最小可回放序号，兼容旧响应）；新增 `sessions.messages`（严格输入 `session_id`、可选 `turn_id`、`cursor`、`limit`，输出 `items`/`next_cursor`，消息含稳定 `message_id`、`session_id`、`task_id`、`turn_id`、`turn_no`、`role`、`sequence`、`content`、`created_at`）与 `tasks.timeline`（输入 `task_id`、可选 `turn_id`；输出按轮 `turn_id`/`turn_no`/`status`/`execution_id`/`execution_state`/`created_at`、完整 `messages`、`clarification`、`progress`、`files`、`errors`；`clarification` 仅在轮结果 `awaiting_input` 时携带 `{ awaiting_input: true, message_id, text }`；`files` 取 `delivery.updated`，`errors` 取 `runtime.failed`；`progress` 仅投影该轮非 `assistant.*` 规范事件）。领域模块（新增 `packages/platform-core/src/events/`）：`event-repo.ts` 定义会话事件/消息/轮次读取接口，`event-cursor.ts` 实现 `normalizeReplayFloor` 与 `planReplay`（未知/越界/跨会话游标不可恢复，返回缺口与可信快照；游标早于保留下限或首次打开且下限大于 1 时先给明确缺口区间再补齐保留期内事件；正常游标从 `sequence+1` 顺序续传），`event-service.ts` 实现 `replaySessionEvents`（按会话游标分页、缺失序号与未知事件类型/版本插入带最新任务快照的缺口帧、返回 `high_watermark`/`next_cursor`/`replay_floor`；未知事件不进入事件帧也不推断成功）、`listSessionMessages` 与 `taskTimeline`（按会话轮次聚合；公开事件全部经 `sessionEventSchema` 白名单解析，持久化 payload 的额外字段、`source_key` 与内部路径不对外暴露）。应用与执行：`execution-control.ts` 在正常结束证据首次被接收、写入回执与状态迁移的同一事务内把完整最终回复写入 `messages`（`role='assistant'`、`sequence=turn_no*2`、`onConflictDoNothing`），保证最终消息完整且重复报告不重复追加；`task-repo.ts` 扩展 `TasksRepo extends EventRepo` 并新增 `recordAssistantMessage`；`submit-task.ts` 将 `sessions.events` 委托事件服务并新增 `sessions.messages`、`tasks.timeline` 处理（校验任务/会话归属与空间所有权，跨主体按 `RESOURCE_NOT_FOUND` 拒绝）；`desktop-dispatch.ts` 注册两个只读查询；`packages/client`、桌面 bridge/preload/renderer 透传；`session-events.ts` 观察者处理缺口帧与保留期内后续事件：保留缺口事件后继续应用保留事件，缺口单帧时推进到快照可信游标避免重复请求同一缺口。 |
| 数据与仓储 | 不新增表与迁移（`sessions.replay_floor` 与 `events.turn_id` 外键已在既有迁移 0001/T01 中存在，业务表 29、迁移数保持 8）。`packages/storage/src/sqlite/tasks-repo.ts` 新增原始事件读取 `eventRecords`/`allEventRecords`、消息游标解析 `messageSequence`、按会话/轮过滤的 `sessionMessages`（联表 `turns` 返回 `taskId`/`turnNo`）、按任务读取轮次与首执行状态的 `timelineTurns`，以及 `recordAssistantMessage`（依赖 `messages` 既有 `(turn_id, role)` 唯一约束与 `(session_id, sequence)` 索引防重）；`TaskRecord.session` 暴露可选 `replayFloor`。`pnpm db:generate` 确认无待生成变更。 |
| 验证命令、结果与证据 | `pnpm build` 通过（9/9 包）。`pnpm test:contracts` 35/35 通过（`v1.json` 新增 `sessionMessages`/`taskTimeline` 样本；`public.test.mjs` 覆盖新样本与可选 `replay_floor`；`mvp.test.mjs` 覆盖两份查询的严格输入/输出、拒绝身份覆盖字段、消息角色/路径、澄清形状、文件项结构）。`pnpm test:unit` 36/36 通过（新增 `event-cursor.test.mjs` 2 项覆盖保留下限裁剪、未知游标不可恢复、保留窗口前导缺口与边界；新增 `session-events.test.mjs` 2 项覆盖缺口后继续应用保留事件、缺口单帧推进到可信快照游标）。`pnpm exec node --test tests/integration/execution-recovery.test.mjs` 14/14 通过：新增多轮用例验证两轮事件均带 `turn_id`/`task_id`/`session_id`、序号 1..N 稳定且分页无重复、`sessions.messages` 分页与 `cursor` 归属校验及按轮过滤、`tasks.timeline` 仅包含各自轮次事件/消息并支持 `turn_id` 过滤、删除中间事件产生精确缺口与最新可信快照、未知事件类型产生缺口而不改变 `Failed`/`execution_failed` 终态、保留下限 `replay_floor=3` 时首次回放与旧游标均给出缺口区间并补齐保留事件、持久化 payload 额外字段被裁剪不泄露。`pnpm exec node --test tests/integration/result-delivery.test.mjs` 通过：重启后 `sessions.messages` 与 `tasks.timeline` 返回完整最终 assistant 消息（含 BOM/换行原文）、按轮 `files` 含 verified 清单与 `artifact_ids`、非所有者/不存在任务被拒；另验证 `awaiting_input` 轮的 `clarification` 与最终消息一致。`pnpm exec node --test tests/integration/task-acceptance.test.mjs` 通过，新增跨主体访问 `tasks.timeline`/`sessions.messages` 返回 `RESOURCE_NOT_FOUND`。`pnpm test:integration` 118/118 通过；`pnpm check` 通过（lint、边界、typecheck、构建、单测 36、契约 35、集成 118）。 |
| 偏差、未验证项及后续处理 | 当前 v0.2.0 迭代的预置 Profile 与运行时尚未开放工具和审批，故未新增 `tool.*`/`approval.*` 事件类型：预置 Pi Profile 固定 `allowed_tools: []`、`approval_mode: 'none'`、`network: 'gateway_only'`（`packages/platform-core/src/agents/pi-preset.ts`），`model-policy.ts` 将 `approval_mode` 约束为字面量 `'none'`，Pi Worker 以 `--no-tools --no-extensions --no-mcp --no-skills` 隔离启动；v0.2.0 规划与 T05/T10 明确把工具绑定、Skill/MCP、Shell 与审批后置（V1.2 或 V1.0 后续批次），当前也无 `operations`/`approval_requests` 表与单次消费、执行前复核的审批服务，产品需求 §4.2 的工具与审批目标待后续落地。若提前添加无生产方的事件类型，只能靠伪造数据产生，且会绕过审批授权校验，违背“状态按已记录事实呈现”与未知事件不推断成功原则。事件信封字段保持引擎无关，待真实工具控制与审批服务接入后，再在统一信封上扩展 `tool.*`/`approval.*` 并补齐契约样本、双引擎同构与时间线投影测试。未新增 HTTP 路由，`sessions.messages`/`tasks.timeline` 仅接入桌面 IPC/客户端，Web 路由启用时再补 `api:export`。`tasks.timeline.progress` 不含 `assistant.*` 增量，实时输出仍通过 `sessions.events` 流式读取，历史以持久化完整消息为准。保留期仅按既有 `sessions.replay_floor` 计算缺口与续传，未实现自动事件裁剪/受限 payload 清理任务（需保留正式文件来源事件的清理策略归 T09/运维）；测试通过受控 SQL 设置 `replay_floor` 与注入未知事件模拟。澄清态投影已按 `awaiting_input` 与最终消息实现并测试，但当前 Pi 运行时尚未产生澄清证据，接入方需在后续引擎/交付流程写入该状态。详情按身份裁剪通过所有者限定查询与公开字段白名单实现，未引入独立审批人/运维核查视图（本地 v0.2.0 无对应角色）。未做界面与桌面 e2e，T11 消费新查询与时间线投影。 |

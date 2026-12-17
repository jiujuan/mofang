# V21-T02 失败任务重试入口与界面

> 计划日期 2026-12-16 · 状态 已实现（桌面冒烟未验证） · [v0.2.1 实现任务计划](../00-Implementation-Plan.md) · [任务索引](../README.md)
>
> 前置任务为 [V21-T01](01-same-turn-rerun.md)。追踪需求 WB-007。对应任务详情与按轮时间线的界面验收。

## 1. 任务目标

在任务详情提供失败重试入口：只对可重试轮次开放，明确展示失败原因与可能的外部效果，调用方确认后才发送命令，受理后由事件驱动刷新。

## 2. 背景与当前问题

v0.2.0 工作台已支持续聊、附件、按轮交付与停止 / 核查入口，但没有重跑按钮；`allowed_actions` 目前只有 `cancel` 与 `inspect` / `review`。用户看到失败轮次只能另开新一轮，无法把失败现场和重试结果放在同一轮对照。

## 3. 要实现的功能

- **入口**：`allowed_actions` 含 `retry` 时，在对应轮次显示重试按钮；按钮标注执行号与尝试号，禁用态说明原因（未结案、待确认、会话已关闭等）。
- **外部效果提示**：确认框说明会再次调用模型、可能产生新文件与用量，旧尝试仍保留；要求显式确认，不能一键静默重跑。
- **命令发送**：通过注入的 `PlatformClient` 调用 `tasks.retry`，携带当前 execution_id、turn_id 与修订号；同键重送只回查原操作，不生成第二个执行。
- **状态呈现**：202 只提示「已受理」；新尝试的执行号与尝试号由任务详情和按轮时间线显示，成功 / 失败以事件与交付清单为准；失败时提供查看诊断编号的入口。
- **产物展示**：按轮分别列出各尝试的交付，不覆盖旧版；当前尝试标记来源执行号，旧尝试仍可下载。

## 4. 不在本任务范围与功能边界约束

不做通用重试中心或批量重试；不对 Unknown / NeedsAttention 开放重试；不在页面直接访问 Node、Electron、数据库或执行进程；不把原始日志、用户正文与宿主路径放进确认文案。

## 5. 实现步骤

主要落点为 `packages/contracts/src/public/tasks.ts`、`packages/client/src/`、`apps/desktop/src/`（Preload 与分发注册）、`packages/react-app/src/features/task-detail/`、`tests/unit/`、`tests/integration/task-acceptance.test.mjs`。

1. 注册 `tasks.retry` 的公共客户端方法与桌面 IPC 白名单条目。
2. 在任务策略投影中输出 `retry` 标记与禁用原因，供界面统一判断。
3. 在轮次时间线增加重试按钮、确认对话框与受理提示，发送后保持选中任务不变。
4. 扩展按轮产物卡片显示尝试号与来源执行号。
5. 补单元与集成测试：按钮可见性、确认取消、同键重送、受理后状态刷新。

## 6. 测试要求

- 可重试终态显示入口，未结案 / 待确认 / 撤权状态不显示或禁用并说明原因。
- 取消确认不发送命令；确认后只发送一次；同键重送回查原操作。
- 202 后界面不提前标记成功；事件到达后显示新执行号与新尝试号。
- 旧尝试产物仍可下载且不指向新执行；新尝试产物标明来源。
- 桌面 IPC 白名单拒绝未注册的重试调用。

## 7. 完成标准(DoD)

- [x] 重试入口、确认提示与受理语义符合 WB-007。
- [x] 界面与契约标记一致，旧尝试产物未被覆盖。
- [ ] 单元、集成与桌面冒烟通过（单元与集成已通过；桌面冒烟在本环境无法完成，见 §9）。

## 8. 验收方式

```bash
node --test tests/unit/workbench-multiturn.test.mjs
node --test tests/integration/task-acceptance.test.mjs
pnpm check
pnpm test:e2e:desktop
```

## 9. 实现记录

| 记录项 | 实施结果 |
|---|---|
| 实施日期、分支和提交 | 2026-12-16，`main`，基线 `48b504e`；按约定未自动提交。 |
| 实际修改与关键决策 | 入口仅放在对话区对应轮次，右侧进度面板保持只读；复用 `Button`、`Modal` 与 `useId` 无障碍关联。`task-progress.ts` 补 `task.retried` 进度标题（含新尝试号），新增 `retryGate` 统一输出「可重试 / 禁用原因」：仅当 `task.allowed_actions` 含 `retry` 且轮次与执行号对应当前尝试时启用，未结案、`Unknown`/`NeedsAttention`、已交付、非当前轮或旧尝试、会话失效（`revoked`）分别给出原因；页面不自行裁决权限，宿主仍是唯一裁决方。新增纯状态机 `retry-flow.ts` 与 React 适配 `use-retry-task.ts`：打开确认不生成键也不发命令，取消不发命令；显式确认时生成独立幂等键与请求 ID，发送中内存锁防重复；202 仅提示「已受理」并失效任务详情、列表、交付与时间线查询，不改变选中任务、不提前标记成功；明确拒绝展示消息与诊断编号；回执不确定时保留原意图，先按原键 `lookupRequest({ operation: 'tasks.retry', idempotency_key })` 回查，已找到按受理处理且不重发，确认未找到才用同一键与新请求 ID 重送。新增 `retry-action.tsx` 展示按钮（`重试 · 第 N 次尝试 · 执行 E-…`）、确认框与受理/待核对/失败提示，确认文案只含轮次、尝试号与执行号，不含日志、用户正文或宿主路径。对话区轮次标题补充当前执行号与尝试号。交付面板按 `turns[].attempts[]` 分组渲染各尝试，标注「当前尝试 / 历史尝试」与来源执行号，旧尝试产物仍可预览、复制、另存与核验来源，重传请求绑定各自尝试的 `execution_id`。T01 已注册的 `retryTask` 公共客户端、Preload、桌面分发与 `host-rpc` 通道经核对无缺口，仅补桌面分发白名单拒绝路径测试。 |
| 契约与投影扩展 | 公共契约加法扩展：`deliveries.ts` 新增 `deliveryTurnAttemptSchema`，`deliveryTurnSchema` 增加可选 `attempt_no` 与 `attempts`，顶层 `DeliveryList` 与既有字段语义不变；`index.ts` 导出新类型。`deliveries-repo.deliveryTurns` 改为按 `turn_no, attempt_no` 返回全部尝试（原 T01「按最新尝试投影」描述由本任务扩展）；`result-delivery.listDeliveries` 按轮分组嵌套 `attempts`，旧尝试 `task_result` 由自身执行状态推导，`execution_id` 过滤可在全部尝试中选中旧尝试，同时 `turns` 仍保留完整尝试列表。旧 v1 样本 `transferFailed` / `delivered` 不改即可通过；新增 `deliveredWithAttempts` 正例与反例。`pnpm api:export` 未新增路由，`deliveries.list` 响应含新字段。 |
| 数据库与迁移 | 无新增迁移，复用 T01 的 `attempt_no`、`(turn_id, attempt_no)` 唯一约束与 `one_active_attempt` 索引。 |
| 验证命令、结果与证据 | `node --test tests/unit/workbench-multiturn.test.mjs` 15 项通过；`node --test tests/integration/task-acceptance.test.mjs` 26 项通过（含桌面分发拒绝未注册重试操作与缺失幂等键/伪造字段零写入、活跃 Agent 版本变化后同轮重试仍按任务固定绑定受理）；`node --test tests/integration/result-delivery.test.mjs` 18 项通过（含按轮同时保留旧/新尝试、旧执行号选中旧尝试、旧轮产物仍可下载且来源执行号不变）；`node --test tests/contracts/*.test.mjs` 41 项通过；`pnpm api:export` 通过；`pnpm lint`、`pnpm check:boundaries`、`pnpm typecheck` 通过。 |
| 偏差、未验证项及后续处理 | 联调修复：`retry-task` 原通过 `prepareActiveBinding` 校验当前活跃 Agent 版本，活跃版本变化后旧失败任务重试被误拒为 `VERSION_CHANGED`（“Agent 发布版本已更新，请刷新后重新选择。”）；改为使用任务固定 `spec.binding` 调用 `preparePinnedBinding`（与调度器一致），仅校验固定版本仍存在、绑定未变且模型路由当前可用，不因活跃版本变化拒绝或改路由，新增集成测试覆盖。本环境运行 `pnpm test:e2e:desktop` 在 150 秒内无输出并被终止，未完成 Electron 桌面冒烟，需在可启动 Electron 的环境补跑；另因本机已有 `pnpm dev` 进程占用平台宿主内置原生模块，构建复制阶段出现 `EPERM`，最终完整 `pnpm check` 未在本轮重跑，已分别运行上述单元/集成/契约测试与 `pnpm lint`、`pnpm check:boundaries`、`pnpm typecheck` 验证。会话关闭（V21-T05）已取消，不引入 `session_closed` 状态；需停止 AI 回答时由输入框主按钮触发 `tasks.cancel`，`retryGate` 不接入关闭态。`01-same-turn-rerun.md` §9 中 `deliveries-repo.deliveryTurns` 按最新尝试投影的旧描述已由本任务的 `attempts` 投影取代。 |

# V21-T01 同轮重跑执行与尝试约束

> 计划日期 2026-12-16 · 状态 已实现并验证 · [v0.2.1 实现任务计划](../00-Implementation-Plan.md) · [任务索引](../README.md)
>
> 无前置任务；基线为已验收的 v0.2.0（V02-T12）。追踪需求 EX-011、WB-007 执行约束。对应 MVP-23 与 C11 的回归。

## 1. 任务目标

让同一轮次在失败后可以创建新 Execution 重跑：任务 / 会话 / 轮次标识不变，尝试号递增，旧尝试的事件与产物保持不变，同时只有一个有效尝试。

## 2. 背景与当前问题

v0.2.0 已有 `attempt_no`、`(turn_id, attempt_no)` 唯一约束与按执行号隔离的停止 / 交付，但没有用户侧重跑命令；`task-policy.ts` 的 `allowed_actions` 只对可取消和未知状态给出 `cancel` / `inspect` / `review`。失败 / 超时 / 中断轮次目前只能开启新一轮续聊，不能在同一轮内重试，失败现场与新轮混在一起。

## 3. 要实现的功能

- **重跑命令**：新增 `tasks.retry`（严格输入：task_id、turn_id、execution_id、expected_revision、幂等键；可选原因），校验任务所有权、当前轮与失败状态后接受，返回 202 回执与新的 execution_id / attempt_no。
- **尝试约束**：仅 `Failed` / `TimedOut` / `Interrupted` / `Cancelled` 且已结案的执行可重跑；`Unknown` / `NeedsAttention` 与任何未结案执行拒绝；同一轮最多一个有效尝试，并发重跑用修订号与唯一约束拒绝。
- **上下文固定**：复用该轮已固定的 context v2 快照生成新执行；不重新装配历史，也不改写原快照；如引擎绑定需要新原生会话，按执行号新建绑定而不是复用旧线程。
- **隔离与来源**：新执行使用独立目录与执行号；旧尝试的事件、回执、候选文件、交付清单和诊断编号全部保留；新尝试的交付关联新 execution_id 与同一 turn_id。
- **幂等与恢复**：同键重送返回原回执，不创建新执行；回执丢失可按原键核对；重启恢复与迟到回执仍按执行代际隔离，旧回执不能影响新尝试。

## 4. 不在本任务范围与功能边界约束

不做界面入口与确认交互（T03）；不新建尝试实体、队列表或调度服务；不修改 FIFO 与三维名额语义；不做逻辑产物版本链（AR-005）；不重放未知状态，不按进程名批量终止；写事务内不调用模型或访问网关。

## 5. 实现步骤

主要落点为 `packages/contracts/src/public/tasks.ts` 与 `public/index.ts`、`packages/platform-core/src/tasks/task-policy.ts`、`packages/platform-core/src/application/`、`packages/platform-core/src/execution/`、`packages/storage/src/sqlite/tasks-repo.ts` 与迁移、`tests/integration/`、`tests/contracts/`。

1. 定义 `tasks.retry` 契约、错误码与 v1 样本正反例，明确 202 语义。
2. 在 task-policy 增加 `canRetry` / `retryBlocker`，与续聊的未结案判定分开。
3. 实现受理与事务内执行创建：核对当前轮与修订号、递增 attempt_no、固定原快照引用、分配独立执行目录；事务外交给现有调度器。
4. 扩展事件与时间线按 (turn_id, attempt_no) 投影，界面消费入口在 T03。
5. 补并发重跑、旧回执迟到、重启恢复与跨尝试产物隔离测试。

## 6. 测试要求

- 四种可重试终态各自创建新 Execution，task / session / turn 不变，attempt_no 递增且目录隔离。
- 未结案、Unknown、NeedsAttention、旧 execution_id 与过期修订号均拒绝且零写入。
- 同键重送返回原回执；两个并发重试只有一个成功；回执丢失可核对原结果。
- 旧尝试的文件、事件、来源与诊断编号不变化；新尝试交付不覆盖旧文件。
- 重启后迟到回执和旧停止请求都不影响新尝试。

## 7. 完成标准(DoD)

- [x] 重跑命令、尝试约束与幂等语义有契约和测试覆盖。
- [x] 新旧尝试的事件、文件与来源互相隔离，旧记录未被改写。
- [x] 公共契约、v1 样本、HTTP 路由导出与兼容用例同步更新。

## 8. 验收方式

```bash
node --test tests/integration/task-acceptance.test.mjs
node --test tests/integration/execution-recovery.test.mjs
node --test tests/integration/result-delivery.test.mjs
node --test tests/contracts/*.test.mjs
pnpm api:export
pnpm check
```

## 9. 实现记录

| 记录项 | 实施结果 |
|---|---|
| 实施日期、分支和提交 | 2026-12-16，`main`，基线 `6de65be`；按约定未自动提交。 |
| 实际修改与关键决策 | 公共契约新增 `tasks.retry`（严格输入 `task_id`、`turn_id`、`execution_id`、`expected_revision`、可选 `reason`；`POST /api/v1/tasks/:task_id/turns/:turn_id/retries`，202），回执强制 `attempt_no`，`TaskReceipt` / `TurnSummary` / 事件与时间线增加可选 `attempt_no`，新增 `task.retried` 事件与 `EXECUTION_NOT_RETRYABLE` 错误码；`requests.lookup` 支持 `tasks.retry`。`task-policy` 新增 `retryBlocker` / `canRetry` / `retryableExecutionStates`，仅 `Failed` / `TimedOut` / `Interrupted` / `Cancelled` 可重跑，`allowed_actions` 对可重跑状态返回 `retry`。受理按「tx1 查重放与目标校验 → 事务外 `probeActiveBinding` → tx2 复核并单事务写入」实现；先校验修订号再校验执行号，并发异键重跑由修订号 CAS 拒绝，同键并发共享一份回执。新执行复用原尝试的 spec / context / policy / environment 快照与交付清单（新行、内容与摘要不变），不重装配上下文；原生会话绑定按新执行号新建。HTTP 工厂默认注册重跑路由（宿主可注入会话解析与任务服务），平台错误码映射 400/401/403/404/409/422/500；client、Preload、桌面分发与 `host-rpc` 显式注册 `retryTask`。 |
| 数据库与迁移 | 新增 `0010_same_turn_retry.sql`（`pnpm db:generate` 生成后补 `STRICT`）：重建 `executions` 将 `execution_attempt` 由 `attempt_no = 1` 放宽为 `attempt_no >= 1` 并保留全部数据与外键；新增部分唯一索引 `one_active_attempt`（`turn_id` where 未结案状态）；`events` 增加 `attempt_no` 列（默认 1）。 |
| 仓储与投影 | `tasks-repo` 的主查询与 `turns` / `timelineTurns` 投影改为每轮最新尝试，`execution(executionId)` 仍可读取任意旧尝试（迟到回执需要）；`deliveries` 与 `deliveries-repo.deliveryTurns` 按最新尝试投影；新增 `retrySources` 与 `acceptRetry`；`change()` 的轮次投影限定当前尝试，旧尝试无法改写当前轮；事件写入携带 `attempt_no`。 |
| 验证命令、结果与证据 | `node --test tests/integration/task-acceptance.test.mjs` 24 项通过；`execution-recovery.test.mjs` 21 项通过；`result-delivery.test.mjs` 17 项通过；`tests/contracts/*.test.mjs` 40 项通过；`local-storage.test.mjs` 10 项通过（首次建库/升级、`attempt_no >= 1`、`one_active_attempt`、`(turn_id, attempt_no)` 唯一）；`pnpm api:export` 生成 OpenAPI 含 `/api/v1/tasks/{task_id}/turns/{turn_id}/retries`（operationId `tasks.retry`）与 `/health`；`pnpm check` 通过（lint、边界、typecheck、构建、单元/契约/集成）。 |
| 偏差、未验证项及后续处理 | 桌面端 `pnpm test:e2e:desktop` 在本环境运行超时未完成，未验证 Electron 冒烟；本次仅注册 IPC/预加载通道，未改界面入口与确认交互（V21-T02）。HTTP 层尚无会话登录，路由通过宿主注入 `resolveSession` / `retryTask` 使用，默认工厂未注入时返回 `CAPABILITY_REQUIRED` / `SESSION_EXPIRED`。`messages` 仍按轮唯一，重跑不新增用户消息，也不为失败尝试写 assistant 消息。`docs/architecture/06-API-Architecture.md` 操作表已补 `tasks.retry` 行，文中“首期不提供同任务重跑”的旧表述未改，留待文档统一修订。 |

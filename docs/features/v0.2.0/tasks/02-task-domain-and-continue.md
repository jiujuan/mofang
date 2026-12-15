# V02-T02 Task 领域模型、续聊受理与未结案约束

> 计划日期 2026-12-15 · 状态 已实现并验证 · [v0.2.0 实现任务计划](../00-Implementation-Plan.md) · [任务索引](../README.md)
>
> 前置任务为 [V02-T01](01-contracts-and-data-model.md)。
> 追踪需求 WB-008、EX-001、EX-003、EX-004、EX-006、EX-015。对应 MVP-21、MVP-22、C11。

## 1. 任务目标

补齐 Task 领域模型与规则，实现原任务续聊受理，落实「同一任务一轮未结案禁止启动下一轮」，并支持续聊的幂等与回执核对。

## 2. 背景与当前问题

Task 语义目前分散在 `TaskRecord`、`task-view`、SQL check 与契约 schema 中，缺少领域对象与策略文件。v0.2.0 需要按任务约束未结案轮次，并让续聊原子追加消息、轮次、执行快照与命令（ADR-0002）。

## 3. 要实现的功能

- **领域模型**：新增 `tasks/task.ts`，定义 Task 对象、状态 / 结果投影与自身行为。
- **领域规则**：新增 `tasks/task-policy.ts`，判定一轮是否未结案（`Queued`、`Preparing`、`Starting`、`Running`、`Interrupting`、`Recovering`、`Unknown`、`NeedsAttention`、`Finalizing` 视为未结案；终态可续聊），以及可续聊 / 可取消规则。
- **续聊受理**：新增 `application/continue-task.ts`，校验任务归属、空间、权限、版本与上一轮状态，在同一事务原子追加消息、轮次、执行、上下文快照、首事件与启动命令，写入受理记录与幂等键，返回原 task / session 与新 turn / execution 的回执。
- **共用受理**：抽取 `tasks.submit` 与 `tasks.continue` 的公共受理逻辑，不破坏 v0.1 行为；`requests.lookup` 支持续聊原意图核对。
- **待确认约束**：上一轮处于 `Unknown` / `NeedsAttention` 时拒绝新轮（EX-015）。

## 4. 不在本任务范围与功能边界约束

不做上下文内容装配（T03 提供）、不做调度领取（T04）、不做界面（T11）。不修改历史任务；不接受客户端伪造主体、空间或宿主路径；不在写事务内调用模型或访问网关。

## 5. 实现步骤

主要落点为 `packages/platform-core/src/tasks/{task,task-policy,task-repo,task-view}.ts`、`packages/platform-core/src/application/{continue-task,submit-task}.ts`、`packages/platform-core/src/index.ts`、`apps/platform-host/src/desktop-dispatch.ts`、`packages/client/src/`、`tests/unit/`、`tests/integration/`。

1. 抽出 Task 领域对象与策略函数，保持纯函数并可用可控时间与输入单测。
2. 实现续聊应用服务：先查原任务与归属，再比较规范化输入摘要与幂等键，随后校验上一轮状态与版本。
3. 与 T03 约定上下文装配依赖接口，本任务先用最小实现或注入占位，T03 完成后接入。
4. 接入 Host 操作分发与客户端，更新已启用操作清单。
5. 补充续聊幂等、丢回执、未结案拒绝、并发续聊与待确认拒绝测试。

## 6. 测试要求

- 两个并发不同续聊请求只有一个成功，会话内一次只受理一轮。
- 重放旧请求返回原轮；同键异义返回 `KEY_CONFLICT`；版本变化返回 `VERSION_CHANGED`。
- 上一轮 `Unknown` / `NeedsAttention` 时新轮被拒绝且无新执行。
- 跨主体、跨空间与失效权限被拒绝。

## 7. 完成标准(DoD)

- [x] `tasks/task.ts` 与 `task-policy.ts` 成为 Task 语义单一来源。
- [x] 续聊受理原子落库，重复请求不产生第二轮。
- [x] 未结案与待确认约束有自动化测试覆盖。

## 8. 验收方式

```powershell
pnpm test:contracts
node --test tests/integration/task-acceptance.test.mjs
pnpm check
```

保留并发续聊、幂等重放与未结案拒绝的测试证据。

## 9. 实现记录

| 记录项 | 实施结果 |
|---|---|
| 实施日期、分支和提交 | 2026-12-15，`main`，基线 `794c6f7`；按约定未自动提交。 |
| 实际修改与关键决策 | 新增 `tasks/task.ts`：`Task` 领域对象与 `taskOf`，统一回执投影、连接状态、执行到结果/引擎事实的映射与 `allowed_actions`；新增 `tasks/task-policy.ts`：未结案状态（`Queued`、`Preparing`、`Starting`、`Running`、`WaitingApproval`、`Interrupting`、`Recovering`、`Unknown`、`NeedsAttention`、`Finalizing`）、待确认状态（`Unknown`/`NeedsAttention`）、终态可续聊、`continuationBlocker`/`canContinue`、`canCancelBeforeSend`/`cancelDecision`。`task-view` 改为委托领域对象，SQLite 仓储经 `@mofang/platform-core/dependencies` 复用结果投影与未结案列表。新增 `application/continue-task.ts` 与共享 `application/task-acceptance.ts`（`forMember`、归属/空间校验、`taskSpec`、`contextFor`、`snapshotsFor`、`probeActiveBinding`），`submit-task.ts` 复用同一受理助手且保持 v0.1 行为。续聊先查重（返回原请求存储的原始回执，旧轮推进后仍返回原轮），再校验任务归属、`session_id`、`expected_turn_id`（不符返回 `REVISION_CONFLICT`）与上一轮状态（待确认返回 `TURN_AWAITING_CONFIRMATION`，其他未结案返回 `TURN_NOT_SETTLED`），随后以任务固定 Agent 版本调用活动绑定探测（发布新版本返回 `VERSION_CHANGED`）；同一短写事务写入请求/幂等键、新轮、用户消息、新执行、spec/context/policy/environment 四份快照、`task.accepted` 首事件与 pending `start` 命令，并递增任务修订号、重置投影为 `pending`、递增会话序号。新增 `mvpContinueTaskSchema`（消息 trim 后 1..8000，`input_refs`/`artifact_refs` 暂只允许空数组）；`requests.lookup` 与 Host 分发支持 `tasks.continue`；客户端、桌面桥允许清单、preload/renderer 与 Host RPC 探测预算同步接入。 |
| 数据与仓储 | `TasksRepo` 增加 `acceptTurn(AcceptedTurnGraph)`，以预期任务修订号与会话序号做条件更新，原子追加轮次、消息（用户消息序号 `turn_no * 2 - 1`，与 0003 迁移预留助手槽位一致）、执行、四份快照、首事件、启动命令并通知会话变更；`addTurn` 与 v0.1 行为保留。 |
| 验证命令、结果与证据 | `pnpm test:contracts` 32 项通过（含 `tasks.continue` 契约、`mvpContinueTaskSchema` 约束与 `requests.lookup` 续聊资源校验）。`node --test tests/integration/task-acceptance.test.mjs` 13 项通过，新增覆盖：续聊原子落库/回执与轮次摘要/`requests.lookup`/旧请求重放/同键异义 `KEY_CONFLICT`/旧视图 `REVISION_CONFLICT`/未结案 `TURN_NOT_SETTLED`；两个并发不同续聊仅一轮成功且会话内只多一轮；同键并发续聊返回同一回执；`Unknown`/`NeedsAttention` 拒绝且无新执行或启动命令；发布新版本返回 `VERSION_CHANGED` 且旧重放不探测；伪造字段、错误会话/任务/预期轮、跨主体、失效会话拒绝且无写入；命令写入失败整图回滚并可原键重试。新增 `tests/unit/task-domain.test.mjs` 5 项覆盖策略分类、取消决策、状态/结果/连接投影与 `Task` 回执。`pnpm check` 通过（lint、边界、typecheck、构建、单测 24、契约 32、集成 100）。 |
| 偏差、未验证项及后续处理 | 上下文装配按任务书先使用可注入的最小占位（`TaskContextAssembler` 默认写入空 `history_messages`/`input_refs`/`artifact_refs` 与 `local_session` 授权依据），待 T03 接入真实装配；未结案列表在任务书列出项外补入契约/数据库已存在的 `WaitingApproval`；续聊回执与视图的 `delivery_items` 仍读取任务级现有记录（按轮交付清单由 T09 迁移）；调度启动计划的 `goal`/`instructions` 仍取任务首轮字段，新轮消息的引擎上下文装配由 T03/T10 接入；未做界面与桌面端到端冒烟（T11 范围），未运行 `pnpm test:e2e:desktop`。 |

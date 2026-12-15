# V02-T01 首发/续聊契约、轮次数据模型与上下文快照 v2

> 计划日期 2026-12-15 · 状态 已实现并验证 · [v0.2.0 实现任务计划](../00-Implementation-Plan.md) · [任务索引](../README.md)
>
> 本任务可独立开始，无前置任务。
> 追踪需求 WB-008、EX-001、EX-003、EX-015、CT-001。对应 MVP-21、MVP-22、C11。

## 1. 任务目标

建立多轮会话的数据基础：区分首发与续聊契约，引入轮次、消息与每轮执行，升级上下文快照 schema，并把 v0.1 单轮任务无损迁移为首轮。

## 2. 背景与当前问题

v0.1 中 `tasks` 与 `executions` 一对一（`executions.task_id` 唯一），`sessions` 与 task 一对一，`taskContextSpecSchema.input_refs` 必须为空，`tasks.submit` 是唯一受理入口。多轮需要同一 task / session 下多轮执行、每轮独立上下文快照与历史消息，同时保留旧任务与文件标识。

## 3. 要实现的功能

- **公共契约**：新增续聊操作 `tasks.continue`（原 task / session 标识、预期上一轮、目标或补充指令、`input_refs`），任务详情与回执扩展当前轮与轮次摘要；`tasks.get` 返回各轮摘要；事件契约带轮次归属。
- **轮次数据模型**：`turns`（task_id、session_id、turn_no、status、创建时间等）、`messages`（session_id、turn_id、role、content、顺序）、`turn_inputs`（轮次与输入引用）；`executions` 关联 `turn_id`，去掉 task 一对一唯一约束，保留 `attempt_no` 语义。
- **上下文快照 v2**：`taskContextSpecSchema` 增加 `schema_version`、历史消息引用、`input_refs`、历史产物引用与授权依据；`snapshots` 支持每执行一份 `context`。
- **数据迁移**：新增迁移把既有单轮 task / session / execution 转为第 1 轮（`turn_no = 1`），保留 task_id、session_id、execution_id、artifact 标识与来源；重复执行幂等。
- **契约样本**：更新 `tests/fixtures/contracts/v1.json` 并保留旧 v1 样本兼容用例。

## 4. 不在本任务范围与功能边界约束

不实现上下文装配算法（T03）、不实现调度领取（T04）、不实现界面（T11）。已发布迁移只通过新增迁移修正；不接受客户端提供的主体、宿主路径或运行参数；不破坏 v0.1 的 `tasks.submit` 行为。

## 5. 实现步骤

主要落点为 `packages/contracts/src/public/tasks.ts`、`packages/contracts/src/internal/task-snapshots.ts`、`packages/contracts/src/public/executions.ts`、`packages/contracts/src/public/events.ts`、`packages/storage/src/sqlite/schema/{tasks,execution,events}.ts`、`packages/storage/src/sqlite/migrations/`、`packages/storage/src/sqlite/tasks-repo.ts`、`packages/platform-core/src/tasks/task-repo.ts`、`tests/contracts/`、`tests/integration/`。

1. 定义续聊与轮次契约，保持 `submitTaskSchema` 兼容；`tasks.continue` 沿用 operation 约定，`202` 仅表示已受理。
2. 新增 Drizzle schema 与迁移：`turns`、`messages`、`turn_inputs`，`executions` 增加 `turn_id` 并移除 task 唯一约束，`snapshots` 支持每执行 context；保留 `STRICT`、外键与索引。
3. 编写迁移回填：旧单轮转为第 1 轮，保留原 ID；补首轮用户消息与交付文本来源；验证迁移幂等与失败边界。
4. 更新仓储接口与 SQLite 实现：按 task / session 读写轮次、消息、按轮执行与快照；保持 `nextQueued` 等既有接口兼容。
5. 更新契约样本与正反例，运行 `pnpm api:export` 核对已启用路由。

## 6. 测试要求

- 契约：`tasks.continue` 正反例；旧 v1 样本兼容；context v2 schema 拒绝缺字段、未知字段与越界值。
- 迁移：用 v0.1 数据库样本升级后，原 task / session / execution / artifact 标识保持；重复迁移无重复行；外键与唯一约束生效。
- 幂等基础：同键同内容返回原记录，同键异义返回 `KEY_CONFLICT`。

## 7. 完成标准(DoD)

- [x] 续聊契约、轮次表与迁移完成，旧单轮数据成为首轮且标识不变。
- [x] 上下文快照 v2 schema 与样本通过，旧 v1 样本兼容。
- [x] 迁移幂等，外键、`STRICT` 与索引保留。

## 8. 验收方式

```powershell
pnpm db:generate
pnpm test:contracts
node --test tests/integration/local-storage.test.mjs
pnpm check
```

保留迁移前后行数、标识对照与契约样本结果。

## 9. 实现记录

| 记录项 | 实施结果 |
|---|---|
| 实施日期、分支和提交 | 2026-12-15，`main`，基线 `7203bfa`；按约定未自动提交。 |
| 实际修改与关键决策 | 公共契约新增 `tasks.continue`（`task_id`、`session_id`、`expected_turn_id`、`message`、`input_refs`、可选 `artifact_refs`）与 `POST /api/v1/tasks/:task_id/turns` 的 202 映射；回执增加可选 `turn_id`/`turn_no`，任务详情增加可选 `turn_summaries`，事件增加可选 `turn_id`，运行时均填充新字段而旧 v1 样本保持可读。`taskResultSchema` 与数据库 `tasks.result`/`turns.status` 增加 `awaiting_input`。上下文快照 v2 以严格对象定义 `schema_version: 2`、历史消息引用、`input_refs`、历史产物引用与授权依据，并与 v1 组成联合读取 schema；`tasks.submit` 写入 context v2（`schema_version=2`，`authorization.basis=local_session`）。 |
| 数据库与迁移 | 新增 `turns`、`messages`、`turn_inputs`；`executions` 增加非空 `turn_id` 及 `(turn_id,session_id,task_id)` 复合外键，移除 `task_id` 唯一约束，保留 `(turn_id,attempt_no)` 唯一与全局占用名额部分唯一索引；`events` 增加非空 `turn_id`。新增 `0003_turns_and_context_v2.sql` 重建 `tasks`/`executions`/`events` 并回填第 1 轮（`<task_id>-turn-1`）、首轮用户消息（`<turn_id>-user`，合并目标与补充说明）及 v1 context 的 `input_refs`；保留 task/session/execution/artifact 标识与交付来源。SQLite 事务内 `PRAGMA foreign_keys` 不生效，因此在 `openStorage` 迁移事务外关闭外键、结束后恢复并再次执行 `foreign_key_check`。迁移回填使用 `INSERT OR IGNORE` 与 `WHERE NOT EXISTS`，重复执行不产生重复行。 |
| 仓储与视图 | `TasksRepo` 增加 `addTurn`、`turns`、`messages` 与按 `turnId` 查询；`findOwned`/`findSession`/列表/调度查询继续投影最新轮（`max(turn_no)`），轮次状态随执行状态投影更新；`turnSummaries` 输出 `turn_id`、`turn_no`、`status`、`execution_id`、`created_at`。 |
| 验证命令、结果与证据 | `pnpm db:generate` 输出无待生成变更。`pnpm test:contracts` 31 项通过，覆盖 `tasks.continue` 正反例、旧 v1 样本兼容、轮次字段与 context v2 缺字段/未知字段/越界拒绝。`node --test tests/integration/local-storage.test.mjs` 9 项通过，覆盖 v0.1 库升级前后标识与来源对照、回填重放不重复、25 张表全部 `STRICT`、外键/唯一约束/索引生效、每执行一份 context 快照与轮次/消息读写。`pnpm check` 通过（lint、边界、typecheck、构建、单测 19、契约 31、集成 94）。`pnpm api:export` 生成的 OpenAPI 仅包含已显式注册的 `/health`。 |
| 偏差、未验证项及后续处理 | `turns.status` 与 `messages.content` 采用任务书命名（数据设计文档示例为 `turns.result`/`messages.body`），后续任务通过仓储映射访问；`turn_inputs.name_key`/`sha256` 暂可空且未建 `input_refs` 外键，待 T06 引入附件表后收紧。`tasks.continue` 本任务只落契约与仓储基础，未接入应用受理、`requests.lookup`、桌面分发与 HTTP 路由（T02 范围），因此续聊幂等受理测试延后；`tasks.submit` 同键同内容/异内容行为由现有受理集成测试覆盖。桌面/IPC 流程未改动，未运行 `pnpm test:e2e:desktop`。 |

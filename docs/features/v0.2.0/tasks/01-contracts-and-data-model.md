# V02-T01 首发/续聊契约、轮次数据模型与上下文快照 v2

> 计划日期 2026-12-15 · 状态 待开始 · [v0.2.0 实现任务计划](../00-Implementation-Plan.md) · [任务索引](../README.md)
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

- [ ] 续聊契约、轮次表与迁移完成，旧单轮数据成为首轮且标识不变。
- [ ] 上下文快照 v2 schema 与样本通过，旧 v1 样本兼容。
- [ ] 迁移幂等，外键、`STRICT` 与索引保留。

## 8. 验收方式

```powershell
pnpm db:generate
pnpm test:contracts
node --test tests/integration/local-storage.test.mjs
pnpm check
```

保留迁移前后行数、标识对照与契约样本结果。

## 9. 实现记录

待实施。完成后按实际结果填写实施日期、分支与提交、实际修改与关键决策、验证命令与结果、偏差与未验证项。

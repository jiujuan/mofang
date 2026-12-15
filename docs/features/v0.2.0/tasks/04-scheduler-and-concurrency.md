# V02-T04 调度器与系统/空间/引擎三维多名额并发

> 计划日期 2026-12-15 · 状态 已实现并验证 · [v0.2.0 实现任务计划](../00-Implementation-Plan.md) · [任务索引](../README.md)
>
> 前置任务为 [V02-T01](01-contracts-and-data-model.md)、[V02-T02](02-task-domain-and-continue.md)。
> 追踪需求 WS-003、WS-004、WS-006、WS-007、EX-012。对应 MVP-16。

## 1. 任务目标

把单槽 `task-queue.ts` 演进为 `execution/scheduler.ts` + `execution/lease.ts`，按系统、空间、引擎三维度原子领取多个名额，FIFO 排队，支持同空间至少两个任务实际并行与排队取消。

## 2. 背景与当前问题

现状 `executions` 用 `one_occupied_execution_slot` 唯一索引把并发限制为全局 1 个，`task-queue.ts` 只做单槽 `dispatchNext`。v0.1 已说明单 Host 暂用单槽索引替代多级租约表；v0.2.0 需要多名额（WS-007），且不建独立队列服务或队列表（路线图 §5.4）。

## 3. 要实现的功能

- **名额模型**：按系统、空间、引擎三维度占位（对齐数据设计 §5 的 `leases` + `slot_holds` + `occupied_slot`；单 Host 可先实现精简名额表或条件唯一索引，保持接口可迁移），替换单槽唯一索引。
- **FIFO 领取**：按 `accepted_at / created_at, id` 顺序领取，多槽下条件领取防双领；排队取消与释放后仅启动一次。
- **调度模块**：`scheduler.ts` 负责领取、复核权限 / 路由 / 代际与发送命令；`lease.ts` 负责名额占用、释放与异常回收。
- **执行隔离**：每执行独立目录隔离（WS-004，与运行时 / Worker 配合）。
- **等待状态**：冷却 / 限流排队保持 `Queued` 并显示等待原因，复用现有 `queue_wait`。

## 4. 不在本任务范围与功能边界约束

不引入独立队列服务、独立队列表或消息中间件；v0.2.0 不做动态优先级与组织配额（排序键可预留，不提前建表）；不改变 Worker 执行协议（T10 再扩）；不按进程名批量终止。

## 5. 实现步骤

主要落点为 `packages/platform-core/src/execution/{scheduler,lease,task-queue}.ts`、`packages/platform-core/src/execution/execution-control.ts`、`packages/storage/src/sqlite/schema/execution.ts`、`packages/storage/src/sqlite/tasks-repo.ts`、`packages/storage/src/sqlite/migrations/`、`tests/integration/`。

1. 新增迁移引入名额表或等价条件唯一索引，替换 `one_occupied_execution_slot`，保留 `execution_queue` 索引。
2. 实现名额领取（事务内条件插入 / 更新，防双领）、释放与异常回收；`Unknown` / `NeedsAttention` 保留名额。
3. 改造调度循环：多槽下按 FIFO 遍历可运行任务，保持发送意图持久化、代际与修订号校验。
4. 补充并发与取消竞争测试：同空间 A、B 同时运行；超限排队；取消排队任务零调用；释放后只启动一次。

## 6. 测试要求

- 默认与自建空间各两个任务实际重叠运行，停止互不影响（MVP-16 核心）。
- 同空间第三个任务排队；取消排队任务不产生模型调用；名额释放竞争只领取一次。
- `Unknown` / `NeedsAttention` 保留名额；不同引擎名额独立（为 T10 预留）。
- 冷却到期只放行尚未投递的任务。

## 7. 完成标准(DoD)

- [x] 单槽唯一索引被三维多名额机制替换，调度逻辑收敛到 `scheduler.ts` 与 `lease.ts`。
- [x] 同空间至少两个任务实际并行，超限排队与取消符合约束。
- [x] 无独立队列服务或队列表，排序键预留优先级扩展。

## 8. 验收方式

```powershell
pnpm build
node --test tests/integration/task-acceptance.test.mjs
node --test tests/integration/execution-recovery.test.mjs
pnpm check
```

保留并行重叠时间线、排队取消与名额竞争测试证据。

## 9. 实现记录

| 记录项 | 实施结果 |
|---|---|
| 实施日期、分支和提交 | 2026-12-15，`main`，基线 `accf108`（T03 提交）；按约定未自动提交。 |
| 实际修改与关键决策 | 调度逻辑拆分为 `packages/platform-core/src/execution/scheduler.ts`（`createScheduler`，FIFO 多槽领取、发送意图持久化、代际/修订/归属复核与 `preparePinnedBinding` 探测）、`lease.ts`（`acquireSlots`/`releaseSlots`/`renewSlots`/`reclaimOrphanedSlots` 与 `slotHoldingStates`）与 `lease-repo.ts`（名额类型、默认上限 `{ system: 4, workspace: 2, engine: 4 }`、租约 TTL 60 s 与 `SYSTEM_SCOPE_ID='local'`）；`task-queue.ts` 改为兼容导出，旧 `createTaskQueue` 等同 `createScheduler`。三维名额按数据设计 §5 用 `leases`（执行级租约，`one_live_lease` 保证单活）与 `slot_holds`（系统/空间/引擎三类占位，`occupied_slot` 唯一索引保证不双占）实现，删除 `one_occupied_execution_slot`。领取在调度器认领事务内一次完成：按 `created_at, id` 顺序扫描 `Queued` 且命令待投递的任务，若任一维度已满则跳过并继续扫描后续候选（无独立队列表、无独立队列服务），成功则以 `Preparing` 落库；探测绑定与最终发送在事务外复核后完成，失败按冷却回 `Queued`（复用 `queue_wait` 快照）或标 `Failed`。名额释放内聚在 `tasks.change`：`Preparing/Starting/Running/WaitingApproval/Interrupting/Recovering/Unknown/NeedsAttention` 持有名额，`Finalizing` 与终态自动释放；`execution-control.schedule` 对持有态续租、对不属于持有态执行的租约做 `reclaimOrphanedSlots` 回收，租约过期本身不自动释放或重启。`execution-control.ts` 从单执行改造为遍历 `tasks.occupied()` 的多执行协调：逐执行核对代际/修订、按需 `reconcile`/`requestStop`/发送中断命令、记录进度与结果均按 `execution_id` 定位；`result-delivery.finishPending` 改为遍历所有 `Finalizing` 执行逐个发布并结算。`tasks-repo.ts` 的 `occupied()` 改为按 `createdAt, id` 排序返回数组并新增 `execution(executionId)` 查询；`nextQueued` 去掉占用者条件，保留冷却过滤。引擎维度当前取任务绑定 `binding.runtime`（仅 `pi`，`codex` 预留 T10）。 |
| 数据与仓储 | 新增迁移 `0005_scheduler_slots.sql` 与 Drizzle 快照：删除 `one_occupied_execution_slot`；新建 `leases`（执行/Worker 外键、`epoch`、`claimed_at`/`heartbeat_at`/`expires_at`/`released_at`、约束 `lease_worker`/`lease_epoch`/`lease_times`/`lease_release`、唯一索引 `one_live_lease(execution_id) where released_at is null`、索引 `stale_leases(expires_at)`）与 `slot_holds`（租约外键、`scope_kind` 枚举 `system`/`workspace`/`engine`、`scope_id`、`slot_no`、`released_at`、主键 `(lease_id, scope_kind)`、唯一索引 `occupied_slot(scope_kind, scope_id, slot_no) where released_at is null`、约束 `slot_scope_kind`/`slot_scope_id`/`slot_no`）。生成的 SQL 缺少 `STRICT`，已手工补齐为 `STRICT` 表；业务表总数为 29、迁移 6 个，由存储集成测试校验。新增 `packages/storage/src/sqlite/leases-repo.ts` 实现 `LeasesRepo`（`acquire` 取各维度最小空闲槽、任一维满返回 `undefined`、冲突回滚；`current`/`holds`/`live`/`renew`/`release`），`storage/sqlite/index.ts` 注入事务上下文；`dependencies.ts` 的 `LocalTransaction` 增加 `leases` 并导出相关类型。 |
| 验证命令、结果与证据 | `pnpm build` 通过；`pnpm exec node --test tests/integration/execution-recovery.test.mjs tests/integration/task-acceptance.test.mjs` 27 项通过；`pnpm check` 通过（lint、边界、typecheck、构建、单测 32、契约 32、集成 108）。集成证据：`task-acceptance` 新增多槽用例覆盖默认/自建空间并发填充（A、B、E 默认空间 + C、D 自建空间并发调度，E 因空间上限排队）、`slot_holds` 实际占位（引擎 `pi` 1–4、系统 `local` 1–4、空间槽）、排队取消幂等与时间线（`Queued → Cancelled`）且不产生启动命令、释放一个名额后仅排队任务 F 被补位且总计 5 次发送无重复；新增引擎独立用例覆盖引擎上限 1 时 `pi` 与 `codex` 租约互不影响、第三任务领取失败、`Unknown`/`NeedsAttention` 保留名额、孤儿租约回收只在执行离开持有态后生效、释放幂等。`execution-recovery` 保留单槽上限（`{1,1,1}`）下的停止前持久化、重复证据与游标重放用例，新增同空间与自建空间四任务重叠运行、停止其一仅影响该任务（`Interrupting → Interrupted`，其余保持 `Running` 并可继续上报与正常结算）用例。`pnpm db:generate` 输出无待生成变更。 |
| 偏差、未验证项及后续处理 | 执行目录隔离（WS-004）经核查已由运行时为每次 Pi 运行创建私有 `mkdtemp` 工作目录实现，本任务未再改动。引擎维度目前仅 `pi` 实际参与，`codex` 名额模型与 T10 双引擎对齐后再启用。数据设计 §5 提到的 `instances`/`runtime_probes` 表不在本任务建立，T10 再引入。`Finalizing` 阶段即释放名额（结算发布不占槽），`Unknown`/`NeedsAttention` 按需求保留名额。冷却排队复用既有 `queue_wait` 快照，未新增等待原因字段。停止、超时、人工复核 API 仍归 T08；本任务只保证多执行下的协调、名额占用与释放语义。未运行桌面端到端冒烟与真实推理。 |

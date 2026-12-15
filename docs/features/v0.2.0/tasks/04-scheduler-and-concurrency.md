# V02-T04 调度器与系统/空间/引擎三维多名额并发

> 计划日期 2026-12-15 · 状态 待开始 · [v0.2.0 实现任务计划](../00-Implementation-Plan.md) · [任务索引](../README.md)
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

- [ ] 单槽唯一索引被三维多名额机制替换，调度逻辑收敛到 `scheduler.ts` 与 `lease.ts`。
- [ ] 同空间至少两个任务实际并行，超限排队与取消符合约束。
- [ ] 无独立队列服务或队列表，排序键预留优先级扩展。

## 8. 验收方式

```powershell
pnpm build
node --test tests/integration/task-acceptance.test.mjs
node --test tests/integration/execution-recovery.test.mjs
pnpm check
```

保留并行重叠时间线、排队取消与名额竞争测试证据。

## 9. 实现记录

待实施。完成后按实际结果填写实施日期、分支与提交、实际修改与关键决策、验证命令与结果、偏差与未验证项。

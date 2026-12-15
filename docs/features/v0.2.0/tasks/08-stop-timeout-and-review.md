# V02-T08 按执行号停止、超时与人工核查

> 计划日期 2026-12-15 · 状态 待开始 · [v0.2.0 实现任务计划](../00-Implementation-Plan.md) · [任务索引](../README.md)
>
> 前置任务为 [V02-T04](04-scheduler-and-concurrency.md)、[V02-T07](07-events-and-timeline.md)。
> 追踪需求 EX-008、EX-012、EX-013、EX-014。对应 MVP-16、C11。

## 1. 任务目标

停止、超时与人工核查按执行号隔离：停止绑定当前轮执行，旧停止请求不能停止新轮；排队取消先于投递；未知状态进入待确认并禁止重放。

## 2. 背景与当前问题

v0.1 已有单轮停止、超时与恢复机制；多轮后同一任务存在多个执行，旧停止请求、迟到回执与新轮竞争需要按执行号隔离（ADR-0002、EX-008）。

## 3. 要实现的功能

- **停止绑定**：停止请求绑定当前轮执行；重复请求返回原处理结果；旧请求不能停止新一轮。
- **取消竞争**：排队取消先于投递时禁止开跑；已投递时改为请求停止（EX-012）。
- **超时**：按固定时限发起停止，未证实终止时进入待确认并限制再次调度（EX-014）。
- **人工核查**：记录核查人、证据、处理结论与时间，禁止无依据标记成功（EX-013）。
- **竞态与恢复**：自然结束先被证实时按真实结果处理并注明停止未生效；崩溃 / 重启恢复与 `inspect` 核对扩展到多轮。

## 4. 不在本任务范围与功能边界约束

不做审批中心与跨进程审批续跑（AP-005 属 V1.1）；不做同轮重跑（EX-011 P1）；不按进程名批量终止；PID、超时或断连单独不足以证明终止。

## 5. 实现步骤

主要落点为 `packages/platform-core/src/execution/{execution-control,scheduler,lease}.ts`、`packages/platform-core/src/application/`（取消与核查）、`packages/contracts/src/public/tasks.ts`、`packages/storage/src/sqlite/tasks-repo.ts`、`packages/storage/src/sqlite/migrations/`、`tests/integration/execution-recovery.test.mjs`、`tests/integration/task-acceptance.test.mjs`。

1. 停止 / 取消命令绑定 `execution_id` 与修订号；新轮启动前校验上一轮已结案。
2. 实现超时计时与待确认状态迁移，保留名额与核查入口。
3. 实现人工核查操作与审计字段（核查人、证据、结论、时间）。
4. 补充竞态测试：旧停止请求对新轮无效；自然结束与停止同时发生；崩溃恢复与迟到回执。

## 6. 测试要求

- 旧停止请求不能停止新一轮执行。
- 排队取消零调用；已投递取消转为停止并等待可信证据。
- 超时未证实终止进入待确认并限制再次调度。
- 自然结束先被证实时按真实结果处理并注明停止未生效。
- 核查记录完整，无依据不能标记成功。

## 7. 完成标准(DoD)

- [ ] 停止、超时与核查按执行号隔离，旧请求不影响新轮。
- [ ] 未知状态保留核查入口与名额，禁止重放。
- [ ] 竞态与恢复场景有自动化测试覆盖。

## 8. 验收方式

```powershell
pnpm build
node --test tests/integration/execution-recovery.test.mjs
node --test tests/integration/task-acceptance.test.mjs
pnpm check
```

保留停止竞态、超时待确认与核查记录的测试证据。

## 9. 实现记录

待实施。完成后按实际结果填写实施日期、分支与提交、实际修改与关键决策、验证命令与结果、偏差与未验证项。

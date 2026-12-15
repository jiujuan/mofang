# V02-T07 执行事件、时间线与按轮投影

> 计划日期 2026-12-15 · 状态 待开始 · [v0.2.0 实现任务计划](../00-Implementation-Plan.md) · [任务索引](../README.md)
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

- [ ] 事件带轮次归属，按会话回放与按轮投影可用。
- [ ] 断线续传与缺口提示有自动化测试覆盖。
- [ ] 详情按身份裁剪，重启后仍可查询。

## 8. 验收方式

```powershell
pnpm test:contracts
node --test tests/integration/execution-recovery.test.mjs
pnpm check
```

保留多轮回放、续传、缺口与投影的测试证据。

## 9. 实现记录

待实施。完成后按实际结果填写实施日期、分支与提交、实际修改与关键决策、验证命令与结果、偏差与未验证项。

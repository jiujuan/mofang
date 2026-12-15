# V02-T02 Task 领域模型、续聊受理与未结案约束

> 计划日期 2026-12-15 · 状态 待开始 · [v0.2.0 实现任务计划](../00-Implementation-Plan.md) · [任务索引](../README.md)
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

- [ ] `tasks/task.ts` 与 `task-policy.ts` 成为 Task 语义单一来源。
- [ ] 续聊受理原子落库，重复请求不产生第二轮。
- [ ] 未结案与待确认约束有自动化测试覆盖。

## 8. 验收方式

```powershell
pnpm test:contracts
node --test tests/integration/task-acceptance.test.mjs
pnpm check
```

保留并发续聊、幂等重放与未结案拒绝的测试证据。

## 9. 实现记录

待实施。完成后按实际结果填写实施日期、分支与提交、实际修改与关键决策、验证命令与结果、偏差与未验证项。

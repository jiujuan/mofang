# V211-T07 serial 串行副本策略

> 计划日期 2026-12-19 · 2026-12-21 重构后校准 · P4 · 状态 待实施 · [v0.2.1.1 实现任务计划](../00-Implementation-Plan.md) · [任务索引](../README.md)
>
> 前置 V211-T02、V211-T04、V211-T05。方案依据：[R2 §2.2、§6.4、§6.6](../../../architecture/09-Workspace-Directory-and-Execution-Isolation.md)。

## 1. 任务目标

提供同一物理目录一次只执行一轮的可选策略。继续复用任务副本、每轮隔离、确认回写和恢复机制。

## 2. 背景与当前问题

- 默认 `parallel` 保留同空间两任务并发。不同空间可能绑定同一物理目录并采用不同策略。
- T01 迁移 0014 已给 `slot_holds.scope_kind` 加入 `'directory'`，策略枚举在 T02 收敛为 `parallel | serial`；但调度、租约与恢复逻辑仍只认空间/引擎槽位，尚无物理目录独占判定与 `directory_busy` 投影。

## 3. 要实现的功能

- **调度**。按设备和目录物理身份登记全部活跃轮次。派发时读取当前策略，并原子申请系统、空间、引擎及目录执行槽位。`parallel` 可共享，`serial` 独占；混用时双方均遵守独占。未获得槽位保持 `Queued`，展示 `directory_busy`。
- **恢复**。已运行轮次在该轮结算前保留槽位。超时或失联后先确认执行状态，等待旧写入者退出或受到强制隔离后再释放。回写锁按 T05 独立持有与恢复。
- **界面**。设置页说明 `serial` 的排队范围和确认回写行为，开放 `workspaces.setIsolationPolicy` 的 `serial` 选项（经 T02 用例与 T03 设置界面）；排队可取消，默认策略仍为 `parallel`。`directory_busy` 进入契约错误、任务视图、排队原因与 `lib/status-presentation.ts`、`lib/command-error.ts` 文案。

## 4. 功能边界

首期只提供串行副本。直写及一键撤销需要另行验证全写入拦截、原内容恢复与外部修改识别后评审。

## 5. 实现步骤

1. 扩展 `packages/platform-core/src/execution/scheduler.ts`、`lease.ts`，并同步 `execution/reconciliation.ts`（失联、关闭释放）、`execution/transition.ts` 与 `execution/state-machine.ts` 的占用状态集合；存储侧修改 `packages/storage/src/sqlite/leases-repo.ts`、`executions-repo.ts`，复用 0014 已有 `slot_holds.scope_kind='directory'`，不新建表。
2. 接入策略设置与排队原因 `directory_busy`：契约（`errors.ts`、任务视图）、`platform-core` 视图投影、前端 `lib/status-presentation.ts` 文案与 T03 设置界面；操作登记仍走 `handlers.ts` 处理器表。
3. 复用 T04、T05 的副本与回写流程，验证混用、取消、重连和失联后的占用恢复。

## 6. 测试要求

- 测试两个空间绑定同一物理目录、不同策略混用、队列与取消、同时领取失败不泄漏槽位。
- 已有并行场景仍能同时运行两个任务；串行只放行一轮，失联或关闭后在执行核实前保持占用。
- `serial` 的正常变更仍等用户确认，外部手改目标按 T05 判冲突；`directory_busy` 文案与错误码契约正反例。

## 7. 完成标准（DoD）

- [ ] 调度和 UI 测试通过，包括跨空间和混合策略。
- [ ] 串行确认回写与独立恢复通过 Desktop 验证。

## 8. 验收方式

```bash
pnpm check
pnpm test:e2e:desktop
```

## 9. 实现记录

| 记录项 | 实施结果 |
|---|---|
| 实施日期、分支和提交 | 待实施。 |
| 实际修改与关键决策 | 待实施。 |
| 数据库与迁移 | 待实施（复用 0014 的 `directory` 槽位，无新表）。 |
| Provider 与调度 | 待实施。 |
| 验证命令、结果与证据 | 待实施。 |
| 偏差、未验证项及后续处理 | 待实施。 |

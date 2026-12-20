# V211-T04 任务副本与 staging 执行隔离

> 计划日期 2026-12-19 · 2026-12-21 重构后校准 · P2 · 状态 待实施 · [v0.2.1.1 实现任务计划](../00-Implementation-Plan.md) · [任务索引](../README.md)
>
> 前置 V211-T01、V211-T02。方案依据：[R2 §2.2、§4.2、§6.1、§6.3、§6.5](../../../architecture/09-Workspace-Directory-and-Execution-Isolation.md)。

## 1. 任务目标

在默认 `parallel` 下复用每任务的 staging 副本，同时为每轮单独准备临时目录、只读输入和候选输出。

## 2. 背景与当前问题

- 当前运行时为每轮建立临时根。Codex 以 `read-only` 启动，Pi 保留 `--no-tools`。任务副本的可访问范围需要单独实施和验证。
- 架构重构后：适配器在 `packages/runtime/src/adapters/codex/codex-execution.ts`、`adapters/pi-rpc/pi-execution.ts`，共用 `adapters/contract.ts` 与 `engine-process.ts`；Worker 装配在 `apps/worker/src/compose.ts`，由 `start-worker.ts` 传入选项；`execution-control.ts` 已收敛为门面，执行逻辑分在 `evidence-ingestion.ts`、`tool-approval.ts`、`reconciliation.ts`；`runtime/src/workspace/` 尚不存在。
- AR-T13 以「Worker 无读者」为由删除了 `startPlanSchema.workspace` 及样本；T01 实施记录中的该字段描述已失效（见 T01 §9.1）。

## 3. 要实现的功能

- **副本**。实现 `ExecutionWorkspaceProvider` 的准备、轮前基线、轮次封存、恢复、重建和清理。平台在私有位置幂等播种，使用 reflink 或普通复制，落实文件/容量上限及忽略规则，排除共享硬链接、越界链接和禁止项。派发前复核 T02 的绑定和授权。
- **每轮隔离**。`cwd` 使用任务副本，`HOME`、`TEMP`、配置、只读输入及候选输出分轮分配。正式交付只扫描本轮候选输出，按原链路保存。使用可信工作区计划，实际 I/O 和子进程都受根目录、路径及权限约束。
- **内部计划**。恢复 `startPlanSchema.workspace`（`mode`、`work_root`、`execution_root`、`inputs_root`、`output_root`、`access_mode`），并在 `runner/runtime-worker.ts` 接入真实消费者，同步契约样本与往返测试；旧计划继续使用原有每轮独立目录。
- **双引擎启用**。Codex 通过已验证的沙箱限制工作副本及本轮获准位置；Pi 只开放可在执行前复核并在 I/O 时约束的受控写入。验证通过前分别维持只读或禁用原生工具。不可用组合在 `preparation` 拒绝要求编辑的任务，并保留诊断码（不新增 `workspace` 失败阶段，T02 已移除该枚举）。审批、网络及凭证策略继续适用。
- **收尾**。确认写入者退出后正常轮封存不可变数据交给 T05；失败、取消、超时或中断恢复轮前基线。状态不明时保留副本并阻止续聊、回写与清理。按保留期清理已结清任务和平台自有运行目录。

## 4. 功能边界

由 T05 实现回写状态机，由 T06 接入 Git worktree，由 T07 接入目录调度策略。P2 发布包含 T04 和 T05，文件写入仅对通过真实引擎验证的组合启用。文件播种、清理与封存 I/O 不进入 `platform-core`，且都在数据库写事务之外执行。

## 5. 实现步骤

1. 端口与仓储：在 `packages/platform-core/src/execution/` 声明 `ExecutionWorkspaceProvider` 端口与任务副本/轮次目录仓储接口；存储实现放 `packages/storage/src/sqlite/` 独立 `*-repo.ts`（按表拆分）并加入 `dependencies.ts` 的 `LocalTransaction` 与 `sqlite/index.ts` 装配。
2. 运行时：新建 `packages/runtime/src/workspace/staging.ts` 实现复制、上限、忽略规则与清理；文件 I/O 辅助放 `packages/storage/src/files/`。适配改动落在 `adapters/codex/codex-execution.ts`、`adapters/pi-rpc/pi-execution.ts`，共用 `adapters/contract.ts` 与 `engine-process.ts`；Worker 在 `apps/worker/src/compose.ts` 装配。
3. 调度与状态：接入 `execution/scheduler.ts`、`execution/reconciliation.ts`、`execution/transition.ts`、`execution/state-machine.ts`；新职责不进 47 行的 `execution-control.ts` 门面，按现有拆分放到 `evidence-ingestion.ts`、`tool-approval.ts`、`reconciliation.ts`。
4. 恢复内部计划：在 `packages/contracts/src/internal/worker.ts` 恢复 `workspace` 字段，`runner/runtime-worker.ts` 消费，补齐 `tests/fixtures/contracts/v1.json` 样本与 `tests/contracts/worker.test.mjs` 正反例。
5. 接入每轮基线、封存、恢复与交付输出隔离；诊断码经 `kernel/errors.ts` 与诊断投影落到任务结果。

## 6. 测试要求

- 在两个任务并发和同任务连续两轮时验证副本复用、附件只读、临时区与候选输出独立，以及原目录和其他任务内容不受修改。
- 使用真实 Codex/Pi 核对 `WS-004`、`MVP-17` 和子进程范围；测试替身用于补故障覆盖。
- 覆盖播种上限、越界拒绝、无法约束的引擎组合、失败恢复、状态不明和幂等清理；内部新旧工作区计划往返与脱敏。
- 集成测试统一用 `createHostFixture` 建临时库与目录；真实引擎依赖缺失时按设计跳过并在 §9 记录。

## 7. 完成标准（DoD）

- [ ] staging、调度接入和每轮目录通过验证。
- [ ] 已启用 OS/引擎组合有隔离证据和明确的编辑能力状态。

## 8. 验收方式

```bash
pnpm check
pnpm test:e2e:desktop
```

另记录真实引擎、系统及适配器版本、只读/写入能力和验证结果。

## 9. 实现记录

| 记录项 | 实施结果 |
|---|---|
| 实施日期、分支和提交 | 待实施。 |
| 实际修改与关键决策 | 待实施。 |
| 数据库与迁移 | 待实施。 |
| Provider 与运行时 | 待实施。 |
| 内部计划与契约 | 待实施（`startPlanSchema.workspace` 恢复及 `runtime-worker.ts` 消费）。 |
| 验证命令、结果与证据 | 待实施。 |
| 偏差、未验证项及后续处理 | 待实施。 |

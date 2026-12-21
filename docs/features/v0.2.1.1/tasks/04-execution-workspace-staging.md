# V211-T04 任务副本与 staging 执行隔离

> 计划日期 2026-12-19 · 2026-12-21 重构后校准 · P2 · 状态 已实施（2026-12-21） · [v0.2.1.1 实现任务计划](../00-Implementation-Plan.md) · [任务索引](../README.md)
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

- [x] staging、调度接入和每轮目录通过验证。
- [x] 已启用 OS/引擎组合有隔离证据和明确的编辑能力状态。

## 8. 验收方式

```bash
pnpm check
pnpm test:e2e:desktop
```

另记录真实引擎、系统及适配器版本、只读/写入能力和验证结果。

## 9. 实现记录

| 记录项 | 实施结果 |
|---|---|
| 实施日期、分支和提交 | 2026-12-21，分支 `feat/workspace-directory`，实现提交 `c7353df`（基线 `9e41255`）。 |
| 实际修改与关键决策 | ① 端口与仓储：`packages/platform-core/src/execution/workspace-provider.ts` 声明 `ExecutionWorkspaceProvider`（`provision`/`rebuild`/`prepareTurn`/`sealTurn`/`restoreTurn`/`cleanup`/`pruneOrphans`）、失败码 `workspaceFailureCodes` 与 `workspaceErrorCode`；新增 `execution/turn-workspace-repo.ts`（按执行记录每轮目录）并加入 `dependencies.ts` 的 `LocalTransaction`；`application/workspace-dispatch.ts` 的 `createWorkspaceBindingCheck` 在播种前复核 T02 固定绑定与当前指针版本（缺失固定绑定报 `WORKSPACE_PROVISION_FAILED`，指针版本不符报 `DIRECTORY_UNAVAILABLE`）；`ContextRepo.inputObjects` 与 `TurnRepo.turnInputs` 收集本轮附件对象。② 调度：`scheduler.ts` 仅在任务最新轮次工作区已结清（`sealed`/`restored`/`cleaned`）时认领；预检事务内复核授权与目录绑定、按工具策略规则（`workspace_write`/`shell_command`）判定 `requiresWorkspaceWrite` 并收集 `WorkspaceInputFile`；播种、重建与轮前准备都在数据库写事务之外执行；需要写入但 `workspaceWriteEnabled` 未开启时在 `preparation` 以 `WORKSPACE_EDIT_UNSUPPORTED` 失败，不新增失败阶段；最终事务写入 `turn_workspaces` 行（`prepared`）并将含 `plan.workspace` 的启动命令入队，事务失败时尽力恢复副本。③ 收尾与对账：`evidence-ingestion.ts` 在 `Finalizing` 封存、`Failed`/`Interrupted`/`TimedOut` 恢复、`Unknown`/不确定/断连标记 `unknown`；封存与恢复的文件 I/O 在事务外执行，且仅当状态仍为 `prepared` 时落库（`unknown` 的 `settledAt` 留空），`settle()` 由对账等待；`reconciliation.ts` 清理已结清且超过 `workspaceRetentionMs`（默认 7 天）的任务副本、最多每 60 秒调用一次 `pruneOrphans`；`unknown` 状态阻止续聊与重试（`TURN_AWAITING_CONFIRMATION`）并跳过保留期清理。④ 错误与诊断：公开错误新增 `WORKSPACE_LIMIT_EXCEEDED`、`WORKSPACE_PATH_REJECTED`、`WORKSPACE_EDIT_UNSUPPORTED`（422）与 `WORKSPACE_PROVISION_FAILED`（500），同步加入 `runtimeDiagnosticCodes`，其中 `WORKSPACE_PROVISION_FAILED` 记为可重试。 |
| 数据库与迁移 | 迁移 `0017_execution_turn_workspaces.sql` 由 `pnpm db:generate` 生成，手工在 `CREATE TABLE turn_workspaces` 补 `STRICT` 以通过既有「所有表均为 STRICT」测试；`turn_workspaces` 以 `execution_id` 为主键记录 `task_id`、`baseline_ref`、四个根路径、`access_mode`、状态（`preparing`/`prepared`/`sealed`/`restored`/`failed`/`unknown`/`cleaned`）、`sealed_ref`、`sealed_digest`、`error_code` 及创建/更新/结清/清理时间与 CHECK 约束；Drizzle 表定义在 `packages/storage/src/sqlite/schema/execution.ts`，仓储 `turn-workspace-repo.ts` 在 `sqlite/index.ts` 装配；`task-workspaces` 增加 `list()`，`turns-repo` 增加 `turnInputs`，`context-repo` 增加 `inputObjects`。 |
| Provider 与运行时 | `packages/storage/src/files/workspace-staging.ts` 的 `createNodeWorkspaceStagingProvider` 在数据目录 `workspaces/` 下按 `tasks/<taskId>/{copy, baselines/<ref>, turns/<executionId>/{execution/{home,temp,config}, inputs, output}, sealed/<executionId>}` 组织：私有播种用临时目录复制后原子改名并写归属标记，幂等；复制优先 `COPYFILE_FICLONE`，不支持时回退 `COPYFILE_EXCL`；落实 `.mofangignore` 与默认忽略目录/文件、凭证与环境文件、禁止名与保留设备名，符号链接/特殊文件/越界路径报 `WORKSPACE_PATH_REJECTED`，共享硬链接跳过，`maxFiles` 10,000 / `maxBytes` 512MiB 超限报 `WORKSPACE_LIMIT_EXCEEDED`；输入以只读模式写入并按序号去重命名；封存输出 `manifest.json`（`schema_version: 1`，`added`/`modified`/`deleted` 汇总与 blob 存储）供 T05 消费，按既有清单幂等；恢复从轮前基线重新复制；清理幂等并按 `mtime` 截止时间清理孤立目录。`packages/runtime/src/workspace/staging.ts` 的 `checkWorkspacePlan` 校验 `staging` 模式、路径为绝对路径且不超过 4096 字符、不含 NUL、四个根互不嵌套且为非符号链接目录；`workspaceWriteSupported` 对 Pi 与 Codex 均返回 `false`（只读）；`runtime-worker.ts` 在打开适配器前校验计划，失败时合成 `not_started` 证据与对应诊断码；适配器让 Pi 以 `work_root` 为 `cwd`、保持 `--no-tools`、`HOME`/`TEMP`/配置在 `execution_root` 内，Codex 在 `execution_root` 下启动 app server 并在 `thread/start` 使用 `cwd: work_root`、`sandbox: read-only`、`approvalPolicy: never`；不含 `workspace` 的旧计划继续使用原有每轮临时根。 |
| 内部计划与契约 | `packages/contracts/src/internal/worker.ts` 恢复可选 `startPlanSchema.workspace`（`mode: staging|worktree`、`work_root`、`execution_root`、`inputs_root`、`output_root`、`access_mode: read_only|workspace_write`，路径 1–4096 字符且禁 NUL），仅限内部通道、不进入公开 DTO、事件或诊断；`runtimeEvidenceSchema` 的 `not_started` 枚举增加 `workspace_path_rejected`、`workspace_edit_unsupported`；`tests/fixtures/contracts/v1.json` 增加 `workerStartWorkspace` 样本；`tests/contracts/worker.test.mjs` 与 `tests/contracts/workspaces-directory.test.mjs` 覆盖往返、非法路径/模式反例、缺省旧计划兼容与公开 DTO 路径脱敏。 |
| 验证命令、结果与证据 | `pnpm check` 全绿：engines、lint、boundaries（285 源文件、0 豁免）、typecheck、构建通过，单元 156、契约 70、集成 284 项全部通过。新增用例：`tests/unit/workspace-staging.test.mjs`（计划校验正反例；Worker 在打开适配器前以合成 `not_started` 拒绝不可用计划）；`tests/integration/workspace-staging.test.mjs`（播种与忽略规则、幂等重建、上限、链接/特殊项拒绝、每轮只读输入与去重、封存汇总、幂等封存与恢复、下一轮根独立、幂等清理与孤立目录清理）；`tests/integration/execution-workspace-staging.test.mjs`（经 `createHostFixture` 的完整派发与正常轮封存、失败/中断恢复与重试复用副本、状态不明阻断续聊/重试/清理、保留期清理后重试重建、写入策略在 `preparation` 拒绝、派发前绑定复核）；`tests/integration/workspace-engines.test.mjs`（测试替身核对 Pi/Codex 启动参数与 `cwd`、`HOME`/`TEMP` 与只读设置，以及真实引擎运行）。真实引擎与环境：Windows 10.0.26300.9974、Node v22.23.4、Pi 1.10.0、Codex 0.171.0；真实 Pi 完成两任务 staging 只读运行（`outcome: normal`、`--no-tools`、网关 `hasTools: false`、启动父目录为本轮 `execution_root`、`cwd` 为任务副本、临时目录清理、副本未被修改）；真实 Codex 在轮次 `execution_root` 下启动 app server，`thread/start` 以任务副本为 `cwd`、`sandbox: read-only`、`approvalPolicy: never` 成功返回线程，副本未被修改。编辑能力状态：Pi 与 Codex 均为只读（`workspaceWriteSupported=false`），需要写入的策略在 `preparation` 以 `WORKSPACE_EDIT_UNSUPPORTED` 拒绝。 |
| 偏差、未验证项及后续处理 | ① 本机 `pnpm test:e2e:desktop` 未通过：shell 环境含 `ELECTRON_RUN_AS_NODE=1` 使 Electron 以 Node 退出，清除后冒烟到达 `checkWorkspaceBridge` 仍报 “Desktop workspace IPC smoke failed”，且沙箱策略同时拦截 `wsl.exe`；与 T03 §9 属同类环境限制，需在干净桌面环境或 CI 复跑；T04 未改动 Desktop 主进程、Preload 与渲染层。② 写入能力未对任何引擎开放：Pi 维持 `--no-tools`、Codex 维持 `read-only`，`workspaceWriteEnabled` 仅作总开关；待真实引擎写入约束验证通过后再按 R2 支持矩阵启用。③ POSIX 分支（输入 `0o400`、私有目录 `0o700`、符号链接）在 Windows 上仅部分覆盖（链接分支以 junction 验证），reflink 在当前文件系统退化为普通复制，需在 POSIX 环境复核。④ 封存清单与 blob 存储已产出，回写状态机、worktree 与 `serial` 策略按计划留给 T05、T06、T07。⑤ 孤立目录清理按 `pruneOrphans` 的 `mtime` 截止时间执行，最多每 60 秒一次；默认保留期 7 天，可由 `workspaceRetentionMs` 覆盖。 |

> T09 复验（2026-12-22）：桌面冒烟在清除 `ELECTRON_RUN_AS_NODE=1` 后全量通过（此前失败为测试侧过期断言与滚动条槽位回归，已由 T09 修复）；`workspace-engines.test.mjs` 4/4（含真实 Pi 1.10.0 与 Codex 0.171.0 只读隔离）、`execution-workspace-staging.test.mjs` 6/6、`workspace-staging.test.mjs` 4/4 通过；Pi/Codex 写入仍全局关闭，详见 [版本验收证据](../evidence/release-acceptance.md)。

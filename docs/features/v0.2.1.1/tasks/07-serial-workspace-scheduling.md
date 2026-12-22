# V211-T07 serial 串行副本策略

> 计划日期 2026-12-19 · 2026-12-21 重构后校准 · P4 · 状态 已实施（2026-12-22，桌面冒烟已由 T09 复验通过） · [v0.2.1.1 实现任务计划](../00-Implementation-Plan.md) · [任务索引](../README.md)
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

- [x] 调度和 UI 测试通过，包括跨空间和混合策略。
- [x] 串行确认回写与独立恢复通过 Desktop 验证（T09 复验：桌面冒烟全量通过，串行确认回写与外部冲突等宿主集成用例 5/5 通过，见 [版本验收证据](../evidence/release-acceptance.md)）。

## 8. 验收方式

```bash
pnpm check
pnpm test:e2e:desktop
```

## 9. 实现记录

| 记录项 | 实施结果 |
|---|---|
| 实施日期、分支和提交 | 2026-12-22，分支 `feat/workspace-directory`，实现提交 `e7b5abc`（基线 `f0e21bc`）。 |
| 实际修改与关键决策 | ① 调度：`LeaseRequest` 增加可选 `directory: { scopeId, exclusive }`，`acquire` 在同一事务内同时校验并占用 system、workspace、engine 与 directory 槽位，任一不可用即返回 `undefined` 且不写入租约或任何槽位（唯一索引冲突回退沿用既有清理逻辑）。② 目录作用域：`directoryScopeId(deviceId, directoryIdentity)` 以绑定版本的物理身份统一后台执行准入与 T05 回写锁的 scope；派发时读取当前绑定指针的 `isolation_policy`，物理身份优先取任务冻结的 `directoryVersionId`，避免改绑把活跃准入迁到其他目录。③ 槽位编码复用 `slot_holds.scope_kind='directory'`：独占（serial 以及 T05 回写）占 `slot_no=1`，并行共享轮从 2 起分配最小空槽；共享申请遇到槽 1 拒绝，独占申请遇到任意活跃槽拒绝。④ 恢复：目录槽位随同一执行租约持有与释放，`holdsSlots` 覆盖的 `Unknown`、`NeedsAttention` 继续保留槽位，失联或关闭只触发执行核实，终态证据才释放；`transition`、`reconciliation`、`state-machine` 的占用状态集合无需新增分支。⑤ 视图与契约：`queue_wait` 扩为 `modelQueueWaitSchema` 与 `directoryQueueWaitSchema` 的可辨识联合；排队任务的 `directory_busy` 由 `taskQueueWait` 从实时目录槽位计算，不写环境快照，目录空出后自动消失；`activeQueueWait` 仍只返回模型冷却等待。⑥ 界面：`status-presentation.ts` 增加 `isolationPolicyNotices`、`queueWaitLabel`、`queueWaitNotice`；`workspace-directory-settings.tsx` 接入 `workspaces.setIsolationPolicy` 的并行/串行切换与排队范围、确认回写说明，复用目录命令的幂等与回执核对流程。 |
| 数据库与迁移 | 无新表、无迁移变更；复用 0014 已有的 `slot_holds.scope_kind='directory'`、`slot_no >= 1` 与活跃槽位唯一索引，`leases` 仍为执行级单活租约。 |
| Provider 与调度 | 任务副本 Provider（staging / worktree）与 T04、T05 回写流程零改动；serial 只改变同一物理目录的准入门槛，变更集仍须用户确认，外部修改目标沿用 T05 冲突判决。回写锁仍由 T05 独立持有与恢复，但与执行准入共享同一目录 scope：并行执行占着目录槽时回写返回 `DIRECTORY_BUSY`，回写持有槽 1 时新的并行与串行轮排队，使目录播种及宿主 Git 管理操作与回写互斥。 |
| 验证命令、结果与证据 | `pnpm check` 全绿（EXIT=0）：engines、lint、boundaries、typecheck、构建通过；单元 164、契约 70、集成 308（新增 5 项 `tests/integration/workspace-serial-scheduling.test.mjs`，全量 308/308 通过）。新增与补充证据：① 跨空间混合策略同物理目录——并行空间两个任务同时启动，目录槽为 `[2,3]`；串行空间任务保持 `Queued`，`tasks.get` 与 `tasks.list` 均投影 `{reason:'directory_busy',scope:'directory'}` 且允许取消；取消排队任务不触发启动也不影响持有者。只结束一个并行任务仍阻塞串行，两个并行任务都结束后串行以槽 1 启动；串行运行期间并行任务同样进入 `directory_busy`，串行结束后按序放行。② 领取失败不泄漏槽位——独占遇共享、共享遇独占均返回 `undefined`，失败租约与槽位计数为 0；共享槽 2、3 依次分配，释放后清空。③ 失联与关闭占用——`execution.disconnect()` 进入 `Unknown` 后目录槽仍为 `[1]`，同目录后续轮保持 `Queued` 与 `directory_busy`，收到终态证据后才放行；`beginShutdown()` 后运行轮保持目录槽与活跃租约。④ 串行回写——正常轮先生成 `pending` 变更集且目标文件保持原内容；外部改写目标后预览报 `modified` 冲突，使用旧摘要应用返回 `WORKSPACE_CONFLICT`；刷新选择 `keep_both` 后成功应用并写入 `notes (2).md`，结束后无残留目录槽。⑤ 契约与文案——`v1.json` 增加 `directoryBusyQueueWait` 样本，正反例覆盖 `directory_busy` 合法形态，以及缺少 scope、错误 scope、携带 `cooldown_until`、`rate_limited` 配 `directory` 等拒绝；`DIRECTORY_BUSY` 错误码与 409 状态、占用文案、未知错误码反例、设置说明与排队文案单测均通过。真实环境：Windows 10.0.26300.9974、Node v22.23.4。 |
| 偏差、未验证项及后续处理 | ① `pnpm test:e2e:desktop` 在本机失败：默认环境 `ELECTRON_RUN_AS_NODE=1` 导致 smoke 非零退出；清理该变量并隔离 PATH 后执行 `apps/desktop/smoke.mjs` 仍在 `checkWorkspaceBridge` 报 `Untrusted desktop window could access IPC`（与 T05、T06 记录的无头窗口信任限制同类）。串行确认回写与独立恢复的宿主级集成已通过，桌面端操作与 §7 第二项 DoD 待在干净桌面环境或 CI 复跑。② `directory_busy` 采用实时槽位投影而非写入环境快照，任务页刷新沿用现有查询与事件节奏，未增加额外推送；若后续需要排队原因实时推送，随工作区事件通道统一处理。③ 重连后的执行核实沿用既有执行恢复路径；本次验证失联、关闭期间占用保留与终态证据释放，未重复编写完整重连用例。④ 回写锁与执行准入共享目录 scope，使回写与并行执行互斥；当前按目录协作要求采用保守语义，若后续需要并行执行期间并发回写，再评审拆分独立锁域。⑤ 设置页交互目前由契约、宿主集成与文案单测覆盖，仓库无 React 渲染测试设施；桌面冒烟受上述环境限制未覆盖策略切换按钮。 |

> T09 复验（2026-12-22）：`env -u ELECTRON_RUN_AS_NODE pnpm test:e2e:desktop` 退出码 0，桌面冒烟全量通过（此前 `checkWorkspaceBridge` 失败由 T09 修正过期断言并修复侧栏滚动条槽位回归）；`workspace-serial-scheduling.test.mjs` 5/5 通过，详见 [版本验收证据](../evidence/release-acceptance.md)。

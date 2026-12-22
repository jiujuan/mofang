# V211-T05 每轮变更集、确认回写与中断恢复

> 计划日期 2026-12-19 · 2026-12-21 重构后校准 · P2 · 状态 已实施（2026-12-21） · [v0.2.1.1 实现任务计划](../00-Implementation-Plan.md) · [任务索引](../README.md)
>
> 前置 V211-T04。方案依据：[R2 §2.2–§2.3、§3.3、§4.1、§6.3、§6.6](../../../architecture/09-Workspace-Directory-and-Execution-Isolation.md)。开工前先阅读 [T01 §9.1 口径校准](./01-contracts-and-migration.md)。

## 1. 任务目标

将正常结算轮次的文件变更封存为可重放记录。用户按预览确认后才应用，并保留崩溃或外部修改后的逐项证据。

## 2. 背景与当前问题

- T04 提供轮前基线、任务副本和封存端口。同一副本会继续被后续轮使用。
- 文件逐项落盘与数据库状态之间存在中断窗口，需要独立操作记录。
- T01 已建简化 `workspace_changesets`（以 `execution_id` 唯一），但无前序依赖字段、回写操作/步骤表；迁移 `0014`、`0015` 已占用，新表从 `0016` 起生成。契约中变更集命令以 `execution_id` 定位且带 `WORKSPACE_RECOVERY_REQUIRED` 缺口（见 T01 §9.1）；`requests.lookup` 尚无变更集回写/结案分支，可参照 `delivery/result-delivery.ts` 的 `lookupRetryRequest`。

## 3. 要实现的功能

- **封存与顺序**。记录变更集 ID、内容清单引用与摘要、目标基线、绑定/授权版本及前序变更。应用按变更集读取封存内容；同任务最早待决轮次先处理。前序跳过、另存、丢弃、过期或失败后，将依赖轮标记 `superseded`，按实际目标重建副本再续聊。
- **契约校准**。按 T01 §9.1 统一变更集命令以 `changeset_id` 定位、`resolveWorkspaceChanges` 补 `preview_digest`；在 `errors.ts` 补 `WORKSPACE_RECOVERY_REQUIRED` 与 HTTP 状态映射，在 `events.ts` 补 `execution.changes_recovery_required`；更新 `v1.json` 样本、正反例与 09 §4.1。
- **确认与 UI**。查询、预览、解决和关闭恢复按 R2 §4.1 接入。展示实际新增、覆盖、保留两者、跳过与删除项。应用请求关联预览摘要、修订和幂等键；取消预览保留变更，丢弃只允许待确认状态。需要续聊时选择先回写、在当前副本继续或丢弃并重建。
- **持锁应用**。回写使用独立操作及物理目录锁，与执行槽位解耦。持锁复核目录身份、授权、预览和文件基线；实际写入前持久化计划。每一步记录预期前后状态，文件写入用目标侧临时文件和原子替换。逐项最终写入与撤权/切换绑定互斥。SQLite 的 WAL、`busy_timeout` 等由 AR-T12 在 `storage/src/sqlite/index.ts` 配好，直接复用。
- **恢复与清理**。仅在旧写入者已退出或已被强制限制后接管。核对文件、日志与授权，把无法安全推进的操作标记 `recovery_required`，可查看已写、未写和不明项，再按证据结案。恢复标记只补记可证明的结果，必要时阻止后续同目录回写。封存及操作材料保留至结案；正式交付独立保存。

## 4. 功能边界

阶段 P2 接入 Desktop；HTTP 启用由 T08 处理。执行结算和正式交付的既有状态保持独立。失败或中断轮的部分改动只按 T04 的规则处理。文件写入与恢复在数据库写事务外；SQLite 状态迁移与操作/步骤登记按表拆分的独立仓储管理。

## 5. 实现步骤

1. 迁移与 schema：在 `packages/storage/src/sqlite/schema/` 补变更集前序依赖字段或表、回写操作与步骤表，运行 `pnpm db:generate --name workspace_changeset_<变更>` 生成 0016 起的迁移；复用 T01 已有的 `slot_holds.scope_kind='directory'` 作为回写目录锁。
2. 端口与仓储：新建 `packages/platform-core/src/execution/workspace-changes-repo.ts`（及需要时的应用操作端口），实现 `packages/storage/src/sqlite/workspace-changes-repo.ts`、`workspace-apply-repo.ts`，加入 `dependencies.ts` 的 `LocalTransaction` 与 `sqlite/index.ts` 装配；不往 `WorkspacesRepo` 或变更集之外的仓储堆方法。
3. 用例与契约：实现 `packages/platform-core/src/application/workspace-changes*.ts`；修订 `packages/contracts/src/public/workspaces.ts`、`errors.ts`、`events.ts`；在 `apps/platform-host/src/handlers.ts` 处理器表注册操作，HTTP 状态走 `operationHttpStatus`，并扩展 `requests.lookup` 的回写与结案回执核对分支。
4. 文件应用：预览摘要、确认受理、目标侧临时文件与原子替换、启动恢复在数据库事务外；封存与步骤材料 I/O 放 `packages/storage/src/files/`。
5. 前端：任务详情卡片与冲突、续聊、恢复流程放 `packages/react-app/src/features/task-detail/`，命令走 `state/command-flow.ts`，查询键进 `state/query-keys.ts`，状态与错误文案进 `lib/status-presentation.ts`、`lib/command-error.ts`，feature 对外只经 `index.ts`。

## 6. 测试要求

- 无冲突也需确认；目标在确认后变化需要刷新预览。测试删除确认、跳过、保留两者和大小写/同名冲突。
- 连续两轮编辑同一文件，回写第一轮只写第一轮内容；乱序被拒绝，跳过或丢弃使依赖轮失效。
- 注入首项后进程退出、重命名后数据库未登记、相同意图重送、撤权和外部编辑，核对每项副作用及最终状态；恢复结案与 `WORKSPACE_RECOVERY_REQUIRED` 错误、恢复事件的契约正反例。
- 集成测试用 `createHostFixture` 建临时库与目录；回执核对、幂等键复用和重复请求走 `requests.lookup` 与命令流测试。

## 7. 完成标准（DoD）

- [x] 变更集可按轮重放，冲突、应用和恢复界面可追溯。
- [x] 确认、失联、外部修改、授权竞争和重复请求用例通过。
- [x] T01 §9.1 中变更集命令形态与恢复错误码/事件缺口关闭，测试样本同步。

## 8. 验收方式

```bash
pnpm db:generate
pnpm check
pnpm test:e2e:desktop
```

## 9. 实现记录

| 记录项 | 实施结果 |
|---|---|
| 实施日期、分支和提交 | 2026-12-21，分支 `feat/workspace-directory`，实现提交 `481dcac`（基线 `5e378ca`）；本记录随文档提交同步。 |
| 实际修改与关键决策 | ① 封存：`evidence-ingestion.ts` 在 T04 正常轮封存后调用新的 `WorkspaceChangeSealing`，仅对有文件变更的轮次写入变更集；固定前序、清单引用/摘要、轮前基线、目录版本与信任修订，并按需探测冲突。② 用例与仓储：新增 `application/workspace-changes.ts`，提供查询、预览、确认/丢弃、恢复结案、幂等回放和续聊待决校验；按表新增 `execution/workspace-apply-repo.ts`、`storage/sqlite/workspace-apply-repo.ts`，扩展 `workspace-changes-repo.ts` 的顺序查询；OS I/O 只经 `execution/workspace-change-files.ts` 端口。③ 持锁应用：独立回写操作通过 `leases` + `slot_holds.scope_kind='directory'` 持有物理目录锁，先持久化计划与逐项目标摘要，再在数据库事务外写目标侧临时文件并原子替换；每一步写前复核授权代际与文件基线，与撤权/切换绑定互斥。④ 恢复：写入失败标记 `recovery_required` 并发出事件；结案前按计划逐项核对文件证据，只补记可证明的结果，无法核实项保留 `unknown` 证据并使变更集 `failed`、依赖轮 `superseded`。⑤ 前端：任务详情按轮展示变更集、冲突选择、预览项、确认回写、丢弃重建与恢复结案；续聊输入在有待决变更时要求先回写、在当前副本继续（显式带变更集 ID/修订）或丢弃重建，全部命令走 `state/command-flow.ts`。 |
| 数据库与迁移 | `pnpm db:generate --name workspace_changeset_apply` 生成 `0018_workspace_changeset_apply.sql`；在 `workspace_changesets` 补 `predecessor_id`、`manifest_ref`、`manifest_digest`、`baseline_ref`、`directory_version_id`、`trust_revision`、`reason_code` 及 `(id, task_id)` 唯一约束；新增 `workspace_apply_operations`（活动操作唯一索引、计划引用、预览摘要、写入者释放时间）与 `workspace_apply_steps`（路径、动作、预期前后摘要、实际摘要、状态）。生成 SQL 手工修正旧行回填为 NULL 并补 `STRICT`，三张表在临时库首次建库/升级验证通过。顺序查询以 `createdAt` + `rowid` 排序，避免冻结时钟下 UUID 随机序影响最早待决轮判定。 |
| 契约与路由 | `previewWorkspaceChanges`/`resolveWorkspaceChanges` 统一以 `changeset_id` 定位；`resolveWorkspaceChanges` 补 `preview_digest`，应用前校验修订、摘要与无未决冲突；预览输出补 `conflicts` 以支持外部修改后的重新裁决。新增 `WORKSPACE_RECOVERY_REQUIRED`（409）与 `execution.changes_recovery_required` 事件，`requests.lookup` 支持变更集回写/结案回执核对；`v1.json` 增加正反例与恢复事件样本。操作只进入 `handlers.ts` 处理器表与 Desktop 白名单/桥接，HTTP 路由仍按计划由 T08 启用，未运行 `pnpm api:export`。R2 §4.1 口径已与实现一致。 |
| 验证命令、结果与证据 | `pnpm db:generate` 生成 0018；`pnpm check` 全绿：engines、lint、bounds（292 源文件、0 豁免）、typecheck、构建通过，单元 158、契约 70、集成 288 项全部通过。新增 `tests/integration/workspace-changes-apply.test.mjs` 4 项：两轮同文件按序回写与幂等重送、外部修改后 `keep_both` 重预览、丢弃后依赖失效与副本重建、注入写中断后的步证据与恢复结案。契约测试更新命令形态、恢复错误码/事件与查找回执。`env -u ELECTRON_RUN_AS_NODE pnpm test:e2e:desktop` 在桌面构建后失败于 `checkWorkspaceBridge` 的 “Untrusted desktop window could access IPC”，与 T03/T04 同类无头桌面环境限制；沙箱同时拦截 `wsl.exe`，未重试。 |
| 偏差、未验证项及后续处理 | ① 桌面冒烟未通过，需在干净桌面环境或 CI 复跑；本任务未改动 Main/Preload 信任判定逻辑，仅扩展白名单与桥接方法。② 正式引擎编辑能力仍关闭（Pi `--no-tools`、Codex `read-only`），真实引擎写入回写留待支持矩阵验证后启用。③ 恢复结案要求原写入者已释放或租约到期；届时才允许接管目录锁，未到期拒绝接管。④ Windows 上原子替换依赖 `renameSync` 覆盖语义，POSIX 分支与长路径/占用文件场景需在试点复核；封存与操作材料保留至结案，容量与保留期仍由试点确定。 |

> T09 复验（2026-12-22）：桌面冒烟全量通过（此前失败由 T09 修正过期断言与滚动条槽位回归）；`workspace-changes-apply.test.mjs` 扩至 6 项并补齐删除确认/删除冲突（`deleted`/`modified` 冲突、`overwrite`/`skip` 裁决与步骤状态）及预览后撤权的旧授权回写阻断，同时断言恢复期间 `WORKSPACE_RECOVERY_REQUIRED` 与 `execution.changes_recovery_required` 事件；6/6 通过。变更集 HTTP 仍保持关闭，详见 [版本验收证据](../evidence/release-acceptance.md)。

# V211-T05 每轮变更集、确认回写与中断恢复

> 计划日期 2026-12-19 · 2026-12-21 重构后校准 · P2 · 状态 待实施 · [v0.2.1.1 实现任务计划](../00-Implementation-Plan.md) · [任务索引](../README.md)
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

- [ ] 变更集可按轮重放，冲突、应用和恢复界面可追溯。
- [ ] 确认、失联、外部修改、授权竞争和重复请求用例通过。
- [ ] T01 §9.1 中变更集命令形态与恢复错误码/事件缺口关闭，测试样本同步。

## 8. 验收方式

```bash
pnpm db:generate
pnpm check
pnpm test:e2e:desktop
```

## 9. 实现记录

| 记录项 | 实施结果 |
|---|---|
| 实施日期、分支和提交 | 待实施。 |
| 实际修改与关键决策 | 待实施。 |
| 数据库与迁移 | 待实施。 |
| 契约与路由 | 待实施（含 `changeset_id` 定位、预览摘要、恢复错误码与事件、`requests.lookup` 分支）。 |
| 验证命令、结果与证据 | 待实施。 |
| 偏差、未验证项及后续处理 | 待实施。 |

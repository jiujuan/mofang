# V211-T01 目录绑定契约、迁移与兼容读取

> 计划日期 2026-12-19 · R2 同步 · P1 · 状态 已完成（§9.1 口径校准已随 T02/T05 关闭；桌面冒烟由 T03/T09 验证） · [v0.2.1.1 实现任务计划](../00-Implementation-Plan.md) · [任务索引](../README.md)
>
> 无前置任务。方案依据：[R2 §3–§4](../../../architecture/09-Workspace-Directory-and-Execution-Isolation.md)。2026-12-21 按重构后基线 `6811827` 补充 §9.1 口径校准。

## 1. 任务目标

定义目录绑定、任务副本、逐轮变更集和回写恢复的契约及存储边界，使旧客户端、旧工作空间与历史执行可继续使用。

## 2. 背景与当前问题

- `workspaceSchema` 尚无目录视图，`workspaces.rename` 当前继承 `workspaces.create` 的输入。
- 现有租约只有系统、工作空间和引擎作用域，故障分类使用 `preparation / execution / delivery`。

## 3. 要实现的功能

- **公共契约**。按 R2 §4.1 增加可选 `directory`；拆开创建与改名的严格输入，创建增加可选目录选择，改名保持原字段。定义绑定、信任（含撤权）、策略和状态操作，以及查询、预览、解决变更集和关闭恢复操作。续聊可选携带最早待决变更集 ID 与修订号。
- **状态与错误**。目录准备继续用 `failure_phase='preparation'` 加诊断码，回写错误归变更集。新增事件按版本及回放兼容策略接入。
- **内部契约**。`startPlanSchema` 增加可选 `workspace: { mode, work_root, execution_root, inputs_root, output_root, access_mode }`。旧计划使用原有每轮独立目录。
- **数据**。按 R2 §3.2 建立绑定版本、当前指针、授权状态、短期凭据、任务副本、变更集及应用操作/步骤表。任务固定绑定与授权版本。约束任务、轮次、执行和前序变更集归属；单一变更集至多一个活动回写操作。调度用 `directory` 槽位与独立回写锁分别建模。
- **兼容**。v1 保留旧响应样本和既有严格枚举，新增字段和非法输入各有样本。无绑定时省略 `directory`；查询旧数据和重放回执不创建物理目录。默认初始化由 T02 负责。

## 4. 功能边界

本任务交付契约、迁移与兼容读取，业务用例由后续任务接入。HTTP 目录路由在 P5 启用。路径、目录凭据、用户正文和原始异常不得进入事件、日志或样本。已发布迁移通过新增迁移调整。

## 5. 实现步骤

1. 更新 `packages/contracts/src/public/`、`internal/worker.ts` 与固定 v1 样本。
2. 在 `packages/storage/src/sqlite/schema/` 落实约束，生成并审阅迁移。
3. 用临时库验证首次建库和从现行版本升级，回放旧回执并核对已受理任务与历史交付物。

## 6. 测试要求

- 两代客户端/服务端的读取行为、新客户端在发送新字段前的能力检测、旧改名输入拒绝额外字段。
- 外键防止跨任务和跨所有者关联，同一变更集的活动回写操作唯一。
- 原有调度槽位、公开枚举和导出的已启用 HTTP 路由保持兼容。

## 7. 完成标准（DoD）

- [x] 契约正反例、固定旧样本、内部新旧计划及脱敏检查通过。
- [x] 首次建库、升级、既有租约与历史回执回归通过。

## 8. 验收方式

```bash
pnpm db:generate
pnpm check
pnpm api:export
```

核对生成的迁移与导出的已启用路由。

## 9. 实现记录

| 记录项 | 实施结果 |
|---|---|
| 实施日期、分支和提交 | 2026-12-19，`main`，基线 `fe26433`；按约定未自动提交，改动留在工作区。 |
| 实际修改与关键决策 | **公共契约**：`workspaceSchema` 增加可选 `directory`（`directory_id` / `display_name` / `kind` / `trust` / `isolation_policy` / `resolved_mode`），无宿主路径字段；`workspaces.create` 与 `workspaces.rename` 拆开严格输入，创建支持 `{ grant_id }` 或 `{ mode: 'default' }`，改名保持原字段并拒绝目录字段。新增 `workspaces.bindDirectory`（首绑允许修订 0）、`workspaces.trustDirectory`（含 `trusted` / `rejected` / `revoked`，可选 `directory_id`）、`workspaces.setIsolationPolicy`、`workspaces.directoryStatus`、`executions.workspaceChanges`、`executions.previewWorkspaceChanges`、`executions.resolveWorkspaceChanges`、`executions.closeWorkspaceChangesRecovery`；`tasks.continue` 增加成对可选的 `pending_changeset_id` / `pending_changeset_revision`。<br>**错误与事件**：新增 `DIRECTORY_UNTRUSTED` / `DIRECTORY_UNAVAILABLE` / `DIRECTORY_GRANT_INVALID` / `DIRECTORY_BUSY` / `WORKSPACE_CONFLICT` / `GIT_UNAVAILABLE`；`sessionEventSchema` 接入 7 类目录与变更集事件，负载只含标识、枚举、计数与修订；`failurePhaseSchema` 增加 `workspace`，同步更新任务结果投影、React 阶段文案与事件标题穷举映射。<br>**内部契约**：`startPlanSchema` 增加可选 `workspace: { mode, work_root, inputs_root?, output_root? }`，仅内部可信通道使用，不导出公共 DTO。<br>**兼容读取**：`application/workspaces.ts` 在有绑定记录时投影绑定目录（`resolved_mode` 由策略推导），无绑定记录时按 `kind='default'`、`trust='untrusted'`、`isolation_policy='parallel'`、`resolved_mode='direct'` 合成默认视图（ID 为 `default:<workspace_id>`），不创建目录、不生成路径；旧响应不含 `directory` 仍可解析。创建时携带 `directory` 暂返回 `CAPABILITY_REQUIRED`，待 T02 接入目录用例。 |
| 数据库与迁移 | 新增 `0014_workspace_directory.sql`（及快照/日志；原名 drizzle 随机名 `0014_faulty_mandroid.sql`，发布前由 AR-T06 改为含责任模块的名字）：`workspace_directories`（按设备唯一、`(workspace_id, owner_id)` 复合外键、类型/信任/策略检查与默认 `parallel`）、`directory_grants`（令牌哈希主键、有效期与消费时间检查）、`task_workspaces`（任务/目录外键与状态检查）、`workspace_changesets`（`execution_id` 唯一、执行/任务/轮次复合外键、摘要与冲突 JSON 校验）；重建 `executions`（`failure_phase` 允许 `workspace`）与 `slot_holds`（`scope_kind` 允许 `directory`），保留既有数据、索引与 `STRICT`。迁移由 `pnpm db:generate` 生成后审阅补齐 `STRICT`，再次生成无待处理变更。 |
| 契约与样本 | 更新 `tests/fixtures/contracts/v1.json`：保留旧 `workspaceLegacy` 响应并新增目录视图、创建/绑定/信任/策略/状态、变更集查询/预览/解决/恢复、目录与变更集事件样本；新增 `tests/contracts/workspaces-directory.test.mjs` 覆盖两代读取、严格输入、字段白名单、错误码/事件/阶段枚举与内部工作区计划脱敏。 |
| 验证命令、结果与证据 | `pnpm db:generate`：生成 `0014_workspace_directory.sql`（生成时原名 `0014_faulty_mandroid.sql`），复跑提示无 schema 变更；`node --test tests/contracts/*.test.mjs`：64/64 通过；`node --test tests/integration/contracts.test.mjs`：6/6 通过；`node --test tests/integration/migration-workspace-directory.test.mjs`：2/2 通过（首次建库、从 0013 升级、租约/执行数据与索引保留、约束与仓储）；`node --test tests/integration/workspaces.test.mjs tests/integration/local-storage.test.mjs`：通过；`pnpm api:export`：退出 0，已启用路由与 `openapi.v1.json` 未变；`pnpm check`：退出 0，单元/契约/集成共 243 项全绿（首次运行曾因既有 Codex 测试随机 UUID 命中 `/429/` 偶发失败，重跑通过）。 |
| 偏差、未验证项及后续处理 | **桌面冒烟未验证**：本任务仅契约、迁移与兼容读取，未运行 `pnpm test:e2e:desktop`，桌面目录选择与界面归 T03。**契约先于用例**：新目录/变更集操作尚未注册到桌面分发与 HTTP 路由（调用返回 `CAPABILITY_REQUIRED`），目录绑定与默认目录初始化归 T02，回写操作/步骤表与变更集状态机归 T05。**存储简化**：按本任务输入采用单表 `workspace_directories`（含 `fingerprint` 与 `trust_state`）及简化 `directory_grants` / `task_workspaces` / `workspace_changesets`，未单列绑定版本、授权历史、前序变更集与回写操作表。**策略枚举**：公共契约与存储检查均允许 `isolation_policy='direct'`，`resolved_mode` 允许 `direct|worktree|staging`，由后续任务落实实际执行模式。上述差异与重构后的遗留项见 §9.1，以 §9.1 为当前口径。 |

### 9.1 口径校准（2026-12-21，基线 `6811827`）

AR-T06 至 AR-T15 合入后，上表部分记录与主干现状冲突。上表保留为 2026-12-19 的实施记录，当前口径以本表为准；涉及契约与迁移的修订由 T02、T05 在各自任务内落地（迁移从 0016 起），T01 不重复实施。

| 项 | 当前主干现状 | 校准结论与承接任务 |
|---|---|---|
| 内部 `startPlanSchema.workspace` | 主源码已不存在。AR-T13（`80a693b`）以 Worker 无读者为由删除该字段，并同步移除对应样本与契约测试 | 上表「内部契约」一行已失效。T04 需要时再恢复，且必须同时接入真实消费者（`packages/runtime/src/runner/runtime-worker.ts`）并恢复样本与测试，不提前保留无读者字段 |
| 失败阶段 `failure_phase='workspace'` | 契约 `failurePhaseSchema`、`transition.ts`、0014 迁移 CHECK、React 阶段文案与事件标题映射仍含 `workspace` | R2 与 ADR-0004 已改为复用 `preparation` + 诊断码。T02 新增迁移（编号 0016 起）收紧 CHECK 并移除 `workspace`，同步修改契约、`transition.ts`、`status-presentation.ts`、事件映射与契约测试，不保留第二套失败阶段 |
| 恢复错误码与事件 | 契约没有 `WORKSPACE_RECOVERY_REQUIRED` 错误码，也没有 `execution.changes_recovery_required` 事件 | R2 §4.1 明确要求，T05 的恢复界面与失败语义依赖。T05 在 `packages/contracts/src/public/errors.ts`、`events.ts` 补齐并更新 HTTP 状态映射、`v1.json` 样本与正反例；若需先行可单独提交契约变更 |
| 目录视图修订与策略枚举 | `workspaceDirectorySchema` 无 `revision`；绑定/信任/策略命令以 `expected_revision` 做比较交换，但视图不返回对应修订；`isolation_policy` 含 `direct`，`resolved_mode` 含 `direct` | T02 为目录视图补 `revision`（与绑定当前修订一致，供前端比较交换使用）；`isolation_policy` 收敛为 `parallel \| serial`，`resolved_mode` 收敛为 `staging \| worktree`——直写已明确后置。同步收紧 0014 的存储 CHECK（随 0016 迁移）、契约测试与 09 §4.1 示例 |
| 变更集命令形态 | `previewWorkspaceChanges` / `resolveWorkspaceChanges` 以 `execution_id` 定位，且 `resolveWorkspaceChanges` 不带 `preview_digest`；`closeWorkspaceChangesRecovery` 用 `changeset_id` 与 `operation_id` | T05 统一变更集命令以 `changeset_id` 定位（`executions.workspaceChanges` 作为按执行查询保留 `execution_id`），`resolveWorkspaceChanges` 输入补 `preview_digest`，应用前校验预览摘要与修订；同步 09 §4.1、`v1.json` 样本与 `workspaces-directory.test.mjs` |
| 仓储拆分 | `WorkspacesRepo` 与 `storage/sqlite/workspaces-repo.ts` 混入 `workspace_directories`、`directory_grants`、`task_workspaces`、`workspace_changesets` 的方法 | 违反 AR-T08 按表拆分与单一职责。T02 新建端口 `packages/platform-core/src/workspaces/directory-repo.ts` 与实现 `packages/storage/src/sqlite/workspace-directory-repo.ts`，T05 新建 `workspace-changes-repo.ts`、`workspace-apply-repo.ts`；从 `WorkspacesRepo` 移出非工作空间表方法，并加入 `dependencies.ts` 的 `LocalTransaction` 与 `storage/src/sqlite/index.ts` 装配 |
| 操作登记与回执核对 | 新目录/变更集操作尚未进入 `handlers.ts` 处理器表与 `requests.lookup` 分派；`operationCapabilities` 已预留 8 个目录与变更集操作 | 后续操作按 AR-T09 只改契约、用例与 `handlers.ts` 处理器表，不新建路由文件；T02 扩展 `requests.lookup` 覆盖目录绑定/信任/策略等已受理命令，T05 扩展回写与结案回执分支（参照 `delivery/result-delivery.ts` 的 `lookupRetryRequest`） |
| 测试读数与旧风险 | 上表仍写契约 64/64、`pnpm check` 243 项，并列「HTTP 6 张错误映射未更新」 | 已过时：重构后 AR-T14/AR-T15 记录为单元 148、契约 69、集成 257；AR-T09 已由 `operationHttpStatus` 穷举映射统一。后续以当日 `pnpm check` 读数为准，不再引用旧数字 |
| 边界与落点 | 上表步骤中的约束已落在 `packages/storage/src/sqlite/schema/workspaces.ts` 与 `schema/execution.ts` | 后续新增约束按 [00 计划 §1](../00-Implementation-Plan.md#1-计划范围与原则) 重构后约束落入按模块拆分的 schema 文件与独立 `*-repo.ts`；边界基线保持零豁免 |

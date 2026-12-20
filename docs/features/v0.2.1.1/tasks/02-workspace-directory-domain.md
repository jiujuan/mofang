# V211-T02 工作空间目录领域与用例

> 计划日期 2026-12-19 · 2026-12-21 重构后校准 · P1 · 状态 已实施（2026-12-21） · [v0.2.1.1 实现任务计划](../00-Implementation-Plan.md) · [任务索引](../README.md)
>
> 前置 V211-T01。方案依据：[R2 §2.1、§3–§4、§6.5](../../../architecture/09-Workspace-Directory-and-Execution-Isolation.md)。开工前先阅读 [T01 §9.1 口径校准](./01-contracts-and-migration.md)。

## 1. 任务目标

实现目录选择凭据消费、默认目录、绑定版本、信任及撤权判定，并让新任务、续聊和重试使用正确的目录授权。

## 2. 背景与当前问题

- 工作空间当前只有名称等逻辑分组信息。受理用例需要新增目录授权和版本校验。T01 已在 `workspaces-repo.ts` 与 `WorkspacesRepo` 落了一批目录表方法，但仓储未按表拆分，契约与 R2 也有口径差异。
- 目录显示路径可能相同而实际对象已变，授权和目录可用性也会独立变化。
- 架构重构后（基线 `6811827`）：领域模块不得导入 `application/`，`storage` 对 `dependencies` 只做类型导入，公共操作经 `handlers.ts` 处理器表登记，前端命令经 `state/command-flow.ts`。

## 3. 要实现的功能

- **目录身份与默认目录**。通过打开的目录取得卷/设备及对象标识；校验实际目录、授权根和链接边界。首次使用时幂等初始化受平台管理的默认目录，按系统限制权限。无法核验既有目录归属时提示重选。文件系统与对象标识 I/O 只声明端口，不进 `platform-core`。
- **授权凭据**。通过可信宿主选择结果签发，保存哈希、所有者、会话、设备、用途、适用空间和目录对象身份。落库前复核身份；在同一事务中验证有效期、条件消费、写入绑定及受理结果。先按幂等键核对已受理结果。
- **绑定与信任**。`bindDirectory` 支持初绑和改绑，按指针修订更新并使旧授权失效。信任命令校验目录 ID、修订和操作者。临时掉线可在同身份下恢复；同路径换目录须重新选择。重复绑定显示有权查看的占用信息，拒绝互相包含的绑定根。
- **任务生命周期**。新受理任务固化绑定版本与授权修订；续聊、重试、派发及回写可复用同一授权检查。改绑与撤权后历史仍可查，排队及后续写入不得沿旧授权开始。已启动隔离执行可结束，旧变更集不能回写。旧任务沿用兼容路径；当前设备旧工作空间首次使用时可补默认绑定，其他设备无绑定时提示选择。
- **T01 口径落地**。按 T01 §9.1：为目录视图补 `revision`，`isolation_policy` 收敛为 `parallel | serial`，`resolved_mode` 收敛为 `staging | worktree`；通过新增迁移（0016 起）移除 `failure_phase='workspace'` 并收紧 CHECK；把目录、授权凭据、任务副本相关方法从 `WorkspacesRepo` 迁到独立端口与仓储。

## 4. 功能边界

负责目录领域、用例和可复用授权检查。T04 接入派发检查，T05 接入实际写入检查及与撤权的互斥，T07 接入目录并发策略。T03 负责桌面/浏览器宿主与界面。

## 5. 实现步骤

1. 领域规则放 `packages/platform-core/src/workspaces/directory.ts`（纯规则，不导入 `application/`）；文件系统、卷/对象标识、链接边界与权限做成端口声明，实现放 `packages/storage/src/files/` 或宿主适配。
2. 新建端口 `packages/platform-core/src/workspaces/directory-repo.ts` 与实现 `packages/storage/src/sqlite/workspace-directory-repo.ts`，加入 `dependencies.ts` 的 `LocalTransaction` 与 `storage/src/sqlite/index.ts` 装配；从 `WorkspacesRepo` 与 `storage/sqlite/workspaces-repo.ts` 移出目录相关方法，不新增混合职责模块。
3. 用例放 `packages/platform-core/src/application/workspace-directory.ts`，复用 `ServiceDependencies`、`application/member-access.ts`、`kernel/errors.ts` 与 `application/accept-command.ts`；接入 `application/workspaces.ts` 的创建与状态投影，以及 `submit-task.ts`、`continue-task.ts`、`retry-task.ts`、`task-acceptance.ts`，不改 `TasksRepo`。
4. 操作注册进 `apps/platform-host/src/handlers.ts` 处理器表（`operationCapabilities` 中 8 个目录与变更集操作已预留），在 `apps/platform-host/src/compose.ts` 装配新用例；扩展 `requests.lookup` 分派，覆盖目录绑定、信任与策略等已受理命令。
5. 修订契约（`packages/contracts/src/public/workspaces.ts`、`errors.ts`）并在 `packages/storage/src/sqlite/schema/` 落实约束，运行 `pnpm db:generate --name workspace_directory_<变更>` 生成 0016 起的迁移；同步 `tests/fixtures/contracts/v1.json`、`tests/contracts/workspaces-directory.test.mjs` 与 09 方案 §4.1。
6. 记录审计和脱敏状态，向 T03、T04、T05 提供可复用状态与校验入口。

## 6. 测试要求

- 验证默认初始化、已有非平台目录、同目录重复绑定、嵌套绑定和无权占用提示。
- 验证凭据过期、跨会话/设备/用途重用、并发消费及原请求回执重查。
- 验证目录临时消失与恢复、同卷同路径替换、重绑/撤权/再信任后旧任务仍可查且旧授权失效。
- 覆盖 T01 口径校准项：目录视图 `revision` 比较交换、非法策略与 `direct` 拒绝、迁移从 0015 升级后 `failure_phase` 不再接受 `workspace`、0014 既有数据保留。
- 集成测试统一使用 `tests/support/host-fixture.mjs` 的 `createHostFixture` 建临时库与临时目录；迁移断言用 `tests/support/migration-schema.mjs` 推导，不写死表数。

## 7. 完成标准（DoD）

- [x] 绑定版本、授权及可用性分别持久化，提交与续聊/重试遵守 R2。
- [x] 所有失败场景有受控错误、审计与集成覆盖。
- [x] 目录仓储独立并按表归属，T01 §9.1 中契约、迁移与仓储校准项全部关闭。

## 8. 验收方式

```bash
pnpm db:generate
pnpm check
```

用临时目录和临时数据库记录上述生命周期用例，核对生成的迁移无待处理变更。

## 9. 实现记录

| 记录项 | 实施结果 |
|---|---|
| 实施日期、分支和提交 | 2026-12-21，分支 `feat/workspace-directory`，提交 `8ce1dca`（基线 `6811827`）。 |
| 实际修改与关键决策 | 领域规则 `workspaces/directory.ts`（身份指纹 `v1:<volume>:<object>`、可用性投影优先于信任状态、嵌套根拒绝、模式解析）与宿主端口 `workspaces/directory-host.ts`（OS I/O 不进 platform-core）。共享服务 `application/directory-binding.ts` 承载观察、信任复核、凭据消费、默认绑定惰性补齐与任务固定复核；用例 `application/workspace-directory.ts` 提供签发（5 分钟一次性凭据）与 `bindDirectory`/`trustDirectory`/`setIsolationPolicy`/`directoryStatus`。绑定视图按当前设备投影，无绑定时省略 `directory` 字段；无宿主能力的部署保持旧兼容路径（不校验、不固化），有宿主时旧工作空间首次使用自动补默认绑定，仅在其他设备有绑定时要求重选。占用列表只返回调用者有权读取的同路径空间。 |
| 数据库与迁移 | 0016 `workspace_directory_domain`：新表 `workspace_directory_versions`/`workspace_directory_authorizations`；重建 `workspace_directories`（复合主键 + 指向版本四列复合 FK）、`task_workspaces`（`directory_version_id` + `trust_revision`）、`executions`（`failure_phase` CHECK 收紧为三阶段）；`directory_grants` 增加会话/用途/目标列。0014 既有数据保留：旧目录行转为版本行 + 授权行（旧 fingerprint 永不匹配真实探查 → 投影为不可信，等待用户重新信任或改绑），任务副本映射 `workspace_dir_id → directory_version_id` 且 `direct` 模式置空，`failure_phase='workspace'` 映射为 `preparation`；0014 未消费凭据缺会话/用途作用域且为 5 分钟短时效数据，无法回填也不可复用，直接丢弃（见迁移内注释）。`pnpm db:generate` 复核无待处理变更；`db:generate` 因 drizzle-kit 非交互式限制改用其可编程 API（`generateSQLiteDrizzleJson`/`generateSQLiteMigration` + 非交互 resolver 副本）生成后手工校正重建语句与数据映射，并以 0015 前置库 + 0014 种子数据完成了「升级后数据逐行断言」的临时脚本验证。 |
| 契约与操作登记 | `workspaces.ts` 收敛枚举、补 `revision`、新增 `directoryGrantPurposeSchema`/`directoryGrantViewSchema` 与 `WorkspaceDirectoryState` 类型；`requests.ts` 的 lookup 白名单接入 4 个目录命令；`executions.ts` 失败阶段收敛。`handlers.ts` 登记 `workspaces.bindDirectory`/`trustDirectory`/`setIsolationPolicy`/`directoryStatus`；`compose.ts` 注入可选 `directoryHost`/`deviceId` 并暴露 `grants` 签发服务（真实宿主实现归 T03）。`v1.json` 样本同步 `revision` 与目录 lookup 用例。 |
| T01 口径校准承接 | 已全部关闭：目录视图补 `revision`；`isolation_policy`/`resolved_mode` 枚举收敛（契约、DB CHECK、用例三处一致）；`failure_phase='workspace'` 从契约、迁移 CHECK、`transition.ts` 与 React 文案中移除；目录/凭据/任务副本方法从 `WorkspacesRepo` 迁出为独立端口与仓储（`tx.directories`/`tx.taskWorkspaces`/`tx.workspaceChanges`）。 |
| 验证命令、结果与证据 | `pnpm db:generate` 无待处理变更；`pnpm check` 全绿（engines/lint/boundaries/typecheck/build + 单元 20、契约、集成 267 用例全部通过）。新增 `tests/integration/workspace-directory-domain.test.mjs` 10 个用例覆盖默认初始化与任务固化、宿主不可验证失败、凭据重放/跨会话/跨设备/用途重用/过期、嵌套根拒绝、改绑撤权旧版本、信任与策略修订门、lookup 白名单、占用可见性、目录消失与恢复、同路径换卷阻断、改绑/撤权后重试阻断且旧任务可读、旧空间惰性补绑定与续聊兼容路径。迁移测试 `migration-workspace-directory.test.mjs` 按新模型重写并断言 0014 数据保留与 `workspace` 阶段拒绝。 |
| 偏差、未验证项及后续处理 | ① 真实目录宿主（卷/对象标识、权限边界）未实现，测试用 stub 注入，T03 落地桌面/本地 Web 宿主后需在真机复验身份指纹与权限边界。② `resolved_mode` 当前恒为 `staging`（`resolveWorkspaceMode` 未接隔离策略分支），worktree 路径归 T06。③ 凭据签发尚未暴露为公共操作/桥接白名单，`PlatformClient` 未加新方法（避免桌面覆盖断言失配），T03 接入界面时补。④ 提交任务时目录校验发生在 commit 事务内，未来如需在 probe 阶段提前反馈可再调整（KISS，暂不抽象）。⑤ drizzle-kit 交互式生成在非 TTY 下不可用，后续迁移生成仍需走脚本方案或提供 TTY。 |

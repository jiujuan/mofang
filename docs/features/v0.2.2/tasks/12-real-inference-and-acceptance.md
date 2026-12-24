# V22-T12 真实推理与试点验收

> 计划日期 2026-12-18 · 状态 已实施（真实推理未验证） · [v0.2.2 实现任务计划](../00-Implementation-Plan.md) · [任务索引](../README.md)
>
> 前置 V22-T01 至 V22-T11；基线为 v0.2.1。追踪 MVP-16、MVP-21~23、C11 回归与试点验收门禁。本任务不新增业务功能，负责真实推理证据、桌面冒烟 / e2e 与发布验收报告。

## 1. 任务目标

在外部条件（Provider 授权与额度、匹配的引擎版本）齐备后完成真实推理与试点样例验收，补齐桌面冒烟与 e2e 欠账，产出可核查的发布验收报告；未验证项如实记录，不写成通过。

## 2. 背景与当前问题

v0.2.0 与 v0.2.1 均记录「离线与打包通过，真实推理受限」：Pi 目录为 `catalog_only` / `routing_unverified`，Codex 真实推理未验证，`agnes/agnes-3.0-flash` 返回 401；V21-T02 / T03 / T04 均标注桌面冒烟未验证，本机曾因 `ELECTRON_RUN_AS_NODE`、凭据读取与既有 continuation gate 导致冒烟超时。v0.2.2 新增的工具、确认与管理区界面需要桌面实机验证。

## 3. 要实现的功能

- **真实推理验收**：在授权与额度齐备后，按受控方式验证 Pi 与 Codex 至少各一条真实推理任务；覆盖纯文本 `result.md` 与带工具的 `summary.csv`（读两份 CSV 并写出结果）两类试点样例；记录引擎版本、时间、路由、脱敏结果与用量；未授权或额度不足的项如实标记为未验证。
- **桌面冒烟与 e2e 修复**：修复既有冒烟阻塞（`electron.app.isPackaged` 在 Node 下的读取、`ELECTRON_RUN_AS_NODE` 环境、凭据读取与 continuation gate 选择器）；覆盖管理区导航与角色切换、Agent 发布、工具确认、受限预览、归档与总览筛选关键路径；`pnpm test:e2e:desktop` 退出码 0。
- **全量回归**：运行 `pnpm check`、`pnpm api:export`，核对已启用路由与响应；验证数据库迁移首次建库与从 v0.2.1 升级。
- **发布验收报告**：在 `docs/features/v0.2.2/evidence/release-acceptance.md` 记录版本、命令、结果、未验证项与剩余风险；同步 README、路线图与任务状态。

## 4. 不在本任务范围与功能边界约束

不新增业务功能或契约；不用模拟结果替代真实推理证据；不提交私钥、凭证、宿主绝对路径、用户正文、原始日志或真实数据库；不把外部依赖未就绪的项勾选为通过；不进入 V1.1 协作范围。

## 5. 实现步骤

主要落点为 `apps/desktop/src/main/task-smoke.ts`、`apps/desktop/src/main/workbench-smoke.ts`、`tests/`、`docs/features/v0.2.2/evidence/release-acceptance.md`。

1. 核对前置任务状态与外部条件（Provider 授权、额度、引擎版本、路由）。
2. 修复桌面冒烟与 e2e 环境阻塞，补新功能关键路径脚本与断言。
3. 在受控环境执行真实推理样例并逐条记录证据；未验证项写明原因与后续条件。
4. 运行全量回归、路由导出与迁移升级验证。
5. 撰写发布验收报告，更新任务卡 §9、计划 §2、README 与路线图状态。

## 6. 测试要求

- `pnpm check` 全绿（lint、边界、typecheck、构建、单元 / 契约 / 集成）。
- `pnpm api:export` 与已启用路由、响应一致；迁移首次建库与 v0.2.1 升级通过。
- `pnpm test:e2e:desktop` 退出码 0，覆盖新增管理区与工具确认关键路径。
- 真实推理证据逐条包含版本、时间、路由与脱敏结果；未验证项不写成通过。

## 7. 完成标准(DoD)

- [ ] 真实推理样例按可用条件完成并记录证据，未验证项明确列出。（未勾选：Pi / Codex 的纯文本与带工具样例均因外部授权、额度与路由条件未确认而未执行，已逐条记录为未验证，见 [发布验收报告](../evidence/release-acceptance.md) §3）
- [x] 桌面冒烟 / e2e 通过，关键路径有断言。
- [x] `pnpm check` 与 `pnpm api:export` 通过。
- [x] 发布验收报告完成并同步所有状态。

## 8. 验收方式

```bash
pnpm check
pnpm api:export
pnpm test:e2e:desktop
```

## 9. 实现记录

| 记录项 | 实施结果 |
|---|---|
| 实施日期、分支和提交 | 2026-12-24；分支 `main`，基线提交 `904228f`；按桌面冒烟关键路径与断言、迁移升级测试、发布验收报告与状态同步拆分提交。 |
| 实际修改与关键决策 | 1. 桌面冒烟：新增 `apps/desktop/smoke/admin-smoke.ts`，实现 `switchRole`、`checkAgentPublish`、`checkAdminWorkflow`、`checkWorkspaceArchive` 并在 `workbench-smoke.ts` 的 `checkWorkbench` 中调用；验收后恢复第二个工作空间选中状态，保持重启冒烟前置。<br>2. IPC 信任边界：`apps/desktop/smoke/checks.ts` 的未受信窗口输入补充 `archiveWorkspace` / `restoreWorkspace` 最小合法输入，使新操作同样被覆盖。<br>3. 任务替身网关：`apps/desktop/smoke/task-smoke-gateway.ts` 新增 `tool` 与 `truncate` 模式（导出 `SmokeGatewayMode`、`truncatedPreviewStart/End`），`tool` 返回 `write` 工具调用，`truncate` 返回超过 256 KB 的单段回答；请求校验保留 `stream`、`x-magpie-account`、`x-magpie-session` 断言，不再拒绝 Pi 1.10 请求中的 `tools` 定义。<br>4. 任务冒烟：`apps/desktop/smoke/task-smoke.ts` 增加工具确认路径（`Pending` 审批卡 → 「确认允许一次？」二次确认 → `Approved` → 工具 `succeeded` → 任务「已交付」）与截断预览路径（`[data-preview-truncated]` 文案、类型 / 字节数 / 已核验元信息、首尾标记、无危险节点）；`selectModel` 跳过 `aria-disabled` 选项，长回答片段计数排除 `button` / `details`，等待交付条目后再打开预览。<br>5. 数据库核对：`apps/desktop/smoke.mjs` 更新为 5 个工作空间且全部未归档、`workspaces.create` 4 次；自定义 Agent `active` / `version_no=1`、`agent_drafts` 为 0；`tasks.submit` 11 次；任务结果 6 个 `delivered` + 3 个 `execution_failed` + `cancelled` + `interrupted`；`approvals` 仅一条 `fs.write / Approved`。<br>6. 工作台冒烟稳定性：`openSettings` 按菜单文案包含「修改工作空间」选取最后一项，`renderer.waitFor` 支持自定义重试次数。<br>7. 迁移验证：新增 `tests/integration/migration-v022.test.mjs`（全新库结构与 v0.2.1 19 迁移升级到 21 迁移），固定 v0.2.1 迁移数并断言当前为「v0.2.1 + 2」以防后续漂移。<br>8. 关键决策：不发送真实推理请求，不以本地回环替身结果充当真实推理证据；本任务不改公共契约、业务代码、数据库结构或仓储实现。 |
| 数据库与迁移 | 本任务无新增迁移或 schema 改动；核对 v0.2.2 的 `0019`（`agent_drafts`、`agent_versions.responsibility/instructions`、`agents` 重建）与 `0020`（`workspaces.archived_at` 重建）。新增迁移测试 2/2：全新库 21 个迁移、44 张表全部 STRICT、完整性与外键检查通过；从 v0.2.1（`0000`–`0018` 共 19 个迁移）升级后旧用户 / 空间 / Agent / 版本 / 请求 / 任务数据保留，新列默认值、索引与 `archived_at` / 停用时间 / 单草稿 / JSON 约束生效，重开无副作用；既有 `migration-workspace-directory.test.mjs` 4/4 通过；`pnpm db:generate` 输出 `No schema changes, nothing to migrate`。 |
| 仓储与投影 | 本任务无仓储或投影代码改动；迁移测试验证升级后 `workspaces.findOwned` 能读出 `archivedAt` 与历史行；桌面冒烟以只读 SQLite 核对工作空间归档状态、Agent 版本与草稿、任务结果分布、请求次数与审批记录。 |
| 验证命令、结果与证据 | 均实际运行并通过：<br>- `env -u ELECTRON_RUN_AS_NODE pnpm test:e2e:desktop`：退出码 0；日志含 `Mofang workspace archive, archived group and restore checked`、`Mofang admin navigation, role switching and agent draft publish checked` 及既有目录 / 布局 / 恢复 / 任务 / 网关 / 续聊 / 重启各段；工具确认与截断预览断言在任务冒烟内执行；`LocalCredentialError` 与启动失败为故意的负向用例。<br>- `pnpm check`：退出码 0；依赖边界 `Checked 387 source files (0 baseline exemptions)`；单元 240/240、契约 92/92、集成 358/358（含新增迁移测试 2 项），无跳过或 todo。<br>- `pnpm api:export`：退出码 0，`git diff apps/platform-host/openapi.v1.json` 为空；51 个路径、53 个操作，含归档 / 恢复、运行时选项与配置、Agent 草稿 / 发布 / 停用 / 启用、审批决定、审计、运行总览与工作台总览等已启用路由。<br>- `node --test tests/integration/migration-v022.test.mjs`：2/2。<br>- `pnpm db:generate`：退出码 0，无待处理 schema 变更。<br>- `npx eslint apps/desktop/smoke tests/integration/migration-v022.test.mjs`：退出码 0。<br>证据汇总见 [发布验收报告](../evidence/release-acceptance.md)。 |
| 偏差、未验证项及后续处理 | 1. 真实推理四项样例（Pi / Codex 的纯文本 `result.md` 与带工具 `summary.csv`）未执行，原因：未取得 Provider 路由授权与额度确认，Pi 目录仅返回 7 条 `access.state=available`、`verification=catalog_only` 的路由，v0.2.1 曾记录 `agnes/agnes-3.0-flash` 返回 401；本次不发送推理请求，逐条记录为未验证。补齐条件满足后按任务卡记录版本、时间、路由、脱敏结果与用量；在此之前 DoD 第 1 项保持未勾选，v0.2.2 不得表述为真实推理通过。<br>2. Codex：全局 npm 目录存在 `@openai/codex 0.171.0`，但 PATH `codex --version` 输出旧版 `codex-cli 0.132.0`；未执行真实 Codex 推理或工具审批回合，实际引擎解析与路由授权待条件齐备后核对。<br>3. 任务卡 §5 计划的落点 `apps/desktop/src/main/task-smoke.ts` / `workbench-smoke.ts` 已迁移为 `apps/desktop/smoke/` 下的 `task-smoke.ts` / `workbench-smoke.ts` / `admin-smoke.ts`，已同步修正计划 §5 落点行。<br>4. 桌面冒烟中工具确认与截断预览由本地回环替身网关驱动真实 Pi 运行时与真实 Electron 界面，仅证明策略、审批、预览与数据库接线，不是真实推理证据。<br>5. 角色界面覆盖 Member → Admin → Approver → Member；Builder 能力由集成测试覆盖，未在桌面窗口单独切换点击。<br>6. 全部实测仅 Windows x64 + Node `v22.23.4`（低于要求 `>=24.15.0 <25`，pnpm 仅警告，命令退出码 0）；发布前需在 Node 24 复跑 `pnpm check`、桌面冒烟与迁移验证；无 CI 实跑记录。<br>7. 桌面冒烟需以 `env -u ELECTRON_RUN_AS_NODE` 清除宿主注入变量后运行；无关的 `wsl.exe` 安全拦截信息不影响结果。<br>8. 未跟踪目录 `docs/features/v0.2.3/` 为既有无关材料，未纳入本次改动。 |

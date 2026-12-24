# Mofang Desktop v0.2.2 真实推理与试点验收

2026-12-24（北京时间），Windows x64，分支 `main`，基线提交 `904228f`。按 [V22-T12 任务卡](../tasks/12-real-inference-and-acceptance.md)、[v0.2.2 实现任务计划](../00-Implementation-Plan.md)与[测试验收方案](../../../product/05-Test-and-Acceptance.md)，结论为**桌面冒烟、全量回归、路由导出与迁移升级通过；真实模型推理未验证**：管理区导航与角色切换、Agent 草稿与发布、工具确认、受限预览截断、空间归档与恢复、工作台总览与筛选均在真实 Electron 窗口中断言通过；`pnpm check`、`pnpm api:export`、迁移首次建库及从 v0.2.1 升级均通过。外部 Provider 授权与额度未确认、Pi 路由仅为目录发现、Codex 真实推理未执行，因此真实推理四项样例如实标为未验证，不以本地网关替身结果补足。

## 1. 环境与版本

| 项 | 实测值 |
|---|---|
| 操作系统 | Windows 10.0.26300.9974 x64 |
| Node.js | `v22.23.4`（仓库要求 `>=24.15.0 <25`，pnpm 给出引擎警告但所有命令退出码为 0；发布前需在 Node 24 复跑） |
| 包管理器 | pnpm `10.14.0` |
| Git | `git version 2.55.0.windows.3` |
| Electron | `45.7.0`（Desktop 桌面冒烟） |
| Pi | `pi --version` = `1.10.0`（与最低支持版本一致） |
| Magpie | `0.1.6653`，网关 `127.0.0.1:3425` 运行中；Pi 目录返回 7 条路由，全部 `access.state=available`、`verification=catalog_only` |
| Codex | 全局 npm 目录存在 `@openai/codex 0.171.0`；PATH 上 `codex --version` 输出 `codex-cli 0.132.0`，本次未启动真实 Codex 推理回合 |
| 数据规模 | 迁移 `0000`–`0020` 共 21 个；业务表 44 张（由 `tests/support/migration-schema.mjs` 从迁移 SQL 推导，非写死） |

## 2. 验收矩阵

| 能力 / 需求 | 验收要点 | 结论 | 证据 |
|---|---|---|---|
| 桌面冒烟与 IPC 信任边界 | 未受信窗口仅能访问白名单 IPC，`workspaces.archive` / `workspaces.restore` 等新操作同样受门禁约束；Electron 真实窗口完成既有工作台与任务链路 | 通过 | `apps/desktop/smoke/checks.ts` 未受信输入覆盖 `archiveWorkspace`、`restoreWorkspace`；`env -u ELECTRON_RUN_AS_NODE pnpm test:e2e:desktop` 退出码 0，日志见 §5 |
| 管理区导航与角色切换（WB-002、IAM-002） | Member 看不到「管理」入口；切到 Admin 后工作台显示无权提示与管理入口，可进入全部五个管理页（Agent 中心、能力与运行环境、授权与审批、诊断与审计、角色与权限）；在 Agent 中心切到 Approver 被退回并提示「当前角色无权访问该管理页」，仅保留「授权与审批」菜单与审批页；切回 Member 回到总览并保留提示，关闭后提示消失 | 通过 | `apps/desktop/smoke/admin-smoke.ts` 的 `checkAdminWorkflow`（经 `workbench-smoke.ts` 在真实窗口调用）；日志 `Mofang admin navigation, role switching and agent draft publish checked` |
| Agent 草稿与发布界面（AG-001~003、AG-010、AG-011） | 空草稿发布被拒并聚焦名称字段、不弹确认框；填写名称 / 职责 / 指令并选择可用模型后清单显示可发布，保存草稿；发布确认框显示名称与 `v1`，确认后提示 `v1` 并回到 3 行列表；数据库核对自定义 Agent 为 `active`、`version_no=1`、`agent_drafts` 为 0 | 通过 | `apps/desktop/smoke/admin-smoke.ts` 的 `checkAgentPublish`；`apps/desktop/smoke.mjs` 的 Agent / 草稿 SQLite 断言；`tests/integration/agent-drafts.test.mjs` 6 项 |
| 受控工具与单次确认（TS-001~004、AP-001/002/004/006/007） | 本地替身网关返回 `write` 工具调用，经真实 Pi 运行时进入待确认卡片（`Pending`，显示「等待确认 · 写入文件」、`fs.write`、审批级别、`approved-note.md`）；点击允许后在二次确认框确认「确认允许一次」，卡片变为 `Approved`、工具卡 `succeeded`、任务 `已交付`；数据库 `approvals` 仅一条 `fs.write / Approved` | 通过（离线替身网关，不计真实推理） | `apps/desktop/smoke/task-smoke-gateway.ts`（`tool` 模式）、`apps/desktop/smoke/task-smoke.ts`（确认流程）、`apps/desktop/smoke.mjs`（`approvals` 断言）；`tests/integration/tool-execution.test.mjs`、`tests/integration/approvals.test.mjs` |
| 受限预览与截断（AR-008） | 超过 256 KB 的回答生成 `result.md` 后可在交付区预览；弹窗显示截断提示「仅显示前 256 KB 或 2,000 行。」、`meta` 含类型 / 字节数 / 已核验、`data-preview-kind="markdown"`；首部标记存在、尾部标记不存在；预览内容不含 `img`、`script`、`a`、`iframe` 节点；可关闭预览返回 | 通过 | `apps/desktop/smoke/task-smoke-gateway.ts`（`truncate` 模式，导出首尾标记）、`apps/desktop/smoke/task-smoke.ts`（截断预览流程） |
| 空间归档、已归档分组与恢复（WS-009） | 新建空间归档后确认框生效，已归档分组折叠且计数为 1，归档空间不出现在活动列表；展开分组可见 `data-workspace-archived="true"` 条目；归档空间无「新建任务」按钮，选中后画布有归档提示，输入框提交按钮禁用且提示不能新建；恢复后分组消失、回到活动列表、归档提示消失；数据库 5 个空间 `archived_at` 均为空、`workspaces.create` 请求 4 次 | 通过 | `apps/desktop/smoke/admin-smoke.ts` 的 `checkWorkspaceArchive`；`apps/desktop/smoke.mjs` 工作空间断言；`tests/integration/workspaces.test.mjs` 归档生命周期与越权用例 |
| 工作台总览与任务筛选（WB-001/002/005） | 默认落在项目总览，4 个 KPI、项目概况面板与筛选触发入口就位；切换已交付 / 全部标签；打开筛选浮层按状态筛选后显示筛选条件标签，打开任务再返回总览仍保留筛选标签；筛选与会话/任务数据来自当前有权范围 | 通过 | `apps/desktop/smoke/workbench-smoke.ts` 总览 / 筛选断言；`tests/integration/workbench-overview.test.mjs` 3 项（含权限与隔离） |
| 全量回归门禁 | 引擎生成与检查、ESLint、依赖边界零基线豁免、类型检查、构建、单元 / 契约 / 集成全量通过，无跳过或 todo | 通过 | `pnpm check` 退出码 0：`Checked 387 source files (0 baseline exemptions)`；单元 240/240、契约 92/92、集成 358/358（见 §5） |
| HTTP 路由导出与已启用路由 | `pnpm api:export` 稳定无差异；核对已启用路由与响应，包含本版新增操作 | 通过 | 导出 51 个路径、53 个操作；`git diff apps/platform-host/openapi.v1.json` 为空；含 `POST /api/v1/workspaces/{workspace_id}/archive`、`POST /api/v1/workspaces/{workspace_id}/restore`、`GET /api/v1/agents/runtime-options`、`POST /api/v1/agents/runtime-profiles`、`POST /api/v1/agents/drafts`、`POST /api/v1/agents/drafts/discard`、`POST /api/v1/agents/publish`、`POST /api/v1/agents/{agent_id}/disable`、`POST /api/v1/agents/{agent_id}/enable`、`GET /api/v1/approvals`、`POST /api/v1/approvals/{approval_id}/decide`、`GET /api/v1/audit`、`GET /api/v1/runtime/overview`、`GET /api/v1/workbench/overview`、`POST /api/v1/identity/role` |
| 数据库迁移首次建库与从 v0.2.1 升级 | 首次建库 21 个迁移、44 张表全部 STRICT、完整性 / 外键检查通过；从 v0.2.1（19 个迁移，`0000`–`0018`）升级经 `0019`（Agent 草稿 / Agent 版本字段 / Agent 表重建）与 `0020`（工作空间 `archived_at` 重建）后旧行保留、新列默认值正确、索引与约束生效、重开数据库无副作用 | 通过 | 新增 `tests/integration/migration-v022.test.mjs` 2/2；既有 `tests/integration/migration-workspace-directory.test.mjs` 4/4（新建库、上一迁移升级、0015 升级、旧日志标签兼容）；`pnpm db:generate` 输出 `No schema changes, nothing to migrate` |
| 真实推理样例（Pi / Codex，纯文本与带工具） | Pi / Codex 至少各一条真实推理任务，覆盖 `result.md` 与带工具 `summary.csv`，记录版本、时间、路由、脱敏结果与用量 | **未验证** | 未取得 Provider 授权与额度确认；Pi 路由目录全部为 `catalog_only`；未发送任何真实推理请求；Codex 未执行真实回合。逐条说明见 §3 |

## 3. 真实推理样例与条件核对

任务卡要求覆盖两类试点样例（纯文本 `result.md`、带工具 `summary.csv` 读取两份 CSV 并写出结果）且 Pi / Codex 至少各一条。2026-12-24 核对外部条件后逐条记录如下，**四项均未执行**：

| 样例 | 引擎 | 状态 | 检查时间 | 未执行原因与补齐条件 |
|---|---|---|---|---|
| 纯文本 `result.md` | Pi 1.10.0 | 未验证 | 2026-12-24 | 未取得 Provider 路由授权与额度确认；Pi 目录仅返回 `catalog_only` 的可用声明，不代表真实调用可用（v0.2.1 记录 `agnes/agnes-3.0-flash` 返回 401）；本次按约定不发送推理请求。补齐条件：确认已授权且有余量的路由，再按受控任务执行并记录版本、时间、路由、脱敏结果与用量 |
| 带工具 `summary.csv`（读两份 CSV 并写出结果） | Pi 1.10.0 | 未验证 | 2026-12-24 | 同上；工具确认链路仅由本地回环替身网关驱动真实 Pi 运行时验证，不能作为真实模型推理证据。补齐条件：真实路由下完成读取两份 CSV 与写出 `summary.csv`，并通过确认流程 |
| 纯文本 `result.md` | Codex | 未验证 | 2026-12-24 | 未执行真实推理回合；全局存在 `@openai/codex 0.171.0`，但 PATH 上 `codex --version` 报告旧版 `codex-cli 0.132.0`，实际引擎解析与路由授权均未确认。补齐条件：确认受支持引擎与授权路由后再执行 |
| 带工具 `summary.csv` | Codex | 未验证 | 2026-12-24 | 同上；真实 Codex 的工具审批回合未执行。补齐条件：匹配版本引擎 + 授权路由 + 配额确认后执行 |

条件核对事实：`pi --version` 为 `1.10.0`；`magpie status` 显示网关 `127.0.0.1:3425` 运行（`magpie 0.1.6653`）；桌面冒烟启动时 Pi 目录输出 `environment` 为 `runtime: "ready"`、`gateway: "ready"`，7 条路由（`deepseek/deepseek-flash`、`deepseek/deepseek-v4-flash`、`deepseek/deepseek-v4-pro`、`deepseek/deepseek-v4-pro[1M]`、`agnes-cn/agnes-2.5-flash`、`agnes-cn/agnes-3.0-flash`、`agnes/agnes-3.0-flash`）均为 `access.state="available"`、`verification="catalog_only"`。网关发现与进程就绪不构成真实推理链路可用或已获授权的证据。

## 4. 关键路径证据明细

1. **管理区导航与角色切换**：冒烟从 Member 起始角色断言无管理入口；切换 Admin 后出现 `[data-workbench-unavailable]` 与角色标识、管理入口显示；进入管理区后 `[data-admin-current]` 为「Agent 中心」，侧栏活动角色为 Admin，五个菜单文本完整；依次打开能力与运行环境（无 loading / error / forbidden）、授权与审批（空态或行）、诊断与审计（空态或行）、角色与权限（持有四角色、`agents.manage` 能力可见）、Agent 中心；在 Agent 中心切到 Approver 后被退回工作台并显示「当前角色无权访问该管理页」，管理壳层卸载，仅「授权与审批」菜单可用；切到 Member 后回总览、无管理入口、提示仍在，点击关闭后提示消失。
2. **Agent 草稿与发布**：默认编辑器初始两项内置 Agent 只读行；新建后不填名称直接发布得到「请填写 Agent 名称」字段错误、无发布确认框、焦点落在名称输入框；填写名称「验收发布 Agent」、职责与指令，选择可用的模型策略后检查清单出现可发布；保存草稿显示「草稿已保存」；发布确认框显示名称与 `v1`，确认后显示发布成功版本 `v1`；返回列表共 3 行且新 Agent 行含 `v1`。SQLite 只读断言：该 Agent `status=active`、`version_no=1`、名称一致；`agent_drafts` 计数 0。
3. **工具确认**：替身网关 `tool` 模式在流式响应中返回 `tool_calls`（函数 `write`，参数 `path: approved-note.md`、`content`），由 Pi 运行时转成受控工具请求；界面出现状态 `Pending` 的审批卡，文本包含「等待确认 · 写入文件」、`fs.write`、审批级别与目标文件名；工具卡初始 `pending`；点击允许后出现二次确认框（含「确认允许一次？」与写入说明），确认后审批卡 `Approved`、状态行到「已交付」、工具卡 `succeeded`；数据库 `approvals` 为单条 `fs.write / Approved`。
4. **受限预览截断**：替身网关 `truncate` 模式返回约 270,000 字符、超过单产物 262,144 字节预览上限且低于 1 MiB 候选上限的回答；任务交付 `result.md` 后打开交付区并展开第一轮，点击「预览」打开弹窗；断言截断提示匹配「仅显示前 256 KB 或 2,000 行」、`meta` 含「Markdown 文档」「已核验」「字节」、`data-preview-kind="markdown"`、起始标记存在、结束标记不存在、无 `img` / `script` / `a` / `iframe` 节点；点击「关闭预览」后弹窗关闭。
5. **归档与恢复**：重设窗口到常规宽度后新建并选中「待归档验收空间」；通过空间菜单归档并确认，已归档分组出现且计数为 1、默认折叠、归档项不在活动列表；展开分组后条目标记 `data-workspace-archived="true"`，无「新建任务」按钮；选中归档空间显示归档提示，输入内容后提交按钮禁用且输入框提示「工作空间已归档，不能新建任务」；通过菜单恢复并确认，已归档分组消失、空间回到活动列表，归档提示与禁用文案消失并回到空画布。数据库：5 个空间全部 `archived_at IS NULL`，`requests` 中 `workspaces.create` 4 次。
6. **总览与筛选**：任务冒烟与工作台冒烟在默认总览断言 4 个 KPI、项目概况与筛选入口；切换交付标签与全部标签；打开筛选浮层选择状态后出现筛选标签；进入任务再返回总览仍保留筛选条件。集成测试覆盖总览 KPI / 标签页 / 最近任务与 `tasks.recent` 一致、待确认项深链仅向有权限活动角色暴露 ID、快照损坏与所有权变化后的隔离和计数。
7. **迁移升级**：`migration-v022.test.mjs` 第一个用例在全新临时库建库后断言 21 个迁移、44 张表全部 STRICT、完整性与外键检查通过、`workspaces.archived_at` 可空、`agent_drafts` 12 列齐全且为空；第二个用例先以 `0000`–`0018`（v0.2.1 的 19 个迁移）建库并写入用户、两个空间、已发布 Agent 与版本、请求和任务，再经完整迁移升级并重开两次：迁移数为 21、全部表 STRICT、旧空间 / Agent / 版本 / 请求 / 任务逐列保留，新列默认 `archived_at=NULL`、`disabled_at=NULL`、`responsibility=''`、`instructions=''`，相关索引齐全，归档时间、空间名与修订号约束、单 Agent 单草稿唯一约束、JSON 交付清单约束、停用时间一致性约束均生效，仓储读取能返回 `archivedAt`，且迁移测试固定 v0.2.1 迁移数为 19、与当前迁移数差 2，防止后续迁移漂移。

## 5. 命令、结果与脱敏

| 命令 | 退出码 | 结果摘要 |
|---|---|---|
| `env -u ELECTRON_RUN_AS_NODE pnpm test:e2e:desktop` | 0 | Desktop 构建与冒烟通过；日志依次核对：Pi 目录与环境就绪、任务 IPC 受理与取消、桌面就绪、凭据缺失负向用例与启动失败（脚本故意的负向用例）、产物来源与预览 IPC、工作台目录选择 / 信任 / 撤权 / 缺失 / 替换 / 重绑 / 占用、默认 / 紧凑 / 最小布局、**空间归档与恢复**、**管理区导航 / 角色切换 / Agent 发布**、工作空间恢复 / 草稿 / 修订冲突 / 键盘、重启后恢复空间与离线预览、任务工作台提交 / 排队 / 重连 / 停止 / 来源 / 复制 / 导出、网关失败 / 结构化限制 / 撤权、续聊 / 附件 / 逐轮交付 / 紧凑抽屉、重启后任务 / 路由 / 时间线 / 产物。新增断言见 §4 |
| `pnpm check` | 0 | 引擎生成与检查、ESLint、依赖边界 `Checked 387 source files (0 baseline exemptions)`、类型检查、构建通过；单元 240/240、契约 92/92、集成 358/358（含新增迁移测试 2 项）；无跳过或 todo |
| `pnpm api:export` | 0 | 导出稳定（`git diff apps/platform-host/openapi.v1.json` 为空）；51 个路径、53 个操作；本版新增路由见 §2 |
| `pnpm db:generate` | 0 | `No schema changes, nothing to migrate`，无新迁移文件 |
| `node --test tests/integration/migration-v022.test.mjs` | 0 | 2/2：全新库结构与 v0.2.1（19 迁移）升级到 21 迁移并重开无副作用 |
| `npx eslint apps/desktop/smoke tests/integration/migration-v022.test.mjs` | 0 | 无告警输出 |

**脱敏**：本证据仅记录系统与引擎版本、测试名称、相对路径、错误码、路由名称与判定结果；不含宿主绝对路径、令牌、凭据、真实数据库文件、用户正文或原始日志文件。桌面冒烟使用临时数据库、临时目录与本地回环替身网关，运行产物未纳入版本库。`LocalCredentialError` 与「Mofang desktop startup failed」为冒烟脚本故意注入的负向用例，随后凭据恢复并继续通过。

## 6. 未启用、未验证与剩余风险

- **真实模型推理（发布门禁未关闭）**：Pi / Codex 的纯文本 `result.md` 与带工具 `summary.csv` 四项样例均未执行；本机仅有 Magpie 网关就绪与 `catalog_only` 目录，未取得 Provider 路由授权与额度确认，且不发送推理请求。补齐后需按任务卡逐条记录引擎版本、时间、路由、脱敏结果与用量；在该条件满足前，v0.2.2 不能记为「真实推理通过」。
- **Codex 真实链路**：全局 `@openai/codex 0.171.0` 与 PATH `codex-cli 0.132.0` 并存，实际引擎解析未在真实回合中核对；本次没有 Codex 真实推理或真实工具审批回合证据。
- **工具确认与截断预览的替身边界**：桌面冒烟中工具调用与长回答由 `task-smoke-gateway` 本地回环替身生成并驱动真实 Pi 运行时与真实界面；这证明宿主策略、审批、预览 UI 与数据库接线，不证明真实模型会稳定产生同类工具调用或长回答。
- **界面角色覆盖**：桌面冒烟实际切换 Member → Admin → Approver → Member；Builder 角色的能力裁决由集成测试覆盖，未在桌面窗口单独做 Builder 角色切换与页面点击验证。
- **平台与工具链**：全部实测仅在 Windows x64 与 Node `v22.23.4` 完成，低于仓库要求的 `>=24.15.0 <25`（仅 pnpm 警告，所有命令退出码 0）；发布前需在 Node 24 复跑 `pnpm check`、桌面冒烟与迁移验证。POSIX 分支未实测；本次为本机实测，没有 CI 实跑记录。
- **桌面冒烟环境**：需清除宿主注入的 `ELECTRON_RUN_AS_NODE=1`，公开入口为 `pnpm test:e2e:desktop`；本机安全策略对 `wsl.exe` 等无关进程的拦截信息不影响测试结果。
- **沿用前序版本未变风险**：v0.2.0 / v0.2.1 / v0.2.1.1 记录的 worktree 交互与清理边界、本地 Web 离线 Worker 不执行真实任务、受限预览仅支持安全类型、变更集仅经 Desktop IPC 等限制未被本次验收改变，详见 [v0.2.1.1 发布验收](../../v0.2.1.1/evidence/release-acceptance.md#6-未启用未验证与剩余风险)与 [v0.2.0 发布验收](../../v0.2.0/evidence/release-acceptance.md#5-未验证项与剩余风险)。

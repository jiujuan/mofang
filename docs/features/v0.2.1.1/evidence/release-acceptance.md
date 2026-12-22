# Mofang Desktop v0.2.1.1 目录绑定与执行隔离发布验收

2026-12-22（北京时间），Windows x64，分支 `feat/workspace-directory`，基线提交 `03c3dce`（T08），本记录与 T09 实现/文档提交同批归档。按 [V211-T09 任务卡](../tasks/09-acceptance-and-docs.md) 与 [测试验收方案](../../../product/05-Test-and-Acceptance.md)，结论为**已启用能力通过，真实模型推理、文件编辑与变更集 HTTP 保持关闭并明确记录**：目录绑定与信任、staging / worktree 任务副本、每轮隔离、确认回写与恢复、serial 串行准入、本地 Web 回环目录选择均通过离线、契约、迁移、集成与冒烟验收；真实 Pi / Codex 仅验证只读隔离，不执行真实模型推理，不以替身结果补足未验证项。

## 1. 环境与版本

| 项 | 实测值 |
|---|---|
| 操作系统 | Windows 10.0.26300.9974 x64 |
| Node.js | `v22.23.4`（仓库要求 `>=24.15.0 <25`，pnpm 给出引擎警告但所有命令退出码为 0；发布前需在 Node 24 复跑） |
| 包管理器 | pnpm `10.14.0` |
| Git | `git version 2.55.0.windows.3` |
| Electron | `45.7.0`（Desktop 冒烟与 Web Chromium 冒烟） |
| Pi | `pi --version` = `1.10.0`（与最低支持版本一致） |
| Codex | `findCodex` 取可信全局安装 `@openai/codex` = `0.171.0`（与最低支持版本一致）；PATH 另有旧 `codex-cli 0.132.0`，不参与引擎启动 |
| 数据规模 | 迁移 `0000`–`0018` 共 19 个；业务表 43 张（由 `tests/support/migration-schema.mjs` 从迁移 SQL 推导，非写死） |

## 2. 验收矩阵

| 能力 / 需求 | 验收要点 | 结论 | 证据 |
|---|---|---|---|
| 目录绑定与默认目录（R1、WS-003） | 创建时默认目录初始化 trusted 绑定；首次提交固定目录版本；旧空间惰性补默认绑定；查询旧数据不建绑定 | 通过 | `tests/integration/workspace-directory-domain.test.mjs` 10 项；`tests/contracts/workspaces-directory.test.mjs` 8 项；Desktop 冒烟 `checkWorkspaceBridge` 与重建后目录状态断言 |
| 原生选择、信任、重绑、撤权、异常显示 | 默认目录、原生选择/取消、信任与重绑、目录缺失/替换、占用提示、键盘焦点与异常展示 | 通过 | `apps/desktop/smoke/`（`workbench-smoke.ts` 目录选择/信任/撤权/缺失/替换/重绑/占用；默认、紧凑与最小窗口布局；工作空间恢复、草稿、修订冲突与键盘）；`tests/integration/workspace-directory-host.test.mjs` 3 项；`workspace-directory-domain.test.mjs` |
| 一次性凭据与授权代际 | 凭据绑定会话、设备、用途与目标空间；同键重放返回原回执；过期、同路径替换与撤权阻止旧授权；任务绑定固定 `trust_revision` | 通过 | `workspace-directory-domain.test.mjs`（签发/消费一次、重绑撤旧版本、同路径卷替换、撤权阻止重试）；`tests/integration/execution-workspace-staging.test.mjs` 6 项；`tests/integration/workspace-engines.test.mjs` 4 项 |
| 迁移与旧数据兼容（0000–0018） | 新建库全表 STRICT；从 0015 升级转运 0014 目录行、丢弃旧凭据、保留旧请求/任务/会话/轮次与变更集；`direct→parallel`、`mode='direct'→NULL`、`failure_phase='workspace'→'preparation'`；重开无副作用 | 通过 | `tests/integration/migration-workspace-directory.test.mjs` 4 项：新建库约束、上一修订升级（0017→0018）、0015 升级（0014 目录行经 0016–0018）、0014 旧日志标签兼容；临时库实测 |
| 每轮隔离与输入只读（WS-004、MVP-17、NFR-SEC-04/08） | 每轮独立 `execution_root`/`inputs_root`/`output_root`；`cwd` 为任务副本，`HOME`/`TEMP`/配置留在本轮私有根；Pi `--no-tools`；Codex `sandbox: read-only`；候选输出仅来自本轮 | 通过 | `workspace-engines.test.mjs`：Pi 替身计划约束、Codex 替身计划约束、真实 Pi 1.10.0 只读运行（不修改任务副本、网关请求 `hasTools:false`）、真实 Codex 0.171.0 `thread/start` 以任务副本为只读 `cwd`；`execution-workspace-staging.test.mjs` 6 项；`workspace-staging.test.mjs` 4 项 |
| 变更集封存、逐轮确认与回写（AR-001/002、DATA-001） | 无冲突也需确认预览摘要；两轮同文件按序回写；外部修改需刷新预览与 `keep_both`；删除确认与删除冲突；前序丢弃使依赖轮失效并重建副本；重复提交按幂等键重放 | 通过 | `tests/integration/workspace-changes-apply.test.mjs` 6 项（本轮补齐删除确认/删除冲突与撤权后旧授权回写阻断） |
| 中断恢复与结案 | 注入写入中断后记录步证据、`WORKSPACE_RECOVERY_REQUIRED` 拒绝新预览、记录 `execution.changes_recovery_required` 事件；写入者释放后才允许恢复结案并标记未核实项 | 通过 | `workspace-changes-apply.test.mjs` 第 4 项；`tests/contracts/workspaces-directory.test.mjs` 恢复错误码与事件正反例 |
| Git worktree 任务副本（P3） | 合格仓库根创建 detached worktree；轮次引用共存；封存与只写文件回写保持分支/`HEAD`/索引；CRLF 字节保留；脏仓库/子目录/空仓库/外部 filter 回退 staging；双任务共享仓库隔离；清理幂等与重建 | 通过 | 真实仓库证据 `tests/integration/git-worktree.test.mjs` 12 项；全链路 `tests/integration/execution-workspace-worktree.test.mjs` 3 项；替身证据 `tests/unit/git-worktree.test.mjs` 6 项 |
| serial 串行副本与目录准入（P4） | 跨空间混合策略同物理目录共享/独占；申请失败不泄漏槽位；失联与优雅关闭保留占用；串行确认回写与外部冲突 | 通过 | `tests/integration/workspace-serial-scheduling.test.mjs` 5 项；`tests/contracts/workspaces-directory.test.mjs` 的 `directory_busy` 样本与正反例 |
| 本地 Web 目录选择与回环安全（P5、NFR-SEC-01/02） | 仅回环监听；拒绝缺失会话、错误 `Host`/`Origin`、跨站写与缺失 CSRF；批准根浏览器不含宿主路径；句柄跨 Cookie 会话不可复用、一次性交换、过期与同路径替换 fail-closed；Node 宿主拒绝符号链接/未批准根/文件并限制 256 项 | 通过 | `tests/integration/local-web-directory.test.mjs` 5 项；`pnpm smoke:web`：`WEB_SMOKE_OK`（真实 Electron Chromium 完成取消、批准根逐级进入、选择、新建空间、绑定与信任，数据库核对 `trusted`，页面无宿主根路径）；`apps/platform-host/openapi.v1.json` 37 路径 / 39 操作 |
| Desktop 端到端 | Electron 真实窗口的 IPC 信任边界、工作台目录流程、任务工作台、重启恢复与键盘 | 通过 | `env -u ELECTRON_RUN_AS_NODE pnpm test:e2e:desktop` 退出码 0；日志逐段核对见 §5 |
| 工程门禁 | 引擎检查、ESLint、依赖边界零基线豁免、类型检查、构建、单元/契约/集成全量 | 通过 | `pnpm check` 结果见 §5 |

## 3. 真实引擎与许可范围

| 引擎 / 宿主 | 实测版本 | 已允许的行为 | 未开放的行为与表现 |
|---|---|---|---|
| Pi | 1.10.0 | 以任务副本为 `cwd`、`HOME`/`TEMP`/配置留在本轮私有根执行只读轮次；`--no-tools` 保持原生工具禁用；网关替身回传正常结果且请求 `hasTools:false`，任务副本未被修改 | 文件写入关闭：`workspaceWriteSupported=false`，需要写入的策略在准备阶段以 `WORKSPACE_EDIT_UNSUPPORTED` 拒绝（T04 记录与测试） |
| Codex | 0.171.0（`@openai/codex`） | `app-server` 以本轮私有根启动；`thread/start` 的 `cwd` 为任务副本、`sandbox:'read-only'`、`approvalPolicy:'never'`；不产生任何写入 | 文件编辑关闭；未启动真实模型回合，不执行真实推理 |
| 系统 / 宿主 | Windows 10 x64、Electron 45.7.0、本地 Node 宿主（`NodeDirectoryHost`） | 原生对话框、默认目录核验与 ACL 初始化、目录身份（卷 + 文件 ID）探测、回写原子替换与恢复核对、Git 宿主调用 | 非 Windows 平台（POSIX 分支、长路径、占用文件、大小写文件系统差异）未在 POSIX 环境实测 |
| 适配器 | `packages/runtime` Pi RPC / Codex app-server 适配器、`packages/storage/src/files` 目录与回写宿主 | 只读隔离、每轮私有根清理、封存与回写 I/O、目录句柄与批准根遍历 | 变更集 HTTP 命令关闭（仅 Desktop 桥接）；Web 入口使用离线 Worker，不执行真实任务；产物预览/复制/另存为 `CAPABILITY_REQUIRED`，浏览器仅支持文件上传 |

**真实模型推理未执行**：本次验收未取得外部模型路由授权与额度确认，也未在测试中发起任何真实模型调用。Pi 真实引擎检查使用本地网关替身；Codex 真实引擎检查只到 `initialize` 与 `thread/start`；Desktop 任务工作台使用 `task-smoke-gateway` 替身驱动真实 Pi 运行时。该限制不影响目录、隔离、回写与恢复结论，但**不计为真实双引擎推理通过**。

## 4. 回写与恢复证据明细

`tests/integration/workspace-changes-apply.test.mjs` 6 项，全部以实际目标文件副作用与数据库持久化记录为准：

1. **确认与顺序**：无摘要应用被拒（`MALFORMED_REQUEST`）；两轮编辑同一文件先生成 `pending`、第二轮为 `conflicted`；依赖轮未先处理时续聊被拒（`WORKSPACE_CONFLICT`）；乱序应用被拒；第一轮确认后源目录仅写入 `v2`，第二轮再写入 `v3`，未修改文件保持原字节。同一幂等键重送返回原回执（重复提交不产生第二次文件副作用）。
2. **外部修改**：用户改写目标后预览报 `{ path:'notes.md', kind:'modified' }`，旧摘要应用返回 `WORKSPACE_CONFLICT`；刷新选择 `keep_both` 后写入 `notes (2).md`，原用户文件保持不变。
3. **丢弃与重建**：丢弃最早变更集使依赖轮 `superseded`、`reason_code='predecessor_discarded'`、任务副本 `cleaned`；续聊重建自源目录实际内容（`v1`）。
4. **故障中断与恢复**：注入首项写入失败后变更集进入 `recovery_required`、源文件保持 `v1`；恢复期间预览返回 `WORKSPACE_RECOVERY_REQUIRED`；`events` 中恰有一条 `execution.changes_recovery_required`，载荷含 `changeset_id`、`operation_id` 与修订号；原写入者未释放时提前结案被拒；释放后结案得到 `failed`、`error_code='recovery_unverified'`，步骤证据保留 `unknown/unverified`，目录槽已释放。
5. **删除确认与删除冲突**：Agent 修改 `notes.md` 并删除 `drop.txt`、`old.txt`；用户删除 `notes.md` 且改写 `drop.txt` 后，预览冲突为 `drop.txt: modified`、`notes.md: deleted`，未带裁决的应用被拒；裁决 `drop.txt: overwrite`、`notes.md: skip` 后实际目标三文件均不存在，步骤状态为 `applied`、`skipped`、`applied`。
6. **旧授权**：预览后撤销目录信任，确认回写被拒（`DIRECTORY_UNTRUSTED`），源文件不变，变更集保持 `pending`，不产生回写操作或目录槽占用。

## 5. 命令、结果与脱敏

| 命令 | 退出码 | 结果摘要 |
|---|---|---|
| `pnpm check` | 0 | 引擎检查、ESLint、依赖边界 `Checked 310 source files (0 baseline exemptions)`、类型检查、构建通过；单元 164/164、契约 71/71、集成 316/316（含新增迁移 0015 升级用例与回写删除/旧授权用例）；无跳过或 todo |
| `env -u ELECTRON_RUN_AS_NODE pnpm test:e2e:desktop` | 0 | Desktop 构建与冒烟通过，日志依次核对：artifact 来源与预览 IPC；工作台目录选择/信任/撤权/缺失/替换/重绑/占用；默认/紧凑/最小布局；工作空间恢复/草稿/修订冲突/键盘；重启后工作空间、默认回退与离线预览；任务工作台提交/排队/重连/停止/来源/复制/导出；网关失败、结构化限制与撤权；续聊、附件、逐轮交付与紧凑抽屉；重启后任务、路由、时间线与产物。`LocalCredentialError: Local credential is missing` 及 `Mofang desktop startup failed` 为脚本故意的负向用例，随后凭据恢复并继续通过 |
| `pnpm api:export` | 0 | 导出稳定（`git diff apps/platform-host/openapi.v1.json` 为空）；37 个路径、39 个操作；含 `GET /api/v1/directories` 与 `POST /api/v1/directories/select`，不含 `/executions/:execution_id/changes*` |
| `pnpm db:generate`（`packages/storage` 下） | 0 | `No schema changes, nothing to migrate`，无新迁移文件 |
| `pnpm smoke:web` | 0 | `WEB_SMOKE_OK`：`Local Web smoke passed: picker cancel, approved-root walk, select, create, bind and trust` |
| `node --test`（定向） | 0 | `migration-workspace-directory.test.mjs` 4/4；`workspace-changes-apply.test.mjs` 6/6；引擎/worktree/串行/本地 Web 五文件 29/29（0 跳过） |

**脱敏**：本证据仅记录系统与引擎版本、测试名称、相对路径、错误码与判定结果；不含宿主绝对路径、令牌、凭据、数据库文件或用户正文。桌面与 Web 冒烟使用临时目录、临时数据库与本地替身网关，运行产物未纳入版本库。

## 6. 未启用、未验证与剩余风险

- **真实模型推理**：未执行，需在确认外部路由授权与额度后按[产品验收方案](../../../product/05-Test-and-Acceptance.md)补真实双引擎交付与停止证据。
- **文件编辑**：Pi（`--no-tools`）与 Codex（`sandbox: read-only`）均未开放写入；`workspaceWriteSupported=false`，需写入的执行在准备阶段以 `WORKSPACE_EDIT_UNSUPPORTED` 拒绝。写沙箱支持矩阵与工具受控写入留待后续版本。
- **变更集 HTTP**：`/executions/:execution_id/changes*` 未启用，不在 `openapi.v1.json`；本地 Web 不提供回写与恢复界面，变更集仅经 Desktop IPC 使用。
- **本地 Web 限制**：离线 Worker 不执行真实任务；产物预览、复制、另存为 `CAPABILITY_REQUIRED`，浏览器只支持文件上传；仅回环地址。
- **worktree 交互与清理**：未提交改动的三选一未实现（安全默认回退 staging）；撤权后原目录 Git 管理数据的单独授权清理未实现；hooks 强制禁用以 `core.hooksPath` 指向空目录，hook 实际执行路径与外部 filter 的拦截范围按 T06 §9 记录。
- **界面覆盖**：仓库无 React 渲染测试设施；设置页串行策略切换与部分文案由契约、宿主集成与桌面冒烟覆盖，非全交互自动化。
- **平台与工具链**：全部实测仅在 Windows x64 与 Node `v22.23.4` 完成；POSIX 分支、长路径与文件占用语义未在 POSIX 环境验证；发布前需在 Node 24 复跑 `pnpm check` 与桌面冒烟。CI（`.github/workflows/ci.yml`）未提供本次实跑记录，本证据为本机实测。
- **桌面冒烟环境**：需清除宿主注入的 `ELECTRON_RUN_AS_NODE=1`；公开入口为 `pnpm test:e2e:desktop`。本机沙箱对 `wsl.exe` 的附加拦截信息与测试结果无关。

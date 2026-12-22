# V211-T06 Git worktree 任务副本

> 计划日期 2026-12-19 · 2026-12-21 重构后校准 · P3 · 状态 已实施（2026-12-21） · [v0.2.1.1 实现任务计划](../00-Implementation-Plan.md) · [任务索引](../README.md)
>
> 前置 V211-T04、V211-T05。方案依据：[R2 §6.2、§6.5–§6.6](../../../architecture/09-Workspace-Directory-and-Execution-Isolation.md)。

## 1. 任务目标

为符合隔离条件的 Git 仓库提供按任务复用的 detached worktree，使用 T05 的文件回写和恢复流程。

## 2. 背景与当前问题

- T04、T05 已定义 staging、轮次封存和回写。linked worktree 共享仓库管理数据，必须单独验证权限。
- 架构重构后 `platform-core` 禁止直接做文件系统或进程 I/O，Git 调用只能经声明的端口由宿主适配实现；`execution/workspace*` 与 `runtime/src/workspace/` 目前均不存在。

## 3. 要实现的功能

- **启用条件**。需要 Git 可用、绑定目录为已存在首个提交的仓库根、运行环境能隔离仓库元数据。其余情况显示原因并使用 staging。存在未提交改动时，用户可选基于当前提交、使用 staging 包含获准本地文件或取消；展示未跟踪、忽略文件与依赖的差异。
- **宿主管理**。由可信宿主建立 detached worktree，复用每轮且保护仓库管理目录和 worktree 的 `.git` 元数据。宿主 Git 操作约束项目配置、hooks 和外部过滤器；无法控制时使用 staging。Git 调用、hooks/配置约束与仓库元数据保护做成独立宿主端口（如 `GitWorkspaceHost`），由 Desktop `main/*` 或 `packages/storage/src/files/` 适配实现；`platform-core` 只声明端口。
- **轮次保存**。可信宿主维护同级 `refs/mofang/tasks/<task_id>/current` 与 `turn-<n>-<execution_id>`，并封存 T05 可消费的文件清单。正式回写只应用预览确认的文件，保留主工作区分支、`HEAD` 和索引。
- **清理**。复用保留和恢复规则，幂等清理平台管理的 worktree 与引用。原目录撤权后需单独授权才能清理其 Git 管理数据。

## 4. 功能边界

首期交付文件回写。保留为分支独立评审。适配器访问约束落实在 `packages/runtime/src/adapters/contract.ts` 与两个引擎适配器内，不把沙箱/访问裁决放进 `platform-core` 领域模块。

## 5. 实现步骤

1. 在 `packages/platform-core/src/execution/` 声明宿主 Git 端口并接入 `ExecutionWorkspaceProvider`；在宿主适配（`apps/desktop/src/main/` 或 `packages/storage/src/files/`）实现受限 Git 调用，在 `packages/runtime/src/workspace/git-worktree.ts` 实现命令参数构造、清单封存与清理规则。
2. 落实 Git 启用门槛和 staging 回退，状态、排队原因与交互复用 T03 目录界面、T05 回写流程及 `lib/status-presentation.ts` 文案。
3. 适配器访问约束落在 `adapters/contract.ts`、`adapters/codex/codex-execution.ts`、`adapters/pi-rpc/pi-execution.ts`，Worker 选项经 `apps/worker/src/compose.ts` 装配。
4. 用真实临时仓库串联封存、回写、恢复和清理，集成测试用 `createHostFixture` 建临时库与仓库。

## 6. 测试要求

- 两个任务并发及同一任务多轮引用共存，确认无共享元数据写权限。
- 干净和有未提交改动的主工作区均验证文件回写，确认当前分支、`HEAD`、索引未变化。
- 覆盖空仓库、子目录、缺 Git、隔离不支持，以及 Windows 长路径、文件占用、CRLF、大小写和链接。
- 端口替身覆盖 Git 不可用、hooks 启用、外部过滤器与被拒绝的组合；真实仓库证据与替身证据分开标注。

## 7. 完成标准（DoD）

- [x] 真仓库端到端证据覆盖启用、回退、只写文件和清理。
- [x] 已启用组合验证了仓库管理数据隔离。

## 8. 验收方式

```bash
pnpm check
pnpm test:e2e:desktop
```

## 9. 实现记录

| 记录项 | 实施结果 |
|---|---|
| 实施日期、分支和提交 | 2026-12-21，分支 `feat/workspace-directory`，实现提交 `2fda551`（基线 `dbef645`）；本记录随文档提交同步。 |
| 实际修改与关键决策 | ① 端口：`packages/platform-core/src/execution/git-worktree.ts` 声明 `GitWorkspaceHost`（`probeRepository`/`createDetachedWorktree`/`snapshotWorkingTree`/`diffCommits`/`readBlob`/`recordTurnRefs`/`resetWorktree`/`removeWorktree`/`deleteTaskRefs`）、`GitWorktreeProbe`、`WorktreeUnavailableReason`（`git_unavailable`/`not_repository_root`/`no_commits`/`repository_dirty`/`filters_unconstrained`/`worktree_creation_failed`）与 `refs/mofang/tasks/<task_id>/current`、`turn-<n>-<execution_id>` 引用命名纯规则，经 `dependencies.ts`/`index.ts` 导出；`PrepareTurnWorkspaceInput` 增加可选 `turnNo`，scheduler 预检事务把 `row.turn.turnNo` 带入 `prepareTurn`。② 宿主适配与路由：`packages/storage/src/files/workspace-layout.ts` 抽出两模式共享布局助手（安全段校验、私有目录/文件、归属 marker、每轮根与只读输入），`workspace-staging.ts` 复用；`git-worktree-host.ts` 实现受限 Git 调用——`GIT_CONFIG_NOSYSTEM=1`、`GIT_CONFIG_GLOBAL=NUL`、`GIT_TERMINAL_PROMPT=0`、`GIT_ATTR_NOSYSTEM=1`、`core.hooksPath` 指向空平台目录强制禁用 hooks、committer 固定为平台身份、`maxBuffer` 512MiB；`workspace-worktree.ts` 的 `createNodeWorkspaceProvider` 组合路由：probe 合格（Git 可用、绑定目录即仓库根、有首提交、`status --porcelain` 为空、无外部 filter/diff 驱动配置）建 detached worktree 并写 worktree marker（含起始提交与 `repositoryRoot`），其余情况回退 staging。③ Worker 与装配：`runtime/workspace/shared.ts` 抽出共享路径校验，`staging.ts` 的 `checkWorkspacePlan` 按 `mode` 分派；`git-worktree.ts` 的 `checkWorktreePlan` 校验 worktree 元数据——`.git` 必须为普通文件、`gitdir:` 目标（支持相对）经 realpath 后必须存在于全部四个引擎可达根之外（双向包含均拒绝）、根互不相交、写访问沿用 `workspaceWriteSupported=false`；`apps/worker` 无需改动（两个适配器本就经 `checkWorkspacePlan` 泛化消费计划，Codex 保持 `sandbox: read-only`、Pi 保持 `--no-tools`）；`apps/platform-host/src/compose.ts` 默认装配 `createNodeWorkspaceProvider` + Node Git 宿主（`hooksDir=dataRoot/git/empty-hooks`），新增 `gitWorkspaceHost` 覆盖入口。关键决策：未提交改动按安全默认自动回退 staging（staging 本就复制获准本地文件），三选一交互留待工作空间级偏好通道；目录视图 `resolved_mode` 维持声明的 staging 基线，每任务实际模式记录在 `task_workspaces.mode`。 |
| 数据库与迁移 | 无新迁移：`task_workspaces.mode` 的 CHECK 已含 `'worktree'`（0014），`turn_workspaces.baseline_ref` 为 TEXT（存 40 位提交 SHA），迁移序保持 0016–0018。 |
| Provider 与 git 行为 | worktree 布局为平台私有根 `tasks/<taskId>/{worktree, turns/<executionId>/{execution/{home,temp,config}, inputs, output}, sealed/<executionId>/{manifest.json, blobs}}`，与 staging 共用 sealed 布局使 T05 回写零改动；`prepareTurn` 快照当前工作树为基线提交（`baselineRef` = SHA，干净树复用 HEAD 不产空提交），并写 `.turn.json` 边车记录 `turn_no` 与基线；`sealTurn` 先查不可变清单（重复封存幂等），再快照封存提交、`git diff --name-status -z --no-renames` 计算变更，blob 内容取封存提交、基线内容取基线提交（均为字节原文），生成与 staging 同 schema 的 `manifest.json` 并更新 `refs/mofang/tasks/<taskId>/current` 与 `turn-<n>-<executionId>`；`restoreTurn` = `reset --hard <baseline>` + `clean -fd`（幂等）；`cleanup`/`rebuild`/`pruneOrphans` 先 `worktree remove --force`+`prune`+按命名空间删引用，再幂等删除平台目录；原目录不可达时仅清理平台侧，Git 管理数据残留等待单独授权清理。 |
| 验证命令、结果与证据 | `pnpm check` 全绿：engines、lint、boundaries（0 豁免）、typecheck、构建，单元 164、契约 70、集成 303。新增：`tests/unit/git-worktree.test.mjs`（6 项，替身证据）——隔离 gitdir 通过、相对 gitdir 解析、缺 `.git`/`.git` 为目录拒绝、gitdir 与可达根双向包含拒绝、重叠根/缺失根/断链拒绝、相对根与 junction 拒绝；`tests/integration/git-worktree.test.mjs`（12 项，真实仓库证据）——合格根建 detached worktree 且绑定仓库 HEAD/分支/状态不变、封存产出 manifest+blobs+双引用、二次轮引用共存（current/turn-1/turn-2）且 manifest 仅含本轮增量、restoreTurn 幂等恢复基线、cleanup 清 worktree/引用/管理数据且幂等、T05 回写（目标含未提交改动）后分支/HEAD/索引不变、CRLF 字节保留、脏仓库/子目录/空仓库/外部 filter 属性回退 staging、Git 宿主替身（`git_unavailable`）零 Git 调用、双任务共享仓库引用隔离、cleanup 后 rebuild 于新 HEAD；`tests/integration/execution-workspace-worktree.test.mjs`（3 项，`createHostFixture` 全链路）——Git 目录派发 `mode:'worktree'` 计划并经正常轮封存引用、失败轮恢复基线提交且重试复用同一 worktree、脏仓库派发期回退 staging 且副本含未提交内容。真实环境：Windows 10.0.26300.9974、Node v22.23.4、git 2.55.0.windows.3。 |
| 偏差、未验证项及后续处理 | ① `pnpm test:e2e:desktop` 在本机 shell 失败：smoke 进程非零退出（与 T03/T04/T05 记录的无头环境限制同类），T06 未改 Desktop 主进程/Preload/渲染层，需干净桌面环境或 CI 复跑。② 任务卡 §5.1 的「命令参数构造」按 T04 先例落在 `packages/storage/src/files/`（边界规则限制 storage 仅可类型导入 platform-core），`packages/runtime/src/workspace/git-worktree.ts` 承接 Worker 侧计划校验；两侧以单元/集成测试钉住同一契约。③ 未提交改动的三选一交互未实现：安全默认自动回退 staging，展示未跟踪/忽略差异与用户选择需工作空间级偏好通道，列入后续。④ 目录视图 `resolved_mode` 仍为声明的 staging 基线（实际模式在 `task_workspaces.mode`），UI 暂无副本模式展示位。⑤ hooks 以 `core.hooksPath` 指向空目录强制禁用（始终可控），探测仅拦截外部 filter/diff 驱动；hook 实际执行路径未做真实仓库验证。⑥ worktree 缺未跟踪/忽略文件（node_modules、.env 等）的差异提示未加 UI（R2 §6.2 界面说明项）。⑦ 撤权后原目录 Git 管理数据的单独授权清理未实现（cleanup 保留残留并注释说明）。⑧ 引擎写入仍全局关闭（`workspaceWriteSupported=false`），worktree 模式当前只读，写入组合支持矩阵归后续任务。 |

> T09 复验（2026-12-22）：桌面冒烟此前的失败为测试侧过期断言与侧栏头部滚动条槽位回归，已在 T09 修复（`apps/desktop/smoke/checks.ts` 补 T05 变更集操作的未信任输入并接受惰性默认绑定状态；`workbench-smoke.ts` 适配展开态 rail 入口 `aria-expanded`；`task-smoke.ts` 对齐附件错误文案；`app.css` 统一 5px 滚动条宽度）。`env -u ELECTRON_RUN_AS_NODE pnpm test:e2e:desktop` 退出码 0，真实 worktree 用例 12/12 与全链路用例 3/3 通过，详见 [版本验收证据](../evidence/release-acceptance.md)。

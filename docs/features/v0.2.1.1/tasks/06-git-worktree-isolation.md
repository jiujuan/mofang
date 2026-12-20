# V211-T06 Git worktree 任务副本

> 计划日期 2026-12-19 · 2026-12-21 重构后校准 · P3 · 状态 待实施 · [v0.2.1.1 实现任务计划](../00-Implementation-Plan.md) · [任务索引](../README.md)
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

- [ ] 真仓库端到端证据覆盖启用、回退、只写文件和清理。
- [ ] 已启用组合验证了仓库管理数据隔离。

## 8. 验收方式

```bash
pnpm check
pnpm test:e2e:desktop
```

## 9. 实现记录

| 记录项 | 实施结果 |
|---|---|
| 实施日期、分支和提交 | 待实施。 |
| 实际修改与关键决策 | 待实施。 |
| Provider 与 git 行为 | 待实施（含宿主 Git 端口与实现落点）。 |
| 验证命令、结果与证据 | 待实施。 |
| 偏差、未验证项及后续处理 | 待实施。 |

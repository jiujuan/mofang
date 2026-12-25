# Platform Core 领域依赖环修复 · platform-core-dependency-cycles

> 2026-12-25 · 审计与修复方案（第 1～4 步已全部实施） · 适用 `packages/platform-core`

本目录记录对 `packages/platform-core/src` 依赖环问题的完整检查结论与修复方案。它是对 [目录架构设计 05](../../architecture/05-Platform-Core-Structure.md) 和 [arch-refactor](../arch-refactor/README.md) 的延续补充：AR-T07 已消除「领域层反向导入 `application/`」，但包内仍存在类型依赖环和 `tasks ↔ execution` 领域级双向耦合，而当时的边界检查工具未覆盖依赖环。

> 相关专项：[Repository 状态机与业务规则修复](../repository-state-rules/README.md)（已独立成目录，记录仓储业务规则审计、修复方案与 Task 执行文档）。

审计基线为提交 `418ff9f` 的工作区。修复已在分支 `fix/platform-core-dependency-cycles` 分步落地：
- 第 1 步（类型归属 Repo 文件）：提交 `a257879`，消除全部不经过 `dependencies.ts` 的独立环。
- 第 2 步（6 个领域文件窄化 `tx` + `InputObjectStore` 下沉到 `workspaces/input-ref.ts`）：提交 `1873388`，文件级全类型环（35 个）全部归零，`dependencies.ts` 不再引用 `application/`。
- 第 3 步（`task-policy.ts` 直引 contracts、`taskQueueWait` 上移 `application/task-queue-wait.ts`）：提交 `405883a`，`tasks` 对 `execution` 的导入归零，领域级 value 依赖收敛为单向 `execution → tasks`。
- 第 4 步（边界检查防回归）：在 `tooling/boundaries/check.mjs` 新增 `platform-core/no-file-cycle`（文件级全类型环 Tarjan SCC 检测）与 `platform-core/tasks-no-execution-import`，0 基线豁免，并补齐单测与架构文档 04/05 表述。

## 1. 结论摘要

| 检查维度 | 结果 | 说明 |
|---|---|---|
| 运行时值依赖（源码 value import / 编译后 `dist/*.js`） | **无环（0 个 SCC）** | `tsconfig.base.json` 开启 `verbatimModuleSyntax`，`import type` 编译时被完全擦除，现阶段不会触发 ESM 循环初始化报错 |
| 文件级全类型依赖（含 `import type` / `export type`） | **有环：1 个 19 文件 SCC，含 35 个简单环** | 长度 2～8；27 个经过根目录 `dependencies.ts` 枢纽，8 个不经过它 |
| 领域级 value 依赖（目录间双向运行时耦合） | **有 1 个二元环：`execution ↔ tasks`** | 由 5 条跨目录 value 导入边构成；因落在不同文件对而未在文件级闭合，属脆弱平衡 |
| 领域级全类型依赖 | **1 个 12 目录大 SCC，191 个简单环** | 包含 `application` 和根目录；与文件级环同源，按根因拆边即可收敛，不需逐路径处理 |
| 既有边界规则（领域不导 application、kernel 边界） | **通过（0 违规）** | AR-T07 已清零领域对应用层的导入；问题在 `tooling/boundaries/check.mjs` 未做环检测 |

## 2. 文档索引

| 文件 | 内容 |
|---|---|
| [01 依赖环审计](./01-Dependency-Cycle-Audit.md) | 审计方法与口径、19 文件 SCC 全量成员与内部边、35 个简单环完整闭环清单、领域级 `execution ↔ tasks` 环与 12 目录 SCC、跨域引用统计、根因分析 |
| [02 拆环修复方案](./02-Cycle-Fix-Plan.md) | 第 1～4 步精确到文件与类型的修改步骤（含替换代码示例）、兼容性与 re-export 策略、模拟验证结果、边界检查防回归规则、验证命令与风险 |

## 3. 修复路线概览

修复方向遵循 [05 §4.2](../../architecture/05-Platform-Core-Structure.md)：「领域内部直接引用本领域的 Repo 类型，不经过汇总入口反向导入」「应用操作只接收实际需要的能力」。利用 TypeScript 结构化类型特性收窄函数参数类型，调用方继续传完整 `LocalTransaction` 即可，业务行为零变化。

1. **第 1 步 · 类型归属 Repo 端口文件（4 组归位）**：`TaskOverviewFilterTab`、`AcceptedTurnInput`、`DeliveryCompletionPlan`、`ExecutionTransitionPlan` 移到各自消费它们的 Repo 文件，原文件用 `export type { ... } from` 再导出保持外部导入不变。切断 4 条内部互导边，消除全部 8 个不含 `dependencies.ts` 的独立环。
2. **第 2 步 · 切断 `dependencies.ts` 反向枢纽**：6 个核心环节领域文件（`context-repo`、`delivery-transition`、`transition`、`workspace-provider`、`tool-catalog`、`local-identity`）改用窄结构类型、不再导入 `dependencies.ts`；`InputObjectStore` 从 `application/upload-input.ts` 移到 `workspaces/input-ref.ts`，消除 `dependencies.ts → application` 的根层反向边。完成后文件级全类型 SCC 为 **0**。
3. **第 3 步 · 领域方向收敛为 `execution → tasks` 单向**：`task-policy.ts` 的执行状态谓词改从 `@mofang/contracts/public` 直接导入；`taskQueueWait` 从 `tasks/task-view.ts` 上移到 `application/task-queue-wait.ts`。完成后 `tasks` 不再导入 `execution`，领域级 value 环归零。
4. **第 4 步 · 防回归**：在 `tooling/boundaries/check.mjs` 增加 `platform-core/no-file-cycle`（全类型文件图 Tarjan SCC，0 豁免）与 `platform-core/tasks-no-execution-import` 两条规则，并补 `tests/unit/boundaries.test.mjs` 用例。

## 4. 预期验证命令（实施后执行）

```bash
pnpm check:boundaries
pnpm typecheck
pnpm test
# 按仓库规范可选的最终回归（本次不改界面与 IPC）：
pnpm test:e2e:desktop
```

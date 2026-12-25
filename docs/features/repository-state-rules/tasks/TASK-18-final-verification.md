# TASK-18 全量回归、契约核对与交付验收

> 所属专项：[Repository 状态机与业务规则修复](../README.md) · 所属阶段：Phase 6 防回归守护、文档同步与最终验收 · 状态：**待执行**

> 开始前请阅读共享规则：[§0 源码复核校准说明](../03-Repository-State-Rules-Task-Execution.md#0-源码复核校准说明执行前必读) · [§1 全局执行纪律与技术约束](../03-Repository-State-Rules-Task-Execution.md#1-全局执行纪律与技术约束) · [§2 依赖图与阶段门禁](../03-Repository-State-Rules-Task-Execution.md#2-task-依赖图与并行分组)

---

**元信息**
- 依赖：TASK-17｜提交：若全部无改动则不产生提交；若修漏则 `fix: address repository rule refactor regressions`

**执行步骤与命令（逐条执行并保存结果）**
1. `git status --short` 确认没有临时文件、本地数据库、构建配置误改。
2. `pnpm api:export && git diff --exit-code -- tests/fixtures/contracts/v1.json`：确认公开契约样本零变化（同时跑契约测试：`pnpm test:contracts`）。
3. `git diff --stat` 核对 `packages/storage` 下 schema/迁移目录无改动（预期 0 个 SQL 迁移文件变更）。
4. 运行完整门禁：`pnpm check`（必须全绿，含 lint、边界、typecheck、build、unit、contracts、integration）。
5. 运行桌面冒烟：`pnpm test:e2e:desktop`。
   - 若通过，记录结果；
   - 若因当前环境已知 Electron 启动问题失败，记录完整报错并与 TASK-00 基线现象比对，在交付说明中明确标注「桌面 e2e 未在本环境完成验证，需在可用 Electron 环境复跑」，**不得写成已通过**。
6. 对照 [03 文档 §4「冻结项最终核对表」](../03-Repository-State-Rules-Task-Execution.md#4-交付前冻结项最终核对表c-类与契约不变量) 逐项确认未被暗改。

---

**导航**：[任务索引](./README.md) · [上一任务 TASK-17](./TASK-17-storage-purity-guard.md) · [总览与全局规则](../03-Repository-State-Rules-Task-Execution.md)

# TASK-00 基线核对与全量检查

> 所属专项：[Repository 状态机与业务规则修复](../README.md) · 所属阶段：Phase 0 基线与特征测试冻结 · 状态：**待执行**

> 开始前请阅读共享规则：[§0 源码复核校准说明](../03-Repository-State-Rules-Task-Execution.md#0-源码复核校准说明执行前必读) · [§1 全局执行纪律与技术约束](../03-Repository-State-Rules-Task-Execution.md#1-全局执行纪律与技术约束) · [§2 依赖图与阶段门禁](../03-Repository-State-Rules-Task-Execution.md#2-task-依赖图与并行分组)

---

**元信息**
- 依赖：无｜类型：只读验证｜提交：无

**步骤**
1. 执行 `git status --short` 和 `git rev-parse --short HEAD`。若有用户未提交改动，保留且不纳入后续提交；预期基线提交为 `645cb0b` 或其后继提交。
2. 执行 `pnpm check`，记录通过时的测试数量（当前参考基线：单元 249、契约 92、集成 358 左右，以实际输出为准）。
3. 运行 `pnpm test:e2e:desktop` 确认当前环境基线；若因本机 Electron 启动环境问题失败，记录完整报错特征，作为后续交付对照，不在本专项中修环境。

**验收标准**
- `pnpm check` 通过；基线结果已记录，工作区无意外修改。

---

**导航**：[任务索引](./README.md) · [下一任务 TASK-01](./TASK-01-behavior-baseline-tests.md) · [总览与全局规则](../03-Repository-State-Rules-Task-Execution.md)

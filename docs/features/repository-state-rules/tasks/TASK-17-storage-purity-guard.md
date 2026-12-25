# TASK-17 仓储纯度防回归守护与架构文档同步

> 所属专项：[Repository 状态机与业务规则修复](../README.md) · 所属阶段：Phase 6 防回归守护、文档同步与最终验收 · 状态：**待执行**

> 开始前请阅读共享规则：[§0 源码复核校准说明](../03-Repository-State-Rules-Task-Execution.md#0-源码复核校准说明执行前必读) · [§1 全局执行纪律与技术约束](../03-Repository-State-Rules-Task-Execution.md#1-全局执行纪律与技术约束) · [§2 依赖图与阶段门禁](../03-Repository-State-Rules-Task-Execution.md#2-task-依赖图与并行分组)

---

**元信息**
- 依赖：TASK-03～TASK-16 全部完成｜提交：`test: guard storage against business rule regressions`

**1. 新增针对性防回归单测**：`tests/unit/storage-rule-purity.test.mjs`（用 `node:fs` 读源码，不连 SQLite、无第三方依赖）
断言以下精确业务推导标志不出现在对应仓储文件中（避免宽泛字符串误报，聚焦已移除的规则特征）：
- `packages/storage/src/sqlite/deliveries-repo.ts`：
  - 不含 `'candidate_persistence_failed'`、`'publish_failed'`、`'settled_with_final_answer'`；
  - 不含 `allowed_actions`；
  - 不含 `digest_verified:`（验证 JSON 由领域传入）；
  - 不含 `status: 'delivered'`（turn patch 来自 plan）；
  - 不含 `export function mediaTypeOf`。
- `packages/storage/src/sqlite/approvals-repo.ts`：
  - 不含 `'approval_timed_out'`、`'execution_stopped'`。
- `packages/storage/src/sqlite/tasks-repo.ts`：
  - 不含 `'task.accepted'`（初始事件由 plan 传入）；
  - 不含 `dedupeKey: 'initial'`（初始命令由 plan 传入）。
- `packages/platform-core/src/dependencies.ts` 与边界检查配合：`pnpm check:boundaries` 已保证 storage `import type`、无文件环、`tasks` 不导 `execution`，单测无需重复实现 Tarjan。

**2. 架构文档同步（只改表述，不改架构规则）**
- 查看 `docs/architecture/04-Project-Structure.md` 中关于 `storage` / Repository 职责的段落（§5.1.2/5.1.4 附近），补充一句：跨聚合与状态相关的目标状态补丁、前置过滤和条件期望由 `platform-core` 领域 Plan/Precondition 提供，仓储只做条件 UPDATE 并检查 `changes`。
- 查看 `docs/architecture/05-Platform-Core-Structure.md` 领域模块表（若有各目录模块列表），补充新增的 `execution/command-phase.ts`、`execution/evidence-transition.ts`、`execution/lease-policy.ts`、`governance/approval-policy.ts`、`delivery/delivery-policy.ts` 与既有 `turn-transition.ts` 新增工厂的职责说明。
- 更新 `docs/features/repository-state-rules/02-Repository-State-Rules-Fix-Plan.md` 与本目录 `README.md` 的状态为「已实施」并填写提交号（若 `TASK-18` 尚未跑完，先标「代码已落地，待最终回归」）。

**验证命令**
```bash
pnpm build && node --test tests/unit/storage-rule-purity.test.mjs tests/unit/boundaries.test.mjs
pnpm check:boundaries && pnpm lint
```

---

**导航**：[任务索引](./README.md) · [上一任务 TASK-16](./TASK-16-tool-decision-rules.md) · [下一任务 TASK-18](./TASK-18-final-verification.md) · [总览与全局规则](../03-Repository-State-Rules-Task-Execution.md)

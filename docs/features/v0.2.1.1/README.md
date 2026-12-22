# Mofang Desktop v0.2.1.1

本目录记录 Mofang Desktop v0.2.1.1 的规划与开发材料，用于落地[工作空间目录绑定与执行隔离技术方案](../../architecture/09-Workspace-Directory-and-Execution-Isolation.md)与 [ADR-0004 基础设施评估](../../ADR/ADR-0004-Infrastructure-Assessment-and-Application-Modules.md)。

v0.2.1.1 按 R2 分阶段交付本地目录能力。Desktop 先完成版本化绑定、信任与撤权，再交付按任务复用的 staging 副本和每轮独立运行目录。文件变更按轮封存，用户预览确认后可回写，并保留中断恢复记录。Git worktree、`serial` 串行副本和本地 Web 依次启用。

> 版本号说明：仓库包版本仍为 `0.1.0`，`v0.2.1.1` 为文档层面的实施批次号，紧接 [v0.2.1](../v0.2.1/v0.2.1-dev-roadmap.md) 之后；代码基线为当前主干 `6811827`（已合入 AR-T06–AR-T15 架构重构，并含 [v0.2.2](../v0.2.2/v0.2.2-dev-roadmap.md) 已完成的本地角色权限、工具策略与审批，以及进行中的 v0.2.2 剩余任务）。与 v0.2.2 并行推进时，数据库迁移按实际生成顺序编号，不手工改写已发布迁移。
>
> 2026-12-21 校准：计划、路线图与任务卡已按 [架构重构完成状态](../arch-refactor/README.md) 更新落点、登记方式和实施约束。T02 开工前先完成 [T01 §9.1 口径校准](./tasks/01-contracts-and-migration.md)。

## 文档索引

- [v0.2.1.1 开发路线图](./v0.2.1.1-dev-roadmap.md) — 版本口径、基线、方案要点、范围与优先级、技术模块评估、后置范围、验收与风险。
- [v0.2.1.1 实现任务计划](./00-Implementation-Plan.md) — 拆分为 V211-T01 至 V211-T09 共 9 个可独立实施的任务，含重构后约束、依赖、执行顺序、落点、工作包映射与验收约定。
- [v0.2.1.1 发布验收证据](./evidence/release-acceptance.md) — 环境与版本、逐项验收矩阵、真实引擎许可范围、迁移兼容与回写恢复断言、命令读数与未验证风险。
- [任务目录](./tasks/) — 每个任务的目标、背景、功能、边界、步骤、测试、DoD 与验收方式；完成后在 §9 填写实施记录。
- [工作空间目录绑定与执行隔离技术方案](../../architecture/09-Workspace-Directory-and-Execution-Isolation.md) · [ADR-0004 基础设施评估与领域模块边界](../../ADR/ADR-0004-Infrastructure-Assessment-and-Application-Modules.md) — 方案与决策来源。
- [v0.2.1 版本规划](../v0.2.1/v0.2.1-dev-roadmap.md) · [v0.2.2 开发路线图](../v0.2.2/v0.2.2-dev-roadmap.md) — 基线来源。

## 任务索引

| 编号 | R2 阶段 | 任务与交付 | 直接前置 | 状态 |
|---|---|---|---|---|
| V211-T01 | P1 | [目录绑定契约、迁移与兼容读取](./tasks/01-contracts-and-migration.md) | 无 | 已完成（§9.1 口径校准已随 T02/T05 关闭；桌面冒烟由 T03/T09 验证） |
| V211-T02 | P1 | [工作空间目录领域与用例](./tasks/02-workspace-directory-domain.md) | T01 | 已实施（2026-12-21） |
| V211-T03 | P1 | [宿主目录选择能力与工作空间界面](./tasks/03-directory-host-and-ui.md) | T02 | 已实施（2026-12-21） |
| V211-T04 | P2 | [任务副本与 staging 执行隔离](./tasks/04-execution-workspace-staging.md) | T01、T02 | 已实施（2026-12-21） |
| V211-T05 | P2 | [每轮变更集、确认回写与中断恢复](./tasks/05-changeset-and-apply.md) | T04 | 已实施（2026-12-21） |
| V211-T06 | P3 | [Git worktree 任务副本](./tasks/06-git-worktree-isolation.md) | T04、T05 | 已实施（2026-12-21；T09 复验桌面冒烟通过） |
| V211-T07 | P4 | [serial 串行副本策略](./tasks/07-serial-workspace-scheduling.md) | T02、T04、T05 | 已实施（2026-12-22；T09 复验桌面冒烟通过） |
| V211-T08 | P5 | [本地 Web 目录选择与信任接口](./tasks/08-local-web-directory-host.md) | T02、T03 | 已实施（2026-12-22；T09 复验回环、身份与 37 路径 OpenAPI） |
| V211-T09 | 发布门禁 | [端到端验收与文档同步](./tasks/09-acceptance-and-docs.md) | T01–T08 | 已实施（2026-12-22，发布门禁通过） |

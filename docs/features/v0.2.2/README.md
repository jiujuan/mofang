# Mofang Desktop v0.2.2

本目录记录 Mofang Desktop 第四个迭代版本 v0.2.2 的规划与开发材料。

v0.2.2 定位为 **V1.0 首版从“能跑通纯文本任务”走向“能完成真实文件任务、可受控试点”的版本**。基线为 v0.2.1（失败可恢复、来源可核查、任务搜索、停止生成、引擎兼容契约制与未完成轮次续接上下文已落地；受限预览待收尾；真实推理仍受限）。本版补齐试点最关键的三项 P0：受控工具与单次确认最小闭环、本地角色与权限（单账户多角色）、Agent 中心最小闭环；并把运行环境面板、工作台总览与任务筛选、受限预览与空间归档列为 P1 增强；真实推理与试点验收作为发布门禁。V1.1 多 Agent 协作与 V1.2 企业治理不在本版范围。

## 文档索引

- [v0.2.2 开发路线图](./v0.2.2-dev-roadmap.md) — 版本口径、v0.2.1 基线、范围决策、P0 / P1、技术模块评估、后置范围、验收与风险。
- [v0.2.2 UI 设计](./ui-design.md) — 信息架构、左轨“管理”入口与管理侧栏、角色可见性、各功能页面布局、状态与交互约定。
- [v0.2.2 实现任务计划](./00-Implementation-Plan.md) — 拆分为 V22-T01 至 V22-T12 共 12 个可独立实施的任务，含依赖、执行顺序、工作包映射与验收约定。
- [任务目录](./tasks/) — 每个任务的目标、背景、功能、边界、步骤、测试、DoD 与验收方式；完成后在 §9 填写实施记录。
- [v0.2.2 发布验收](./evidence/release-acceptance.md) — V22-T12 环境、验收矩阵、真实推理未验证项、命令结果与剩余风险。
- [v0.2.1 版本规划](../v0.2.1/v0.2.1-dev-roadmap.md) · [v0.2.0 开发路线图](../v0.2.0/v0.2.0-dev-roadmap.md) — 基线来源与已验收证据。

## 任务索引

| 编号 | 优先级 | 任务 | 直接前置 | 状态 |
|---|---|---|---|---|
| V22-T01 | P0 | [本地角色模型与权限裁决](./tasks/01-local-roles-and-authorization.md) | 无 | 已完成 |
| V22-T02 | P0 | [管理区导航壳层与角色切换](./tasks/02-management-shell-and-role-switch.md) | T01 | 已完成 |
| V22-T03 | P0 | [工具目录、Agent 绑定与策略决定](./tasks/03-tool-catalog-and-policy.md) | 无 | 已完成 |
| V22-T04 | P0 | [受控工具执行与双引擎适配](./tasks/04-controlled-tool-execution.md) | T03 | 已完成 |
| V22-T05 | P0 | [单次确认、过期复核与审计](./tasks/05-single-confirmation-and-audit.md) | T01、T04 | 已完成 |
| V22-T06 | P0 | [工具调用与确认界面](./tasks/06-tool-and-approval-ui.md) | T02、T05 | 已完成 |
| V22-T07 | P0 | [Agent 草稿、发布校验与停用](./tasks/07-agent-draft-publish-disable.md) | T01 | 已完成 |
| V22-T08 | P0 | [Agent 中心管理界面](./tasks/08-agent-center-ui.md) | T02、T07 | 已完成 |
| V22-T09 | P1 | [能力与运行环境面板](./tasks/09-runtime-health-panel.md) | T02 | 已完成 |
| V22-T10 | P1 | [工作台总览与任务筛选](./tasks/10-workbench-overview-and-filters.md) | T02、T05 | 已完成 |
| V22-T11 | P1 | [受限预览增强与空间归档](./tasks/11-restricted-preview-and-archive.md) | 无 | 已完成 |
| V22-T12 | 门禁 | [真实推理与试点验收](./tasks/12-real-inference-and-acceptance.md) | T01–T11 | 已实施（真实推理未验证） |

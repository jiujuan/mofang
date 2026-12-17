# Mofang Desktop v0.2.1

本目录记录 Mofang Desktop 第三个迭代版本 v0.2.1 的规划与开发材料。

v0.2.1 定位为 **V1.0 首版的试点加固小版本**：v0.2.0 的 12 个任务已全部完成，[双引擎发布验收](../v0.2.0/evidence/release-acceptance.md)的结论是「离线与打包通过，真实推理受限」。本版在该基线上补两类能力——失败轮次可恢复、执行上下文来源可查；运行诊断、会话关闭、任务搜索与受限在线预览为条件选入的 P1，不构成发布门禁；V21-T08 引擎兼容契约制已完成（Magpie 试点、Pi / Codex 推广与配置单一源生成）；V1.1 多 Agent 协作不在本版本范围。

## 文档索引

- [v0.2.1 开发路线图](./v0.2.1-dev-roadmap.md) — 版本口径、v0.2.0 已验收基线、P0/P1 范围、技术模块评估、后置范围、验收与风险。
- [v0.2.1 实现任务计划](./00-Implementation-Plan.md) — 拆分为 V21-T01 至 V21-T07 共 7 个可独立实施的任务，V21-T08 引擎兼容契约制已完成（Magpie 试点、Pi / Codex 推广与配置单一源生成），含依赖、执行顺序、工作包映射与验收约定。
- [任务目录](./tasks/) — 每个任务的目标、背景、功能、边界、步骤、测试、DoD 与验收方式；完成后在 §9 填写实施记录。
- [v0.2.0 双引擎发布验收](../v0.2.0/evidence/release-acceptance.md) — 本版基线，含真实推理受限与授权缺口记录。

## 任务索引

| 编号 | 优先级 | 任务 | 直接前置 | 状态 |
|---|---|---|---|---|
| V21-T01 | P0 | [同轮重跑执行与尝试约束](./tasks/01-same-turn-rerun.md) | 无 | 已完成 |
| V21-T02 | P0 | [失败任务重试入口与界面](./tasks/02-retry-entry-and-ui.md) | T01 | 已完成（桌面冒烟未验证） |
| V21-T03 | P0 | [上下文来源浏览](./tasks/03-context-provenance-browser.md) | 无 | 已完成（桌面冒烟未验证） |
| V21-T04 | P1 | [运行诊断摘要](./tasks/04-runtime-diagnostics.md) | 无 | 已完成（桌面冒烟未验证） |
| V21-T05 | P1 | [会话关闭](./tasks/05-session-close.md) | T02 | 已取消（改为输入框停止生成入口） |
| V21-T06 | P1 | [任务搜索](./tasks/06-task-search.md) | 无 | 条件选入 |
| V21-T07 | P1 | [受限在线预览增强](./tasks/07-restricted-preview.md) | 无 | 条件选入 |
| V21-T08 | 已选入 | [引擎兼容契约制（Magpie 试点与配置单一源）](./tasks/08-engine-config-single-source.md) | 无 | 已完成 |
| V21-T09 | 已选入 | [未完成轮次的续接上下文](./tasks/09-failed-turn-continuation-context.md) | T01 | 已完成（桌面冒烟未验证） |

# Mofang Desktop v0.2.0

本目录记录 Mofang Desktop 第二个迭代版本 v0.2.0 的规划与后续开发材料。

完整范围、功能清单、验收要点与风险见 [v0.2.0 开发路线图](./v0.2.0-dev-roadmap.md)。该文档把 v0.1 先导之后的产品 V1.0 首版承接范围整理为可执行的版本计划，核心为四项 P0 能力：原任务多轮会话、同空间并发、附件输入与 Codex 第二引擎。

## 文档索引

- [v0.2.0 开发路线图](./v0.2.0-dev-roadmap.md) — 版本口径、v0.1 基线、P0 核心、配套必做、技术模块评估、后置范围、验收与风险。
- [v0.2.0 实现任务计划](./00-Implementation-Plan.md) — 把路线图拆分为 V02-T01 至 V02-T12 共 12 个可独立实施的开发任务，含依赖图、执行顺序、工作包映射与验收约定。
- [任务目录](./tasks/) — 每个任务的目标、背景、功能、边界、实现步骤、测试要求、DoD 与验收方式；完成后在 §9 填写实施记录。
- [v0.2.0 双引擎发布验收](./evidence/release-acceptance.md) — MVP-16/21/22/23/C11 用例映射、离线回归、打包冒烟与真实引擎受限记录。

## 任务索引

| 编号 | 任务 | 前置 |
|---|---|---|
| V02-T01 | [首发/续聊契约、轮次数据模型与上下文快照 v2](./tasks/01-contracts-and-data-model.md) | 无 |
| V02-T02 | [Task 领域模型、续聊受理与未结案约束](./tasks/02-task-domain-and-continue.md) | T01 |
| V02-T03 | [上下文装配与快照模块（context）](./tasks/03-context-assembly-and-snapshot.md) | T01、T02 |
| V02-T04 | [调度器与系统/空间/引擎三维多名额并发](./tasks/04-scheduler-and-concurrency.md) | T01、T02 |
| V02-T05 | [最小 Agent 发布版本与固定绑定](./tasks/05-minimal-agent-release.md) | T01 |
| V02-T06 | [附件上传与受控输入引用](./tasks/06-attachments-and-input-refs.md) | T01、T03 |
| V02-T07 | [执行事件、时间线与按轮投影](./tasks/07-events-and-timeline.md) | T02、T04 |
| V02-T08 | [按执行号停止、超时与人工核查](./tasks/08-stop-timeout-and-review.md) | T04、T07 |
| V02-T09 | [按轮交付清单、重传与来源链](./tasks/09-per-turn-delivery-and-provenance.md) | T02、T07 |
| V02-T10 | [Codex App Server 适配器与双引擎 Worker](./tasks/10-codex-adapter-and-dual-engine.md) | T03、T04、T08 |
| V02-T11 | [工作台多轮会话、附件与按轮交付](./tasks/11-workbench-multiturn-and-attachments.md) | T06、T07、T09、T10 |
| V02-T12 | [双引擎验收、迁移与发布](./tasks/12-dual-engine-acceptance-and-release.md) | T05、T11（已验收，真实推理受限） |

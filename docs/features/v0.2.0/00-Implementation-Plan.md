# Mofang Desktop v0.2.0 实现任务计划

> 2026-12-15 · 计划稿 · 基线为 Desktop MVP v0.1.0 · [版本路线图](./v0.2.0-dev-roadmap.md) · [任务索引](#2-任务索引)
>
> 本计划把 [v0.2.0 开发路线图](./v0.2.0-dev-roadmap.md) 的 P0 四项核心、配套必做与技术模块评估拆成可独立实施的开发任务（V02-T01 至 V02-T12）。需求编号沿用[产品需求](../../product/01-Product-Requirements.md)，工作包对应[研发实施计划](../../product/04-Implementation-Plan.md)，验收用例见[测试验收方案](../../product/05-Test-and-Acceptance.md)。

## 1. 计划范围与原则

- **范围**以路线图 §3、§4 为准：原任务多轮会话、同空间并发、附件输入、Codex 第二引擎，以及按轮交付、事件时间线、按执行停止、最小 Agent 发布四项配套。
- **技术模块**按路线图 §5 结论：新增 context 装配/快照模块；不建独立 memory 模块；补 `tasks/task.ts` 领域模型；演进 `execution/task-queue.ts` 为 scheduler + 名额，不建独立队列服务/表，优先级后置。
- **任务可独立验证**：每个任务包含目标、背景、功能、边界、实现步骤、测试要求、完成标准（DoD）与验收方式；完成后在 §9 填写实施记录。
- **沿用 v0.1 工程约束**：TypeScript strict、Zod 契约、pnpm / Turborepo；Host 裁决权限与状态，Worker 持有引擎进程；事务内不等待网络、进程、文件或人工操作；公共契约变更同步 v1 样本与兼容性用例。

## 2. 任务索引

编号用于追踪，前置列决定开发顺序。状态以各任务 §9 实际记录为准，完成后同步本表。

| 编号 | 任务与交付 | 直接前置 | 状态 |
|---|---|---|---|
| V02-T01 | [首发/续聊契约、轮次数据模型与上下文快照 v2](tasks/01-contracts-and-data-model.md) | 无 | 已完成 |
| V02-T02 | [Task 领域模型、续聊受理与未结案约束](tasks/02-task-domain-and-continue.md) | T01 | 已完成 |
| V02-T03 | [上下文装配与快照模块（context）](tasks/03-context-assembly-and-snapshot.md) | T01、T02 | 已完成 |
| V02-T04 | [调度器与系统/空间/引擎三维多名额并发](tasks/04-scheduler-and-concurrency.md) | T01、T02 | 已完成 |
| V02-T05 | [最小 Agent 发布版本与固定绑定](tasks/05-minimal-agent-release.md) | T01 | 已完成 |
| V02-T06 | [附件上传与受控输入引用](tasks/06-attachments-and-input-refs.md) | T01、T03 | 已完成 |
| V02-T07 | [执行事件、时间线与按轮投影](tasks/07-events-and-timeline.md) | T02、T04 | 已完成 |
| V02-T08 | [按执行号停止、超时与人工核查](tasks/08-stop-timeout-and-review.md) | T04、T07 | 已完成 |
| V02-T09 | [按轮交付清单、重传与来源链](tasks/09-per-turn-delivery-and-provenance.md) | T02、T07 | 已完成 |
| V02-T10 | [Codex App Server 适配器与双引擎 Worker](tasks/10-codex-adapter-and-dual-engine.md) | T03、T04、T08 | 已完成 |
| V02-T11 | [工作台多轮会话、附件与按轮交付](tasks/11-workbench-multiturn-and-attachments.md) | T06、T07、T09、T10 | 已完成 |
| V02-T12 | [双引擎验收、迁移与发布](tasks/12-dual-engine-acceptance-and-release.md) | T05、T11 | 已验收（离线与发布通过，真实推理受限） |

## 3. 依赖关系

```mermaid
flowchart LR
    T01 --> T02
    T01 --> T04
    T01 --> T05
    T02 --> T03
    T02 --> T04
    T02 --> T07
    T02 --> T09
    T03 --> T06
    T03 --> T10
    T04 --> T07
    T04 --> T08
    T04 --> T10
    T07 --> T08
    T07 --> T09
    T07 --> T11
    T06 --> T11
    T08 --> T10
    T09 --> T11
    T10 --> T11
    T05 --> T12
    T11 --> T12
```

## 4. 建议执行顺序

1. **第 1 波 · 地基**：T01 契约与数据模型 → T02 Task 领域与续聊受理 → T03 上下文装配与快照、T04 调度器与多名额并发；T05 最小 Agent 发布版本可与 T02/T03 并行。
2. **第 2 波 · 能力闭环**：T06 附件输入 → T07 事件与时间线 → T08 停止/超时/核查 → T09 按轮交付与来源链。
3. **第 3 波 · 双引擎与界面**：T10 Codex 适配器与双引擎 Worker → T11 工作台多轮会话、附件与按轮交付。
4. **第 4 波 · 验收发布**：T12 双引擎验收、迁移与发布。

前一波未完成时，后一波可先用固定样本与模拟适配器开发，但不得在验收中把模拟结果计为真实通过。

## 5. 工作包与需求映射

| 工作包 | 承接任务 | 关键需求 |
|---|---|---|
| W00 基础工程 | T01、T12 | 首发 / 续聊契约、迁移、测试样本、模拟引擎 |
| W01 身份授权 | T02、T06、T08、T09 | 续聊、附件、按轮文件、撤权与审计（IAM-001 ~ 003） |
| W02 Agent 与配置 | T05 | 最小发布版本、模型与交付清单绑定（AG-004 / 005 / 010） |
| W03 工作台与输入 | T11 | 多轮会话、附件上传、按轮文件入口（WB-008、IN-001） |
| W04 受理与调度 | T02、T04、T07 | 续聊受理、多名额、瞬态隔离、上下文快照（EX-001 / 003 / 004 / 015、WS-007） |
| W05 双适配器 | T10 | Codex App Server 适配器，与 Pi 共用契约（RT-002 / 003 / 005 / 007） |
| W06 事件与详情 | T07 | 事件入库、回放、时间线、断线续传（EV-001 / 003 ~ 006） |
| W07 停止与核查 | T08 | 按执行停止、排队取消、超时、人工核查（EX-008 / 012 / 013 / 014） |
| W09 产物交付 | T09 | 按轮清单、重传、来源链、基础校验（DL-001 / 002、AR-001 / 002 / 006 / 009） |
| W11 发布与试点 | T12 | 汇总回归、兼容报告、双引擎试点证据 |

## 6. 技术模块落点

| 技术项 | 结论 | 落点 | 承接任务 |
|---|---|---|---|
| Context 上下文管理 | 独立职责模块，引擎无关 | `packages/platform-core/src/context/` + `snapshots(kind='context', schema_version)` | T01、T03 |
| Memory 记忆管理 | 不建独立模块，仅任务内会话历史 | `turns` / `messages` / `snapshots(context)` | T01、T07 |
| Task 领域定义 | 补领域模型文件，不新建包 | `packages/platform-core/src/tasks/task.ts`、`task-policy.ts` | T02 |
| Queue / 调度 | 不建独立队列服务/表；演进为 scheduler + 名额 | `packages/platform-core/src/execution/scheduler.ts`、`lease.ts` | T04 |

## 7. 验收与风险

- 对应产品验收 **MVP-16、MVP-21 ~ MVP-23、C11**：双引擎、附件、多轮、并行、停止及迁移。
- **先关闭 v0.1 遗留**：第二个 Provider `agnes/agnes-3.0-flash` 的 HTTP 401 证据缺失，在 T12 前补齐成功证据或明确记录授权缺口。
- **迁移**：旧单轮任务迁移为首轮并保留原任务与文件标识，验收须覆盖迁移前后可追溯（C11）。
- **多引擎协议复评**：引入 Codex 后按 [ADR-0003 §4.5](../../ADR/ADR-0003-Assistant-Conversation-Panel-and-Agent-UI-Protocols.md#45-对比与决策) 重新评估 AG-UI 事件族；当前 `assistant.*` 语义已对齐，可在事件出口做映射而不触碰适配器与业务规则。

## 8. 执行约定

- 按[仓库指南](../../../AGENTS.md)从根目录运行命令。任务中列出的新增文件、测试和脚本由对应任务创建。
- 自动测试使用临时库、隔离目录和可控替身。真实调用须显式开启并确认所选路由的授权和额度；默认启动、发现、CI 与冒烟不发送推理请求。
- 证据分为离线测试、真实 RPC 无推理、真实推理、打包应用实测。记录版本、时间、操作、脱敏状态及结果，对未验证、失败、受限分别说明；不提交私钥、凭证、机器绝对路径、用户正文、原始日志或真实数据库。
- 完成每个任务后，在本任务 §9 填写实施记录，并同步 §2 任务索引状态；契约或行为变化同步更新 [v0.2.0 开发路线图](./v0.2.0-dev-roadmap.md) 与相关架构文档。

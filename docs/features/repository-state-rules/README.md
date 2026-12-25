# Repository 状态机与业务规则修复 · repository-state-rules

> 2026-12-25 · 基线提交 `645cb0b` · 状态：**已实施（代码已落地，待 TASK-18 最终回归）** · 实施提交 `5c074ea`～`0590969`（TASK-01～TASK-16，TASK-17 为防回归守护与文档同步） · 适用 `packages/storage` 与 `packages/platform-core`

本目录记录「将状态机和业务规则从 Repository 移出」专项的完整审计证据、修复方案与可执行任务单。它是 [arch-refactor](../arch-refactor/README.md) 与 [platform-core-dependency-cycles](../platform-core-dependency-cycles/README.md) 的延续：依赖环与边界规则收敛后，进一步治理 SQLite Repository 中残余的业务规则与并发条件缺口，避免数据库实现决定业务语义。

修复目标：

- 状态机归 Domain，所有合法迁移由领域模型或领域服务判定；Repository 只负责持久化与读取聚合，不推导业务终态。
- 状态机可独立测试，不依赖 SQLite 即可覆盖全部迁移。
- 原子状态更新，并发写入具备版本检查（`revision`）或条件更新（`status`/`phase`/`epoch` + `releasedAt IS NULL`）。
- **不影响现有程序逻辑和功能**：等价重构优先，疑似语义缺陷单独冻结为后续议题，不借重构暗改行为。

## 1. 结论摘要

- **并非全部状态机都在 SQLite**：Execution 主迁移表（`execution/state-machine.ts`）、迁移计划（`execution/transition.ts`）与 `executions.change(plan)` 的条件持久化已经分层；`BEGIN IMMEDIATE` 事务、事务句柄失效保护与提交后 Hook 机制健全。
- **需要修复的核心问题**：
  - **Delivery**：`deliveries-repo.ts` 直接由 `execution.errorCode` 推导展示终态（`invalid`/`transfer_failed`）、`reason_code` 与 `allowed_actions`；`source` 用 SQL JSON 路径编码交付来源资格；`verify` 写死 `validationJson` 且先插 artifact 后按 `id` 更新 attempt；`completeDelivery` 按布尔值硬编码 `turns.status = 'delivered'`。
  - **Approval**：`application/approvals.ts` 两段事务重复实现通过条件且第二段遗漏过期/risk/角色复核；`approvals-repo.ts` 硬编码终态与原因字面量；`invalidate` 辅助函数忽略未命中返回值仍写审计；`decide` SQL 缺 `expiresAt` 条件。注意两事务结构与 `acceptCommand` 因「先提交失效写入再拒绝 / 同事务写幂等回执」必须保留，不能合并。
  - **Lease**：`lease.ts` 的续/释放入口为空壳透传；`leases-repo.ts` 续/释放缺少 `released_at IS NULL` 单语句条件与 `epoch` fencing，`releaseDirectoryHold` 未校验影响行数。
  - **Runtime Command**：`markCommand` 弱类型且吞掉 CAS 失败（返回 `void`），`reconciliation` 在未命中时仍可能继续发送 interrupt；`retrySources` 在仓储内挑选快照。
  - **Task**：`tasks-repo.ts:add` 拼装初始聚合的固定业务初值与消息文本；`planDeliveryCompletion` 缺少领域资格守卫（但 `markDeliveryDelivered` 仅用于手动重试，不得加 `Finalizing` 限制）。
  - **Tool Decision**：6 处 `save` 前的记录合并规则散落在 `tool-approval.ts`，需抽成纯函数（`save` upsert 与合法 `allow -> deny` 保留）。
- **明确冻结、不暗改的现状**：`transitionOrigins` 精确表；Approval 非 `decide` 路径不增 `revision` 且 `expire` 与单条过期字段口径不同；Delivery 展示 `allowed_actions` 与实际重试资格两套口径；`Unknown -> Cancelled` 的 `startCommand` 现状。详见 [01 审计报告 §5](./01-Repository-State-Rules-Audit.md#5-汇总清单重构必须保持不变的语义c-类与契约基线)。

## 2. 文档索引

| 文件 | 状态 | 内容 |
|---|---|---|
| [01 Repository 状态机与业务规则审计](./01-Repository-State-Rules-Audit.md) | 已完成（只读审计） | 审计口径与既有事实校准、7 类规则 + 并发 CAS 的逐项文件/行号证据、A（仓储内规则）/ B（领域或端口缺口）/ C（疑似缺陷或文档分歧）编号分类、不可暗改基线清单 |
| [02 Repository 状态机与业务规则修复方案](./02-Repository-State-Rules-Fix-Plan.md) | 已实施（代码已落地，待最终回归） | 目标模块布局与防环类型归属规则、7 类规则逐项映射、端口改造前后对照表、阶段路线总览、并发事务核对清单、独立测试矩阵与验收标准 |
| [03 Repository 状态机与业务规则 Task 任务执行文档](./03-Repository-State-Rules-Task-Execution.md) | 已执行（TASK-00～TASK-17 已落地，待 TASK-18） | 总览与共享规则：源码校准、全局执行纪律、依赖图与可并行分组、阶段门禁、冻结项最终核对表、执行回报模板；Task 正文索引按阶段链接到 `tasks/` |
| [tasks/ Task 任务执行计划索引](./tasks/README.md) | 待 TASK-18 最终验收 | 按序号拆分的 19 个独立任务文件（`TASK-00`～`TASK-18`）：每个 Task 包含元信息、前置依赖、精确文件/类型签名/代码骨架、源码顺序陷阱、单 Task 验证命令与验收标准 |

## 3. 阅读与执行顺序

1. 先读 [01 审计报告](./01-Repository-State-Rules-Audit.md)，理解每项问题的源码证据、A/B/C 分类与冻结项。
2. 再读 [02 修复方案](./02-Repository-State-Rules-Fix-Plan.md)，确认目标分层、端口设计和与依赖环/边界规则的兼容约束。
3. 实际改造时**先读 [03 Task 执行文档](./03-Repository-State-Rules-Task-Execution.md) 的共享规则，再从 [tasks/ 任务索引](./tasks/README.md) 按 `TASK-00`～`TASK-18` 逐项执行**；每个 Task 文件自带完整步骤、测试与验证命令，完成后按阶段门禁（Gate A～E）审阅并单独提交。

## 4. 关键约束速览

- **边界与防环**：`storage` 只允许从 `@mofang/platform-core/dependencies` 做 `import type`；Plan/Patch 类型放在对应 `*-repo.ts`，`*-repo.ts` 不反向 import policy/transition；新增需跨包引用的类型同步加入 `dependencies.ts` 的 `export type` 列表；`tasks` 不得 import `execution`；新文件不得引入文件级全类型环（包括 `import type`）。`task-repo.ts` 的 `InitialTaskPlan.event` 用内联结构，不能 import `event-repo.ts`。
- **行为等价**：不改变 `newId()` 调用次数与顺序、`clock()` 调用位置、事务同步性（事务回调内禁止 `await`）、公开契约/DTO/错误码/`revision` 语义；零表结构变更、零新增迁移。
- **测试命令**：测试解析构建产物 `dist`，改源码后先 `pnpm build` 再 `node --test tests/unit/<file>.test.mjs` 或 `node --test tests/integration/<file>.test.mjs`；全量门禁 `pnpm check`；最终核对 `pnpm api:export` 契约零 diff 与 `pnpm test:e2e:desktop`。

## 5. 相关文档

- [Platform Core 依赖环修复](../platform-core-dependency-cycles/README.md)：前序专项，提供本专项必须遵守的无环与边界检查规则。
- [架构重构记录](../arch-refactor/README.md)：AR-T07 等领域依赖治理背景。
- [平台架构 02](../../architecture/02-Platform-Architecture.md)、[目录架构 04](../../architecture/04-Project-Structure.md)、[Platform Core 结构 05](../../architecture/05-Platform-Core-Structure.md)、[API 架构 06](../../architecture/06-API-Architecture.md)、[契约设计 08](../../architecture/08-Schema-and-Contracts-Architecture.md)。

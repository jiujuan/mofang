# V02-T08 按执行号停止、超时与人工核查

> 计划日期 2026-12-15 · 状态 已实现并验证 · [v0.2.0 实现任务计划](../00-Implementation-Plan.md) · [任务索引](../README.md)
>
> 前置任务为 [V02-T04](04-scheduler-and-concurrency.md)、[V02-T07](07-events-and-timeline.md)。
> 追踪需求 EX-008、EX-012、EX-013、EX-014。对应 MVP-16、C11。

## 1. 任务目标

停止、超时与人工核查按执行号隔离：停止绑定当前轮执行，旧停止请求不能停止新轮；排队取消先于投递；未知状态进入待确认并禁止重放。

## 2. 背景与当前问题

v0.1 已有单轮停止、超时与恢复机制；多轮后同一任务存在多个执行，旧停止请求、迟到回执与新轮竞争需要按执行号隔离（ADR-0002、EX-008）。

## 3. 要实现的功能

- **停止绑定**：停止请求绑定当前轮执行；重复请求返回原处理结果；旧请求不能停止新一轮。
- **取消竞争**：排队取消先于投递时禁止开跑；已投递时改为请求停止（EX-012）。
- **超时**：按固定时限发起停止，未证实终止时进入待确认并限制再次调度（EX-014）。
- **人工核查**：记录核查人、证据、处理结论与时间，禁止无依据标记成功（EX-013）。
- **竞态与恢复**：自然结束先被证实时按真实结果处理并注明停止未生效；崩溃 / 重启恢复与 `inspect` 核对扩展到多轮。

## 4. 不在本任务范围与功能边界约束

不做审批中心与跨进程审批续跑（AP-005 属 V1.1）；不做同轮重跑（EX-011 P1）；不按进程名批量终止；PID、超时或断连单独不足以证明终止。

## 5. 实现步骤

主要落点为 `packages/platform-core/src/execution/{execution-control,scheduler,lease}.ts`、`packages/platform-core/src/application/`（取消与核查）、`packages/contracts/src/public/tasks.ts`、`packages/storage/src/sqlite/tasks-repo.ts`、`packages/storage/src/sqlite/migrations/`、`tests/integration/execution-recovery.test.mjs`、`tests/integration/task-acceptance.test.mjs`。

1. 停止 / 取消命令绑定 `execution_id` 与修订号；新轮启动前校验上一轮已结案。
2. 实现超时计时与待确认状态迁移，保留名额与核查入口。
3. 实现人工核查操作与审计字段（核查人、证据、结论、时间）。
4. 补充竞态测试：旧停止请求对新轮无效；自然结束与停止同时发生；崩溃恢复与迟到回执。

## 6. 测试要求

- 旧停止请求不能停止新一轮执行。
- 排队取消零调用；已投递取消转为停止并等待可信证据。
- 超时未证实终止进入待确认并限制再次调度。
- 自然结束先被证实时按真实结果处理并注明停止未生效。
- 核查记录完整，无依据不能标记成功。

## 7. 完成标准(DoD)

- [x] 停止、超时与核查按执行号隔离，旧请求不影响新轮。
- [x] 未知状态保留核查入口与名额，禁止重放。
- [x] 竞态与恢复场景有自动化测试覆盖。

## 8. 验收方式

```powershell
pnpm build
node --test tests/integration/execution-recovery.test.mjs
node --test tests/integration/task-acceptance.test.mjs
pnpm check
```

保留停止竞态、超时待确认与核查记录的测试证据。

## 9. 实现记录

| 记录项 | 实施结果 |
|---|---|
| 实施日期、分支和提交 | 2026-12-15，`main`，基线提交 `ae2ceeb`（T07 事件时间线与按轮投影提交）；按约定未自动提交。 |
| 实际修改与关键决策 | 契约（`packages/contracts/src/public/`）：`tasks.cancel` 输入增加必填 `execution_id`，与 `expected_revision` 一并绑定当前轮执行；新增 `reviews.create` 命令（`reviews.ts`，严格输入 `execution_id/expected_revision/conclusion/reason/evidence_refs`，`normal` 可附 `candidate_text`，输出核查编号、核查人、证据引用、结论、时间、执行状态、任务结果、任务修订与执行修订；结论枚举仅含 `unresolved/running/not_sent/stopped/timed_out/failed/normal`，禁止调用方指定 `succeeded`/`delivered`）；新增错误码 `EXECUTION_MISMATCH`、`REVIEW_NOT_ALLOWED`、`REVIEW_EVIDENCE_INVALID`、`REVIEW_EVIDENCE_INSUFFICIENT`，并导出公共类型与 v1 样本。应用（`packages/platform-core/src/application/`）：`accept-command.ts` 重放时传入原请求摘要，`submit-task.ts` 取消命令校验 `task_id/execution_id/revision`，旧轮/伪造执行号分别返回 `EXECUTION_MISMATCH`/`RESOURCE_NOT_FOUND` 且零写入；同键重放当前执行可反映已确认停止进度，旧轮执行重放只返回原执行结果，绝不影响新一轮；新增 `execution-review.ts` 核查服务，校验任务所有权与当前轮、先核对 revision 再检查 `Unknown/NeedsAttention` 可核查状态，逐项验证 `evidence_refs` 属于该执行的 command/receipt/event/lease/review，`normal` 必须有非空 `candidate_text` 才能写入私有候选并转 `Finalizing`（同时记录关联 `runtime.finished` 事件与回执摘要供交付校验），无候选返回 `REVIEW_EVIDENCE_INSUFFICIENT` 保持待确认；`running` 在存在未决停止意图时拒绝、`not_sent` 在已开始执行时拒绝；核查记录以 `requests` 幂等接收并用 `reviews` 追加保存（含核查人、原证据引用、执行事实快照、结论、原因、时间，不保存候选正文与目标正文）。任务策略（`tasks/task-policy.ts`）对 `Unknown/NeedsAttention` 的 `allowed_actions` 增加 `review`；`tasks/task-view.ts` 将“执行已自然结束，本次停止未生效。”的提示保留到自然结束后的 `Finalizing/Succeeded/Failed` 交付结果。执行控制（`execution/execution-control.ts`）暴露候选暂存入口供核查 `normal` 使用，超时/停止宽限/重启 `inspect` 仍沿用既有按执行代际隔离的状态机。宿主（`apps/platform-host/src/desktop-dispatch.ts`）注册 `reviews.create`。契约测试更新取消样本并补充核查正反例，v1 样本增加 `reviewInput`/`reviewRecord`。 |
| 数据与仓储 | 新增迁移 `packages/storage/src/sqlite/migrations/0008_reviews.sql`（手工补 `STRICT`，日志 tag `0008_reviews`）：`reviews` 表含 `id/execution_id/reviewer_id/expected_revision/evidence_json/conclusion/reason/created_at`，外键指向 `executions(id)` 与 `users(id)`，约束 revision > 0、结论枚举、evidence JSON 合法、reason 1..1000，并建 `review_history(execution_id, created_at)` 索引；业务表由 29 增至 30，迁移数由 8 增至 9。`storage/sqlite/tasks-repo.ts` 新增 `addReview`、`executionEvidence`（按执行号校验命令/回执/事件/租约/历史核查归属），扩展 `validOrigins` 允许经证据核查的 `Running`/`Cancelled` 迁移（`Cancelled` 仍受 `started_at is null` 约束）；`platform-core/tasks/task-repo.ts` 同步接口与 `ReviewRecord`/`ExecutionEvidenceMatch` 类型。`pnpm db:generate` 输出无待生成变更。 |
| 验证命令、结果与证据 | `pnpm build` 通过（9/9 包）。`pnpm test:contracts` 36/36 通过（新增 `reviews.create` 正反例：结论枚举拒绝成功/交付值、证据引用与原因必填、候选文本边界、输出拒绝交付结论与空证据；取消输入绑定 `execution_id`）。`pnpm test:unit` 36/36 通过（`task-domain` 更新 `Unknown/NeedsAttention` 的 `allowed_actions` 为 `['inspect','review']`）。`pnpm exec node --test tests/integration/execution-recovery.test.mjs` 19/19 通过：新增多轮停止绑定与旧停止重放隔离（旧/伪造执行号零写入、同键重放不改新一轮、停第二轮正常生效）、核查记录完整性与失败零写入（无效/跨执行证据、过期修订、缺少候选、非待确认状态、无依据结论、同键异义冲突）、核查结论驱动状态（`normal` 进 `Finalizing`、候选文件与回执来源事件核验且无产物直接生成；`running/stopped/not_sent/failed` 迁移；已开始不可判未发送；失败后重放原核查结果）、多轮超时只停本轮且核查 `timed_out` 解除待确认并释放名额启动排队任务、重启后同代际 `inspect` 只结案当前轮且旧轮事件不变；既有自然结束与停止竞态测试补充“停止未生效”提示断言。`pnpm exec node --test tests/integration/task-acceptance.test.mjs` 16/16 通过（新增 `reviews.create` 桌面分发字段校验、零写入失败与证据核查成功）。`pnpm exec node --test tests/integration/local-storage.test.mjs` 9/9 通过（迁移/表计数 9/30，新增 `reviews` 外键、CHECK 与主键约束验证）。`pnpm test:integration` 124/124 通过；`pnpm check` 全绿（lint、边界、类型检查、构建、单测 36、契约 36、集成 124）。 |
| 偏差、未验证项及后续处理 | 人工核查 `normal` 结论需核查人附带 `candidate_text` 作为恢复的最终回复依据：缺少或空内容时返回 `REVIEW_EVIDENCE_INSUFFICIENT` 并保持待确认，提供后仅写入私有候选、记录来源回执并进入 `Finalizing`，仍须经交付服务校验后才能成为 `Succeeded/delivered`，不提供直接标记成功或写入交付的入口；契约已拒绝 `succeeded`/`delivered` 类结论。`expected_revision` 使用公开 `TaskView.revision`（任务修订，随每次执行迁移递增，调用方无需内部执行修订；响应另返回 `execution_revision`），并发过期的核查返回 `REVISION_CONFLICT`。本地 MVP 无独立运维角色/审批中心，核查权限沿用任务所有者与空间归属校验；核查仅接受当前轮 `Unknown/NeedsAttention`，旧执行返回 `REVIEW_NOT_ALLOWED`。仅实现 `reviews.create` 与存储/响应回读，未新增 `reviews.list`/诊断审计查询、客户端桥接方法或界面入口（后续运维/界面任务消费）。未新增 HTTP 路由，故未运行 `pnpm api:export`。不做审批中心/跨进程审批续跑、同轮重跑、按进程名批量终止；PID、断连与超时仍仅触发核查，不单独作为终止证明。 |

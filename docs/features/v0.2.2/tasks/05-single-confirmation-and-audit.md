# V22-T05 单次确认、过期复核与审计

> 计划日期 2026-12-18 · 状态 已完成 · [v0.2.2 实现任务计划](../00-Implementation-Plan.md) · [任务索引](../README.md)
>
> 前置 V22-T01、V22-T04；基线为 v0.2.1。追踪需求 AP-001、AP-004、AP-006、AP-007、IAM-003 的本地子集。现行范围决策：本地单用户，按任务所选三档审批级别（`read_only` / `auto` / `full_access`）确认，本人可批准本人发起的请求（含高风险）。

> 注（2026-12-20）：单用户审批级别变更已取代本文件原「单账户下高风险操作禁止自批」的口径，详见 [单用户审批级别](../../single-user-approval/01-Approval-Levels.md)。

## 1. 任务目标

把需要确认的工具操作变成可追溯的单次确认：请求绑定具体操作、参数摘要、审批级别与有效期；按任务所选审批级别决定是否生成确认请求，本人可确认一次；过期、取消、被替代或参数 / 权限变化后旧决定失效；决定只消费一次；全过程写入审计。

## 2. 背景与当前问题

`contracts/public/approvals.ts` 只有 `approveSchema` / `approvalDecisionSchema` 等样本 schema，没有注册操作；没有审批表、消费记录与审计表；`platform-core/governance/` 为空。T04 的工具请求在等待确认时没有持久化请求与决定入口。

## 3. 要实现的功能

- **审批请求与决定契约**：新增 `approvals.list`（按当前角色与分配范围返回待确认 / 已处理，只含受限摘要）、`approvals.get`（单条受限摘要）、`approvals.decide`（严格输入 `approval_id`、`decision: 'approve' | 'reject'`、`expected_revision`、`arguments_hash`、可选原因、幂等键；返回决定结果与修订号）。错误码新增 `APPROVAL_EXPIRED`、`APPROVAL_NOT_ALLOWED`、`SELF_APPROVAL_FORBIDDEN`、`APPROVAL_ALREADY_DECIDED`、`APPROVAL_INVALIDATED`。
- **请求创建**：工具策略返回 `require_approval` 时，宿主在事务内持久化审批请求（绑定 execution / tool call / 参数哈希 / 风险等级 / 请求人 / 有效期 / 状态 Pending），并把工具请求置为等待确认；Worker 侧超时按拒绝处理。
- **审批级别与角色规则**：级别随执行快照固定——`read_only` 下读取直接允许、通过硬校验的写入与命令一律要求本人确认；`auto` 下沿用 Agent 的 `approval_mode` 与工具风险等级；`full_access` 下通过硬校验的调用直接执行、不生成确认请求。本人请求使用 `approval.confirm`（四角色均持有，含高风险），他人请求仍需 `approval.review`（Approver / Admin，留给后续多账户）。`SELF_APPROVAL_FORBIDDEN` 仅保留错误码兼容，本人自批不再返回该错误；无论哪一档，未登记 / 未绑定 / 非法参数 / 越界路径 / 非白名单命令均拒绝。
- **单次消费与复核**：批准绑定具体操作、参数哈希与有效期，仅消费一次；执行前复核当前权限、参数、资源与取消状态，任一变化使决定失效（Invalidated）并阻止执行；重复消费不产生第二次副作用。
- **过期、取消与替代**：截止时间到达自动失效；任务取消 / 停止时撤销未决请求；重复请求或参数变化使旧请求被替代；迟到决定不生效；决定走修订号 CAS，两个相反决定只有一个成功。
- **审计**：新增审计表记录操作者、角色、操作、对象、结果、原因与时间；新增 `audit.list` 只读查询（Admin），支持按时间与操作类型过滤；审计内容不含任务正文、附件正文、工具原始参数、凭证或宿主路径。

## 4. 不在本任务范围与功能边界约束

不做跨进程持久待办、分派、批量处理与审批工作流（AP-005 后置）；不做多账户与成员管理；不做审批界面（归 T06）；不把角色切换当作不同人员身份；不允许无依据标记成功或绕过执行前复核；写事务内不等待人工决定。

## 5. 实现步骤

主要落点为 `packages/contracts/src/public/approvals.ts`、`packages/platform-core/src/governance/`（审批与审计模块）、`packages/platform-core/src/application/`、`packages/storage/src/sqlite/` 与迁移、`apps/platform-host/src/desktop-dispatch.ts`、HTTP 路由、`packages/client/src/`、`apps/desktop/src/`、`tests/`。

1. 定义 `approvals.list` / `approvals.get` / `approvals.decide` / `audit.list` 契约、错误码与 v1 样本。
2. 迁移新增审批请求表、消费记录与审计表（`STRICT`），定义状态与约束。
3. 在工具执行控制中接入请求创建、等待、决定回传、过期与取消撤销。
4. 实现决定命令（修订号 CAS、幂等、参数哈希校验、本人/他人能力裁决、单次消费、执行前复核）与审计写入。
5. 注册 client / Preload / 桌面分发 / HTTP 路由，补过期、并发决定、撤权 / 参数变化失效与重启用例。

## 6. 测试要求

- 需要确认的请求本人确认后执行一次；同键重送返回原决定；重复消费不重复执行；`full_access` 下通过硬校验的调用不生成确认请求。
- 本人可批准或拒绝含高风险在内的请求；`SELF_APPROVAL_FORBIDDEN` 仅作错误码兼容，不再由本人批准触发。
- 过期、任务取消、被替代、参数哈希不一致、权限变化后旧决定不生效。
- 两个相反决定并发只有一个成功；迟到决定不改变已生效结果。
- 审计记录含操作者、角色、对象、结果与时间，且不含正文、原始参数、凭证或宿主路径；非 Admin 查询审计被拒绝。

## 7. 完成标准(DoD)

- [x] 审批与审计契约、迁移、服务与路由齐备。
- [x] 单次确认、过期、取消、复核失效与审批级别裁决有测试覆盖（历史实现含禁自批用例；现行口径见 [单用户审批级别](../../single-user-approval/01-Approval-Levels.md)）。
- [x] 公共契约、v1 样本、HTTP 导出与桌面分发同步。
- [x] `pnpm check` 通过。

## 8. 验收方式

```bash
node --test tests/integration/task-acceptance.test.mjs
node --test tests/integration/execution-recovery.test.mjs
node --test tests/contracts/*.test.mjs
pnpm api:export
pnpm check
```

## 9. 实现记录

| 记录项 | 实施结果 |
|---|---|
| 实施日期、分支和提交 | 2026-12-18，`main`，基线 `c4c48f4`（V22-T04 文档提交）；实现与文档提交见 git 记录。 |
| 实际修改与关键决策 | **契约**：`approvals.list` / `approvals.get` / `approvals.decide` / `audit.list` 公开操作与 HTTP 描述符，`approvalViewSchema` 只含工具名、参数摘要、风险、状态、哈希与修订号；错误码新增 `APPROVAL_EXPIRED` / `APPROVAL_NOT_ALLOWED` / `APPROVAL_ALREADY_DECIDED` / `APPROVAL_INVALIDATED`，原因码新增 `approval_granted` / `approval_rejected` / `approval_invalidated` / `approval_cancelled`。<br>**决定流程**：`application/approvals.ts` 把「复核/失效」与「决策提交」拆成两个本地事务——过期、参数哈希不符、执行或策略快照变化先提交失效与审计，再在事务外返回错误并拒绝 Worker；成功决定在单事务内完成 `acceptCommand` 幂等、修订号 CAS、`fs.write` 低风险单次消费、审计写入，提交后才把决定交给执行控制。高风险自批仍拒绝，但允许本人拒绝以解除等待。<br>**策略**：`decideToolCall` 仍默认拒绝；Agent 声明 `approval_mode=required` 时，`workspace_write` 即使风险为低也进入确认，使单账户下存在可自确认的路径；高风险工具保持独立审批语义。<br>**执行控制**：待确认请求绑定持久审批 ID；到期按 `approval_timed_out`，停止与终态按 `execution_stopped`，断线按 `worker_disconnected` 拒绝并写审计；宿主重启后仍在库中的 Pending 请求由 `tick` 统一过期、不重放工具调用。 |
| 数据库与迁移 | 新增 `0013_flawless_wither.sql`：`approvals`（执行/命令/ generation/工具请求唯一绑定、参数哈希与摘要、风险、状态、有效期、CAS 修订号）、`approval_consumptions`（审批 ID 唯一索引保证只消费一次）、`audit_entries`（操作者、角色、动作、对象、结果与原因码），三表均为 `STRICT` 并带检查约束；无历史数据回填。 |
| 仓储与投影 | `governance/approval-repo.ts` 定义审批与审计端口，`storage/sqlite/approvals-repo.ts` 实现 CAS、到期/取消批量失效、唯一消费与只读过滤；`LocalTransaction` 注入 `approvals` / `audit`；`tool.*` 事件与时间线投影沿用 T04，确认决定不新增事件类型。 |
| 验证命令、结果与证据 | `node --test tests/integration/approvals.test.mjs`：5 项通过（低风险单次确认与幂等重送、高风险自批拒绝/自拒、过期与哈希变化失效、Admin 审计只读、HTTP 路由校验与 fail-closed）；`node --test tests/contracts/public.test.mjs`：57 项通过（含新审批/审计样本与正反例）；`node --test tests/integration/tool-execution.test.mjs tests/integration/bootstrap.test.mjs tests/integration/local-storage.test.mjs` 通过；`pnpm check` 退出 0（单元/契约/集成共 239 项全绿）；`pnpm api:export` 退出 0，`openapi.v1.json` 含四条新路由；首次建库与旧库升级迁移计数更新为 14。 |
| 偏差、未验证项及后续处理 | **界面未做**：确认卡片、时间线可视化与审批入口归 T06；本文只验证服务、桌面分发与 HTTP 契约。**桌面 e2e 未运行**：本机 Electron 冒烟环境限制延续 T04 记录，归 T12。**跨进程待确认**：重启后旧 Worker 的工具请求不重放，库中 Pending 请求由 TTL 过期；真正的持久待办与分派仍归 V1.1。 |

> 口径修订说明（2026-12-22）：上表记录 2026-12-18 的实现事实，其中「高风险自批拒绝」已由 [单用户审批级别](../../single-user-approval/01-Approval-Levels.md) 取代。审批表、消费唯一约束、CAS、幂等、过期与执行前复核、审计表**全部保留**；新增 `approval_level` 随执行快照固定，本人可批准本人请求（含高风险），硬边界不因级别放宽。T06 实现确认界面时按新口径呈现，不再对高风险显示禁用态。

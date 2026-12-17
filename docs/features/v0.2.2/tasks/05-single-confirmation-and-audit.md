# V22-T05 单次确认、过期复核与审计

> 计划日期 2026-12-18 · 状态 待实施 · [v0.2.2 实现任务计划](../00-Implementation-Plan.md) · [任务索引](../README.md)
>
> 前置 V22-T01、V22-T04；基线为 v0.2.1。追踪需求 AP-001、AP-004、AP-006、AP-007、IAM-003 的本地子集。范围决策：单账户下高风险操作禁止自批。

## 1. 任务目标

把需要确认的工具操作变成可追溯的单次确认：请求绑定具体操作、参数摘要与有效期；低风险操作可由本人确认一次；过期、取消、被替代或参数 / 权限变化后旧决定失效；决定只消费一次；全过程写入审计，单账户下高风险操作因无独立审批人而拒绝。

## 2. 背景与当前问题

`contracts/public/approvals.ts` 只有 `approveSchema` / `approvalDecisionSchema` 等样本 schema，没有注册操作；没有审批表、消费记录与审计表；`platform-core/governance/` 为空。T04 的工具请求在等待确认时没有持久化请求与决定入口。

## 3. 要实现的功能

- **审批请求与决定契约**：新增 `approvals.list`（按当前角色与分配范围返回待确认 / 已处理，只含受限摘要）、`approvals.get`（单条受限摘要）、`approvals.decide`（严格输入 `approval_id`、`decision: 'approve' | 'reject'`、`expected_revision`、`arguments_hash`、可选原因、幂等键；返回决定结果与修订号）。错误码新增 `APPROVAL_EXPIRED`、`APPROVAL_NOT_ALLOWED`、`SELF_APPROVAL_FORBIDDEN`、`APPROVAL_ALREADY_DECIDED`、`APPROVAL_INVALIDATED`。
- **请求创建**：工具策略返回 `require_approval` 时，宿主在事务内持久化审批请求（绑定 execution / tool call / 参数哈希 / 风险等级 / 请求人 / 有效期 / 状态 Pending），并把工具请求置为等待确认；Worker 侧超时按拒绝处理。
- **风险与角色规则**：低风险操作允许发起人本人单次确认（Member / Builder / Approver / Admin 持有者可确认本人低风险请求）；高风险操作要求独立审批人（`actor_id` 必须不同于请求人）；单账户下该条件不满足，`decide` 返回 `SELF_APPROVAL_FORBIDDEN`，界面由 T06 呈现禁用态。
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
4. 实现决定命令（修订号 CAS、幂等、参数哈希校验、自批拒绝、单次消费、执行前复核）与审计写入。
5. 注册 client / Preload / 桌面分发 / HTTP 路由，补过期、并发决定、撤权 / 参数变化失效与重启用例。

## 6. 测试要求

- 低风险请求本人确认后执行一次；同键重送返回原决定；重复消费不重复执行。
- 高风险请求由同一账户确认返回 `SELF_APPROVAL_FORBIDDEN` 且不执行。
- 过期、任务取消、被替代、参数哈希不一致、权限变化后旧决定不生效。
- 两个相反决定并发只有一个成功；迟到决定不改变已生效结果。
- 审计记录含操作者、角色、对象、结果与时间，且不含正文、原始参数、凭证或宿主路径；非 Admin 查询审计被拒绝。

## 7. 完成标准(DoD)

- [ ] 审批与审计契约、迁移、服务与路由齐备。
- [ ] 单次确认、过期、取消、复核失效与高风险自批拒绝有测试覆盖。
- [ ] 公共契约、v1 样本、HTTP 导出与桌面分发同步。
- [ ] `pnpm check` 通过。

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
| 实施日期、分支和提交 | 待实施。 |
| 实际修改与关键决策 | 待实施。 |
| 数据库与迁移 | 待实施。 |
| 仓储与投影 | 待实施。 |
| 验证命令、结果与证据 | 待实施。 |
| 偏差、未验证项及后续处理 | 待实施。 |

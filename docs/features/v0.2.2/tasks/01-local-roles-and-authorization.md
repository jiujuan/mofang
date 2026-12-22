# V22-T01 本地角色模型与权限裁决（单账户多角色）

> 计划日期 2026-12-18 · 状态 已完成 · [v0.2.2 实现任务计划](../00-Implementation-Plan.md) · [任务索引](../README.md)
>
> 无前置任务；基线为 v0.2.1。追踪需求 IAM-001~003 的本地子集、AP-004。范围决策：本版只做单账户多角色，不做多账户与成员管理。
>
> 口径修订（2026-12-22）：现行产品形态为**本地单用户 + 三档受控审批级别**（`read_only` / `auto` / `full_access`，见 [单用户审批级别](../../single-user-approval/01-Approval-Levels.md)）。四角色保留为**单用户能力底座与管理视图**，不随审批级别消失：审批级别决定「本次工具调用是否要确认」并随执行快照固定，角色决定「管理面能力边界」与「本人 `approval.confirm` / 他人 `approval.review`」。本文正文已按现行口径修订，§9 保留 2026-12-18 实施时的历史记录。

## 1. 任务目标

让单一本地账户持有 `Admin` / `Builder` / `Member` / `Approver` 角色集合并可切换当前活动角色；平台按活动角色裁决管理面操作与查询，审计记录操作者与角色；为单用户三档审批级别提供 `approval.confirm`（本人）/ `approval.review`（他人）能力裁决底座。

## 2. 背景与当前问题

`identity-repo.ts` 已定义 `LocalRole` 枚举与 `LocalAccount.roles`，但本地只有一个授权账户，`authorizeLocalSession` 默认只校验 `Member`，没有活动角色与角色切换；没有 Approver 与能力表，无法区分管理面能力及「本人确认 / 他人复核」；管理操作（发布 Agent、运行配置、审批）没有角色边界。

## 3. 要实现的功能

- **角色集合与活动角色**：现有本地账户初始化为持有四个角色，默认活动角色为 `Member`；持久化活动角色，重启后保持；切换角色是同一账户的活动角色切换，不创建新账户。
- **只读查询与切换命令**：新增 `identity.current`（返回账户标识、持有角色、活动角色、能力列表、修订号）与 `identity.switchRole`（严格输入 `role`、`expected_revision`、幂等键；只允许切换到已持有角色，否则 `ROLE_NOT_HELD`）。
- **权限裁决**：`authorizeLocalSession` 改为按活动角色与能力表裁决；操作声明所需能力，平台复核；角色可组合但同一时刻只按活动角色裁决；越权返回 `ACCESS_DENIED` / `ROLE_FORBIDDEN` 且零写入。
- **审批能力裁决**：本人发起的请求使用 `approval.confirm`（四个角色均持有），他人发起的请求使用 `approval.review`（Approver / Admin 持有）；是否需要确认由任务所选审批级别决定，与角色切换无关。`SELF_APPROVAL_FORBIDDEN` 仅保留在公共错误码枚举中兼容旧调用方，本人批准本人请求不再返回该错误。
- **审计字段**：受理命令与事件写入操作者与当时活动角色；为 T05 的审计表预留 `actor_id` + `role`。
- **范围边界**：不提供成员列表、开通、停用、撤权、多账户登录；Admin 不因角色获得任务正文读取权。

## 4. 不在本任务范围与功能边界约束

不做多账户与成员管理页面；不做跨进程会话与登录态；不改变现有任务所有权与空间归属规则；不修改任务 / 交付 / 上下文业务语义；不把角色切换当作绕过所选审批级别或工具硬边界的手段（审批级别随执行快照固定）。

## 5. 实现步骤

主要落点为 `packages/contracts/src/public/identity.ts`（新增）与 `public/index.ts`、`packages/platform-core/src/identity/`、`packages/platform-core/src/application/`、`packages/storage/src/sqlite/` 与迁移、`apps/platform-host/src/desktop-dispatch.ts`、`packages/client/src/`、`apps/desktop/src/`、`tests/`。

1. 定义 `identity.current` / `identity.switchRole` 契约、错误码与 v1 样本正反例。
2. 迁移：现有本地账户补齐四角色；新增活动角色持久化（账户字段或平台状态）与初始值 `Member`。
3. 在 `identity/` 增加角色能力表与裁决函数，改造 `authorizeLocalSession` 及调用方，逐操作声明所需能力。
4. 在 application 层实现切换角色（修订号 CAS、幂等重放、审计写入），注册 client / Preload / 桌面分发 / HTTP。
5. 补角色切换、越权拒绝、并发切换、重启保持与本人/他人审批能力裁决测试。

## 6. 测试要求

- 初始账户持有四角色、默认 `Member`；切换到未持有角色被拒绝且零写入。
- 每个管理操作按活动角色放行或拒绝；Member 不能发布 Agent / 查看运行环境 / 处理审批。
- 切换使用修订号 CAS，并发切换只有一个成功；同键重送返回原结果。
- 重启后活动角色保持；审计记录操作者与当时角色。
- 本人请求按 `approval.confirm` 放行、他人请求按 `approval.review` 裁决，与活动角色切换无关；审批级别不由角色推导。

## 7. 完成标准(DoD)

- [x] `identity.current` / `identity.switchRole` 契约、样本与正反例齐备。
- [x] 平台按活动角色裁决全部既有操作，越权零写入。
- [x] 单账户下本人/他人审批能力裁决有测试覆盖（历史实现含禁自批用例；现行口径见顶部修订说明）。
- [x] `pnpm check` 通过；桌面冒烟在 T12 统一验证。

## 8. 验收方式

```bash
node --test tests/integration/local-storage.test.mjs
node --test tests/integration/task-acceptance.test.mjs
node --test tests/contracts/*.test.mjs
pnpm api:export
pnpm check
```

## 9. 实现记录

| 记录项 | 实施结果 |
|---|---|
| 实施日期、分支和提交 | 2026-12-18，`main`，基线 `80307ac`；按约定未自动提交（工作区保留 V21-T09 等既有改动）。 |
| 实际修改与关键决策 | **活动角色 + 能力表裁决**：`identity/capabilities.ts` 定义能力矩阵：Member 持 `workbench.use` / `agents.read` / `approval.confirm` / `identity.switch`；Builder 在 Member 基础上增加 `agents.manage`；Approver 持 `approval.review` / `approval.confirm` / `identity.switch`；Admin 持 `agents.read` / `agents.manage` / `runtime.manage` / `audit.read` / `approval.confirm` / `approval.review` / `identity.switch` / `identity.manage`（不因持有 Member 角色自动获得 `workbench.use`，同一时刻只按活动角色裁决）。`operationCapabilities` 逐操作声明所需能力，应用层在每个写事务内复核：工作台/任务/输入/交付/产物/评审为 `workbench.use`，Agent 读取为 `agents.read`，`agents.publish` 由原仅 Admin 改为 `agents.manage`（Builder 或 Admin），`runtime.diagnostics` 为 `runtime.manage`，`identity.current` / `identity.switchRole` 为 `identity.switch`。`usableAccount` 改为校验账户持有当前活动角色；`authorizeLocalSession(account, session, capability?)` 返回 `LocalActor`（含 `activeRole`）；新增 `requireLocalActor` 区分 `SESSION_EXPIRED`（401）与 `ROLE_FORBIDDEN`（403），越权在写前拒绝、零写入。内置 Pi/Codex 预设初始化按「持有 Admin 角色」（`authorizeHeldRole`）校验，后台绑定检查只校验会话，不因活动角色切换中断既有任务。<br>**身份操作**：新增 `identity.current`（`query`、`idempotency: none`，返回 `account_id` / `roles` / `active_role` / `capabilities` / `revision`）与 `identity.switchRole`（`command`，输入 `role` + `expected_revision`，幂等键必填）；只能切换到持有角色（否则 `ROLE_NOT_HELD`），以 `users.revision` 做 CAS（过期返回 `REVISION_CONFLICT`），走 `acceptCommand` 幂等重放（同键同请求返回原回执，同键异请求 `KEY_CONFLICT`，同键并发串行返回同一结果），失败零写入。<br>**审计**：`requests` 表新增 `role` 列，所有受理命令写入操作者 `actor_id` 与受理时的活动角色；`identity.switchRole` 行记录授权本次切换的原活动角色；Admin 角色不获得任务正文读取能力。<br>**高风险自批**：新增 `identity/approval-policy.ts` 的 `authorizeApprovalDecision`，高风险且操作者即发起人时无论活动角色一律抛 `SELF_APPROVAL_FORBIDDEN`（预留给 V22-T05 接入），独立复核人需要 `approval.review`，低风险自确认需要 `approval.confirm`。 |
| 数据库与迁移 | 新增迁移 `packages/storage/src/sqlite/migrations/0012_misty_retro_girl.sql`（drizzle 生成后手工补 `STRICT`、检查约束与回填，已同步 `meta/_journal.json` 与 `meta/0012_snapshot.json`）：重建 `users` 增加 `active_role`（默认 `Member`，检查四角色）；重建 `requests` 增加 `role`（默认 `Member`，检查四角色）；对既有账户 `INSERT OR IGNORE` 补齐 Admin / Builder / Member / Approver 四条 `user_roles`。未改写已发布迁移。`storage.identity` 仓储新增 `switchActiveRole`（带 revision CAS），`account()` 返回 `activeRole` 与 `revision`，`bind()` 初始化四角色与 `Member` 活动角色。`local-storage` 覆盖首次建库与从 v0.1 旧库升级（旧账户补齐四角色、默认 `Member`），`bootstrap` 迁移数更新为 13。 |
| 仓储与投影 | 公共契约新增 `packages/contracts/src/public/identity.ts` 并从 `public/index.ts` 导出；`errors.ts` 新增 `ROLE_FORBIDDEN` / `ROLE_NOT_HELD` / `SELF_APPROVAL_FORBIDDEN` 文案。v1 样本新增 `identityCurrent`、`identitySwitched`、`identitySwitchRole`、`identitySwitchRoleHttp`。client、`DesktopBridge`、Preload、renderer client、桌面分发白名单与 HTTP 路由均显式注册：`GET /api/v1/identity/current`、`POST /api/v1/identity/role`；HTTP 未注入服务时 fail-closed 返回 403 `CAPABILITY_REQUIRED`，无会话 401 `SESSION_EXPIRED`，非法入参 400 `MALFORMED_REQUEST`，角色不足 403 `ROLE_FORBIDDEN`，未持有/修订冲突/幂等冲突 409；已导出到 OpenAPI。 |
| 界面 | 本任务不含界面改动；角色切换器与管理区界面归 V22-T02。 |
| 验证命令、结果与证据 | `node --test tests/integration/local-storage.test.mjs` 10 项通过；`node --test tests/integration/task-acceptance.test.mjs` 26 项通过；`node --test tests/contracts/*.test.mjs` 51 项通过；`node --test tests/integration/identity-authorization.test.mjs` 6 项通过（初始四角色与默认 Member、未持有角色切换拒绝且零写入、各角色逐操作放行/拒绝、修订号 CAS 与同键并发/重放、审计操作者+角色、高风险自批恒拒绝）；`node --test tests/integration/*.test.mjs` 212 项全通过；`pnpm api:export` 通过；`pnpm db:generate` 报告无 schema 变更；`pnpm check` 退出码 0（ESLint、依赖边界、类型检查、构建；单元 81、契约 51、集成 212 全通过）。为适配新模型，既有测试在发布 Agent 的场景（agent-release、codex-platform、result-delivery）切换为 Builder 活动角色，runtime-diagnostics 切换为 Admin 后验证 Member/Builder 越权拒绝。 |
| 偏差、未验证项及后续处理 | 桌面端到端冒烟未运行（按任务卡由 V22-T12 统一验证），Preload/IPC 白名单通过类型检查与集成测试覆盖，未在 Electron 中人工操作。管理区与角色切换器界面、审批业务接入分别留给 V22-T02、V22-T05；`SELF_APPROVAL_FORBIDDEN` 目前只在策略函数与单元/集成测试中使用，尚无公开审批操作。`identity.current` 与 `identity.switchRole` 需要 `identity.switch` 能力，所有四角色均持有，因此当前单账户下任意活动角色都可查看自身角色并切换。 |

> 口径修订说明（2026-12-22）：上表是 2026-12-18 的实施事实，其中「高风险自批恒拒绝」的约束已由 [单用户审批级别](../../single-user-approval/01-Approval-Levels.md) 取代。活动角色、能力矩阵、修订号 CAS、审计 `actor_id + role` 与角色切换器**全部保留**，定位由「多用户权限体系」调整为「单用户能力底座 + 管理视图」；`SELF_APPROVAL_FORBIDDEN` 仅保留错误码枚举以兼容旧契约，本人批准本人请求不再返回该错误。前端角色矩阵现由契约 `roleCapabilities` 单一派生，角色切换采用「默认清空、按角色保留」的封闭缓存策略与按身份修订号重挂载（见 AR-T14）。

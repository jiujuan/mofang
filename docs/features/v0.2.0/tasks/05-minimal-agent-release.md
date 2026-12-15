# V02-T05 最小 Agent 发布版本与固定绑定

> 计划日期 2026-12-15 · 状态 已实现并验证 · [v0.2.0 实现任务计划](../00-Implementation-Plan.md) · [任务索引](../README.md)
>
> 前置任务为 [V02-T01](01-contracts-and-data-model.md)。
> 追踪需求 AG-003、AG-004、AG-005、AG-010、DL-001。对应 MVP-21。

## 1. 任务目标

提供最小 Agent 发布版本能力：固定版本绑定 Runtime Profile、模型与交付清单，发布不可原地覆盖，历史任务可还原当时配置。

## 2. 背景与当前问题

v0.1 只有预置 Pi 与版本化模型策略，缺少可发布、不可变的 Agent 版本。v0.2.0 双引擎与按轮交付需要发布版本绑定引擎 Profile 与交付清单，并在提交 / 续聊时固定，供历史任务还原。

## 3. 要实现的功能

- **版本发布**：校验权限、引用（Profile、模型绑定、交付清单）、能力与交付要求，生成不可变版本并记录发布人（AG-010）。
- **固定绑定**：发布必须绑定一个可用 Profile，提交时覆盖绑定被拒绝（AG-004）；模型绑定只接受受控引用，无效时阻止发布并指出修正项（AG-005）。
- **交付清单**：发布时声明，首发时固定（DL-001，与 T09 协作）。
- **历史还原**：任务固定 `agent_version_id` 与快照，可还原当时配置；编辑已发布配置产生新草稿而非覆盖（AG-003）。
- **最小范围**：提供后端操作与必要的管理入口 / 预置版本，不要求完整 Builder 发布中心。

## 4. 不在本任务范围与功能边界约束

不做完整 Agent 编辑发布中心、Skill / MCP / 工具绑定、灰度与审核（V1.2）；不破坏现有预置 Pi 版本与 v0.1 模型策略；不在发布时触发模型推理。

## 5. 实现步骤

主要落点为 `packages/platform-core/src/agents/`、`packages/platform-core/src/application/`（publish-agent）、`packages/contracts/src/public/agents.ts`、`packages/storage/src/sqlite/schema/catalog.ts`、`packages/storage/src/sqlite/agents-repo.ts`、`packages/storage/src/sqlite/migrations/`、`tests/`。

1. 定义发布输入与校验规则（引用有效性、交付清单、能力硬条件）。
2. 实现不可变版本写入与版本号递增，禁止原地覆盖；记录发布人与发布时间。
3. 在提交 / 续聊中固定版本并写入快照；失效引用阻止提交并给出可定位错误。
4. 补充发布校验、并发发布与历史还原测试。

## 6. 测试要求

- 发布校验失败项可定位；引用无效时阻止发布。
- 并发发布不覆盖新版本；已发布版本不可原地修改。
- 提交时覆盖引擎绑定被拒绝；历史任务可还原当时版本与配置。
- 未授权用户不能发布或修改版本。

## 7. 完成标准(DoD)

- [x] Agent 发布版本不可变，绑定 Profile、模型与交付清单。
- [x] 提交 / 续聊固定版本，历史任务可还原配置。
- [x] 发布校验与越权有自动化测试覆盖。

## 8. 验收方式

```powershell
pnpm test:contracts
node --test tests/integration/pi-catalog.test.mjs
pnpm check
```

保留发布校验、并发发布与历史还原的测试证据。

## 9. 实现记录

| 记录项 | 实施结果 |
|---|---|
| 实施日期、分支和提交 | 2026-12-15，`main`，基线提交 `625938f`（T04 提交）；按约定未自动提交。 |
| 实际修改与关键决策 | 新增 `packages/platform-core/src/agents/agent-release.ts`（发布输入校验与存储配置解析：Profile 必须存在、类别为 `profile` 且目录项启用；硬条件校验 `runtime='pi'`、`supports_interrupt=true`、`execution_timeout_ms` 为正整数且不超过 24 小时、`approval_mode='none'`、`network='gateway_only'`；模型策略必须引用存在的 `model` 类受控目录版本，候选 `route=provider/model` 且去重、默认候选必须在候选集中；交付清单按 `piDeliverySpecSchema` 校验、键唯一且至少一项必交；错误汇总为 `PlatformError('INVALID_AGENT_RELEASE', fieldErrors)`，字段路径精确到 `profile.supports_interrupt`、`profile.execution_timeout_ms`、`model_policy.candidates.0.route`、`delivery_spec.0.name` 等）、`packages/platform-core/src/agents/model-labels.ts`（Provider/模型展示标签共享）与 `packages/platform-core/src/application/publish-agent.ts`（`createAgentReleaseOperations`：`publishAgent` 仅允许 Admin，已存在 Agent 须归属当前主体；幂等键+请求摘要重放原回执、同键异义 `KEY_CONFLICT`；校验在写入前执行，失败零写入；事务内计算递增 `version_no` 并写 `published_by/published_at`，唯一约束冲突最多重试 3 次后返回 `AGENT_RELEASE_CONFLICT`；`getAgent` 支持当前或指定 `agent_version_id` 还原版本；`listAgentVersions` 版本倒序分页）。公共契约为 `agents.ts` 新增 `agents.publish`（命令、必填幂等键）、`agents.get`、`agents.versions` 及 Profile/模型策略/交付项/版本摘要 schema，`errors.ts` 新增 `INVALID_AGENT_RELEASE`、`AGENT_RELEASE_CONFLICT`，`operationFailure` 支持透传 `field_errors`；内部契约导出 `PiProfile`/`PiDeliverySpec` 类型。`platform-error.ts` 扩展可选 `fieldErrors`，`desktop-dispatch.ts` 注册新操作、把平台错误的 `field_errors` 写入响应并让格式错误返回字段位置。`pi-catalog.ts` 放开仅 `pi` 的硬编码，按发布版本通用解析 Profile/模型策略/交付清单，支持任意已发布 Pi Agent 的摘要、提交与续聊固定绑定；`submit-task.ts` 与 `continue-task.ts` 的 `policy` 快照补充 `profile_version_id`、`model_policy_version_id`、完整 `model_policy` 与 `profile`/`deliveries`；失效/畸形的发布配置在提交或续聊探测前返回可定位的 `INVALID_AGENT_RELEASE`，模型绑定错误带 `field_errors`。发布新版本只产生新不可变版本，不提供原地更新路径。 |
| 数据与仓储 | 复用现有 `catalog_entries`、`catalog_versions`、`agents`、`agent_versions`、`agent_bindings`，不改表结构。新增自定义迁移 `0006_agent_release_integrity.sql`（经 drizzle-kit custom 生成并手工写入 SQL），用数据库触发器阻止对 `agent_versions`、`catalog_versions` 的 UPDATE/DELETE 及对 `agent_bindings` 的 UPDATE/DELETE，保证已发布配置不可原地修改；业务表总数保持 29，迁移数更新为 7（更新 `local-storage` 与 `bootstrap` 断言），`pnpm db:generate` 确认无待生成变更。`packages/storage/src/sqlite/agents-repo.ts` 新增 `findAgent`、`insertAgent`、`findCatalogVersion`（联表返回目录名称与启停状态）、`latestAgentVersion`、`findAgentVersion`、`listAgentVersions`、`listActiveAgents`，扩展 `findRelease` 返回 `agentId/versionNo/specJson/digest/publishedBy/publishedAt`，`publish` 写入版本、两条绑定并把 `agents` 置为 active、递增 revision。 |
| 验证命令、结果与证据 | `pnpm build` 通过。`pnpm test:contracts` 33 项通过（新增 `agentRelease`/`agentVersionSummary`/`publishAgentInput` 样本与正反例：未知覆盖字段、运行时不一致、路由不一致、默认绑定缺失、重复/非必交交付项被拒）。`pnpm exec node --test tests/integration/agent-release.test.mjs` 3 项通过：发布校验逐项定位（缺失/错类/停用 Profile、supports_interrupt、timeout、模型路由与默认绑定、空/非必交/错误名称交付清单）且失败零写入；发布产生不可变版本、幂等重放与同键异义冲突、直接 `UPDATE agent_versions/catalog_versions` 被触发器拒绝、双连接并发发布产生 1/2/3 连续版本且当前指针指向最大版本、`agents.get`/`agents.versions` 可读旧版、撤销 Admin 角色后发布返回 `ACCESS_DENIED` 且零写入；提交/续聊固定版本并把完整 Profile/模型策略/交付清单写入 `policy` 快照，表单覆盖 `runtime/profile_version_id/profile_id` 被拒，非法 `model_binding_id` 带字段定位，重启后任务与旧版本配置仍可从 `agent_version_id` 与快照还原，新任务使用新版本快照，畸形交付引用的版本在受理前以 `INVALID_AGENT_RELEASE` 阻止且零写入。`pnpm exec node --test tests/integration/pi-catalog.test.mjs` 5 项通过，`pnpm exec node --test tests/integration/task-acceptance.test.mjs` 14 项通过。`pnpm check` 通过（lint、边界、typecheck、构建、单测 32、契约 33、集成 111）。`pnpm api:export` 通过且 OpenAPI 仅保留已启用的 `/health`；`pnpm db:generate` 输出无待生成变更。 |
| 偏差、未验证项及后续处理 | 未建立独立 `drafts` 表或草稿保存接口，编辑已发布配置在本任务的最小范围内通过再次 `agents.publish` 生成新不可变版本实现（AG-003 的“新版本”路径），不提供原地覆盖能力；完整编辑发布中心、Skill/MCP/工具绑定、灰度与审核、停用/归档操作仍留给后续。交付清单最小实现继续沿用 `piDeliverySpecSchema`（单一必交 `result/result.md`），更丰富的必交/可选按轮清单由 T09 扩展。未新增 HTTP 路由，新操作仅接入桌面 IPC 分发，因此 `api:export` 只核对既有 `/health`。未运行桌面端到端冒烟与真实推理；测试中的目录项种子通过 SQL 写入，尚无独立目录管理 API。 |

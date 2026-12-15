# V02-T05 最小 Agent 发布版本与固定绑定

> 计划日期 2026-12-15 · 状态 待开始 · [v0.2.0 实现任务计划](../00-Implementation-Plan.md) · [任务索引](../README.md)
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

- [ ] Agent 发布版本不可变，绑定 Profile、模型与交付清单。
- [ ] 提交 / 续聊固定版本，历史任务可还原配置。
- [ ] 发布校验与越权有自动化测试覆盖。

## 8. 验收方式

```powershell
pnpm test:contracts
node --test tests/integration/pi-catalog.test.mjs
pnpm check
```

保留发布校验、并发发布与历史还原的测试证据。

## 9. 实现记录

待实施。完成后按实际结果填写实施日期、分支与提交、实际修改与关键决策、验证命令与结果、偏差与未验证项。

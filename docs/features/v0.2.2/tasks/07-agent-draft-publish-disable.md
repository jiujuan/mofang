# V22-T07 Agent 草稿、发布校验与停用

> 计划日期 2026-12-18 · 状态 已完成 · [v0.2.2 实现任务计划](../00-Implementation-Plan.md) · [任务索引](../README.md)
>
> 前置 V22-T01；基线为 v0.2.1。追踪需求 AG-001~003、AG-010、AG-011。消费 v0.2.0 T05 已落地的 `agents.publish` 与字段级校验。

## 1. 任务目标

让 Builder / Admin 可以保存未完成的 Agent 草稿、经发布校验生成不可变版本、查看历史版本并停用 / 恢复 Agent；停用阻止新任务选择、不影响在途任务。

## 2. 背景与当前问题

现有后端只有 `agents.list` / `runSummary` / `publish` / `get` / `versions`：没有草稿存储与草稿命令，没有停用 / 恢复操作；发布必须一次提供完整配置，校验失败返回字段级错误但无草稿可继续编辑；Agent 实际只有启动时自动发布的内置 Pi / Codex 预设（`pi-preset.ts` / `codex-preset.ts`）。

## 3. 要实现的功能

- **草稿**：新增 `agents.saveDraft`（严格输入草稿标识可选、名称、职责、指令、运行配置、交付清单、`expected_revision`、幂等键；允许未完成字段为空）与 `agents.discardDraft`；草稿按创建者与 Agent 归属保存，发布成功或丢弃后清除；重复保存同键幂等。
- **发布**：`agents.publish` 支持从草稿发布（或保持直接发布兼容）；发布校验复用 `agent-release.ts` 并补充 T03 工具绑定校验，失败返回字段级错误且零写入；发布生成不可变版本并记录发布人、时间与配置摘要。
- **编辑规则**：编辑已发布 Agent 生成新草稿，不覆盖已发布版本；同一 Agent 同时最多一个进行中的草稿。
- **版本浏览**：`agents.versions` 返回版本号、发布时间、发布人、配置摘要与是否当前活动版本；`agents.get` 返回当前活动版本、草稿与停用状态。
- **停用 / 恢复**：新增 `agents.disable` / `agents.enable`（幂等、修订号校验）；停用后新任务提交与续聊不再允许选择该 Agent，已有在途任务与历史任务继续使用固定版本；恢复后重新可被选择。
- **权限**：草稿、发布、停用 / 恢复仅 Builder / Admin 角色可用（依赖 T01）；Member 调用被拒绝且零写入。
- **列表投影**：`agents.list` 增加状态（草稿 / 活动 / 停用）、是否内置预设与当前版本号，供 T08 列表页使用；内置 Pi / Codex 预设只读展示（不可编辑、不可停用），允许基于预设新建草稿。

## 4. 不在本任务范围与功能边界约束

不做 Agent 管理界面（归 T08）；不做原地覆盖已发布版本、删除历史版本或回滚发布（回滚属 V1.2 AG-012）；不做 Skill 选择器与 Skill 目录管理；不做隔离试运行（AG-009）；草稿未完成时不得允许发布；写事务内不调用引擎或探测。

## 5. 实现步骤

主要落点为 `packages/contracts/src/public/agents.ts`、`packages/platform-core/src/application/publish-agent.ts`、`packages/platform-core/src/agents/agent-release.ts`、`packages/storage/src/sqlite/agents-repo.ts` 与迁移、`apps/platform-host/src/desktop-dispatch.ts`、`packages/client/src/`、`apps/desktop/src/`、`tests/`。

1. 定义草稿、发布、停用 / 恢复与列表扩展契约、错误码与 v1 样本。
2. 迁移新增 Agent 草稿表与 Agent 停用状态字段（`STRICT`），保留既有不可变触发器。
3. 实现草稿保存 / 丢弃与从草稿发布，复用发布校验并接入工具绑定校验。
4. 实现停用 / 恢复与提交 / 续聊时的可用性复核，确保在途任务不受影响。
5. 注册 client / Preload / 桌面分发 / HTTP，补权限、并发修订、停用与在途任务用例。

## 6. 测试要求

- 草稿可保存未完成配置；发布校验失败返回字段级错误且不产生版本、不修改活动版本。
- 发布生成不可变版本，编辑已发布 Agent 只生成新草稿；并发保存 / 发布由修订号 CAS 拒绝冲突。
- 停用后新提交选择该 Agent 被拒绝，已有任务续聊与重跑继续使用固定版本；恢复后可重新选择。
- Member 角色调用草稿 / 发布 / 停用被拒绝且零写入；幂等重送返回原结果。

## 7. 完成标准(DoD)

- [x] 草稿、发布、版本、停用 / 恢复的契约、迁移与服务齐备。
- [x] 发布校验、不可变版本、停用对在途任务无影响有测试覆盖。
- [x] 公共契约、v1 样本、HTTP 导出与桌面分发同步。
- [x] `pnpm check` 通过。

## 8. 验收方式

```bash
node --test tests/integration/agent-release.test.mjs
node --test tests/integration/agent-drafts.test.mjs
node --test tests/integration/task-acceptance.test.mjs
node --test tests/contracts/*.test.mjs
pnpm api:export
pnpm check
```

## 9. 实现记录

| 记录项 | 实施结果 |
|---|---|
| 实施日期、分支和提交 | 2026-12-23，`main` 分支，工作区改动未提交。 |
| 实际修改与关键决策 | 新增 `agents.saveDraft` / `agents.discardDraft` / `agents.disable` / `agents.enable`，补齐草稿、生命周期、详情、列表与版本契约；新增错误码 `AGENT_DISABLED` / `AGENT_READONLY` / `AGENT_DRAFT_CONFLICT` / `AGENT_NOT_PUBLISHED`（均映射 409）。新增 `agent-policy.ts`（内置预设识别）、`agent-draft.ts`（草稿内容与缺失字段投影）、`application/agent-drafts.ts`、`application/agent-status.ts`；重写 `publish-agent.ts`，`agents.publish` 同时支持草稿发布与旧直接发布形态，草稿发布复用 `agent-release.ts` 发布校验并接入 T03 工具绑定校验，失败返回字段级错误且零写入。`agents.list` 增加状态 / 内置 / 当前版本号 / 草稿标记 / 运行概览投影，支持状态过滤与游标分页；`agents.get` 返回详情与草稿；`agents.versions` 增加配置摘要。`continue-task.ts` 使用独立的固定版本续聊校验：停用不阻塞已有任务续聊，但活动版本已变化时仍按既有契约拒绝 `VERSION_CHANGED`；提交与新的选择仍拒绝停用 Agent。内置 `pi` / `codex` 预设只读，禁止编辑、停用、直接重发，允许基于预设配置新建草稿。 |
| 数据库与迁移 | 新增 `0019_orange_roland_deschain.sql`：`agent_drafts` 表（`STRICT`，单个 Agent 唯一草稿索引、owner 索引与约束）、`agent_versions` 增加 `responsibility` / `instructions`、`agents` 增加 `disabled_at`（与 `disabled` 状态联动检查），并为历史停用行回填 `disabled_at`；保留不可变触发器。 |
| 仓储与投影 | `storage/src/sqlite/agents-repo.ts` 实现草稿读写/删除、停用/恢复 CAS、发布写入职责与指令字段、列表按 owner + 状态 + 游标查询；`platform-core` 端口与仓储同步扩展。client / HTTP 路由 / Preload / 桌面分发 / 渲染端客户端均显式注册新操作，`pnpm api:export` 已导出新路由。 |
| 验证命令、结果与证据 | `pnpm check` 通过（ESLint、边界、类型检查、构建、全部 340 项测试通过）；`node --test tests/contracts/*.test.mjs` 76 项通过；`node --test tests/integration/agent-release.test.mjs` 5 项通过；新增 `tests/integration/agent-drafts.test.mjs` 6 项通过（草稿幂等与并发修订、草稿发布字段错误零写入、编辑生成新草稿、停用与在途续聊/重跑、角色拒绝与预设只读、列表投影与分页）；`pnpm api:export` 成功并核对 `agents/drafts`、`agents/drafts/discard`、`agents/publish`、`agents/{agent_id}`、`agents/{agent_id}/versions`、`agents/{agent_id}/disable`、`agents/{agent_id}/enable` 路由。 |
| 偏差、未验证项及后续处理 | `pnpm test:e2e:desktop` 未通过：当前环境设置 `ELECTRON_RUN_AS_NODE=1`，清除后冒烟在启动阶段报 `Untrusted desktop window could access IPC`，属于本机 Electron 窗口/运行环境问题，未在真实 Electron 窗口验证新操作；T08 才接入管理界面。其余接口与行为已由契约、集成与全量检查覆盖。 |

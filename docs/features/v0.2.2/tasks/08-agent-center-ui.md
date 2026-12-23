# V22-T08 Agent 中心管理界面

> 计划日期 2026-12-18 · 状态 已完成 · [v0.2.2 实现任务计划](../00-Implementation-Plan.md) · [任务索引](../README.md)
>
> 前置 V22-T02、V22-T07；基线为 v0.2.1。追踪需求 AG-001~003、AG-010、AG-011。界面细节见 [UI 设计 §4.1](../ui-design.md#41-agent-中心v22-t08)。

## 1. 任务目标

在管理区提供 Agent 中心：列表浏览、新建 / 编辑草稿、发布检查与发布、版本浏览、停用 / 恢复，以及「使用」带入工作台新建任务。

## 2. 背景与当前问题

Agent 发布后端已存在但没有任何界面；成员只能选择启动时自动发布的内置 Pi / Codex 预设；创建者无法在桌面端新建、编辑、发布或停用 Agent，也无法看到版本历史与草稿缺项。

## 3. 要实现的功能

- **列表页**：显示名称、职责摘要、引擎徽标、当前版本、状态（草稿 / 活动 / 停用）、更新时间与操作（编辑、版本、停用 / 恢复、使用）；支持按引擎 / 状态筛选；空态引导新建；内置 Pi / Codex 预设标记「内置」且只读（可「基于预设新建草稿」）；无权限时按钮禁用并说明原因。
- **编辑器**：分区表单——基本信息（名称、职责、系统指令）、运行配置（引擎、模型引用、超时、网络策略、审批模式、允许工具多选）、交付清单（可增删行：key、文件名、必交、格式 / 大小）；右侧固定「发布检查」面板实时列出缺项与警告；支持保存未完成草稿；发布失败定位并聚焦首个错误字段。
- **发布流程**：发布弹窗展示配置摘要与「生成不可变版本」说明；成功后显示版本号并提示成员可在工作台选择；存在未保存修改时离开给出确认。
- **版本抽屉**：版本列表（版本号、发布时间、发布人、配置摘要、是否当前活动版本）、查看配置、停用 / 恢复；停用确认说明「新任务不能再选择，在途任务继续使用原版本」。
- **使用入口**：列表行「使用」返回工作台并预选该 Agent 新建任务；停用或草稿状态不可用。
- **状态与错误**：覆盖加载、空态、无权限、发布校验失败、修订冲突（提示刷新后重试）与撤权。

## 4. 不在本任务范围与功能边界约束

不做后端草稿 / 发布 / 停用逻辑（归 T07）；不做 Skill 选择器、隔离试运行与发布回滚；不在页面拼装宿主路径或直接调用引擎；不覆盖已发布版本；不展示工具原始参数或凭证。

## 5. 实现步骤

主要落点为 `packages/react-app/src/features/admin/agents/`（新增）、`packages/react-app/src/features/task-create/`（预选 Agent 接入）、`packages/client/src/`、`tests/unit/`。

1. 定义查询键与 hooks，接入 `agents.list` / `get` / `versions` / `saveDraft` / `discardDraft` / `publish` / `disable` / `enable` 与工具目录查询。
2. 实现列表页与筛选、空态、权限态。
3. 实现编辑器表单、草稿保存、发布检查面板与字段定位；接入模型引用与工具目录选项。
4. 实现发布弹窗、版本抽屉、停用 / 恢复确认与「使用」跳转。
5. 补表单校验映射、发布检查、状态与跳转的单元 / 组件测试；更新桌面冒烟脚本。

## 6. 测试要求

- 列表按状态 / 引擎筛选正确；草稿、活动、停用状态与操作按钮映射正确。
- 编辑器可保存未完成草稿；发布检查列出缺项；发布失败聚焦首个错误字段且保留输入。
- 发布成功显示版本号；编辑已发布 Agent 生成新草稿；停用确认文案包含影响说明。
- 非 Builder / Admin 不可见菜单与页面；修订冲突提示刷新且不丢草稿。

## 7. 完成标准(DoD)

- [x] 列表、编辑器、发布检查、版本抽屉、停用 / 恢复与「使用」入口可用。
- [x] 状态、校验、权限与冲突有测试覆盖。
- [x] `pnpm check` 通过；桌面冒烟在 T12 统一验证。

## 8. 验收方式

```bash
node --test tests/unit/*.test.mjs
pnpm --filter @mofang/react-app build
pnpm check
```

## 9. 实现记录

| 记录项 | 实施结果 |
|---|---|
| 实施日期、分支和提交 | 2026-12-23，`main` 分支，工作区改动未提交（承接 V22-T07 提交 `e719997`）。 |
| 实际修改与关键决策 | **契约与目录后端**：为编辑器运行配置接入新增 `agents.runtimeOptions`（query，`agents.read`）与 `agents.saveRuntimeProfile`（command，`agents.manage`），新增 `runtimeProfileDraftSchema` / `catalogProfileOptionSchema` / `catalogModelPolicyOptionSchema` / `catalogRuntimeOptionsSchema` / `saveRuntimeProfileResultSchema`；`application/runtime-catalog.ts` 事务内读取 `profile` / `model` 类目录版本、补全 Provider/模型标签，保存时按 `custom-${runtime}-runtime` 目录项写入不可变版本（同摘要复用最新版本），幂等重放、`KEY_CONFLICT` 与失败零写入沿用 `requests` 回执；`contracts` / `http` / `client` / `platform-host` / 桌面 bridge、preload、renderer 均注册，OpenAPI 导出 `GET /api/v1/agents/runtime-options` 与 `POST /api/v1/agents/runtime-profiles`。<br>**Agent 中心前端**：新增 `features/admin/agents/`，按“纯模型 + hooks + 视图”拆分——`agent-labels`（状态/引擎/审批/网络/缺失字段文案）、`agent-field-target`（字段路径→控件定位与聚焦）、`agent-list-model`（状态/引擎筛选、内置/权限/状态对应的行操作与禁用原因）、`agent-errors`（`REVISION_CONFLICT` / `AGENT_DRAFT_CONFLICT` 刷新提示、403/校验/只读/停用/冲突分类与诊断编号）、`agent-editor-model`（草稿/发布种子、草稿保存载荷、发布检查清单、运行配置匹配与摘要文案）、`use-agent-queries` / `use-agent-commands`（查询键、命令流与同键重放核对）、`agent-badge` / `publish-dialog` / `versions-drawer` / `agent-editor` / `agents-page`。列表页支持状态（服务端查询）与引擎筛选，空态引导新建，无权限禁用并说明原因；内置 Pi / Codex 只读并改用「基于预设新建草稿」，停用/草稿行禁用「使用」并说明。编辑器分区表单 + 固定发布检查面板，实时列出缺项/警告（审批模式与工具、高风险工具、未登记/停用/重复工具、超时、模型引用、交付项 key/文件名/必交与重复项），草稿允许未完成配置；发布前先保存草稿再发布，校验失败按字段定位并聚焦首个错误且保留输入；修订冲突提供“刷新配置并重试”并保留未保存输入；发布成功显示版本号与工作台可选提示并锁存已发布状态；离开有未保存修改时确认。版本抽屉列出版本、发布时间、发布人、摘要、当前活动标记与展开查看配置，共享停用/恢复门禁；停用确认说明“新任务不能再选择，在途任务继续使用原版本”。`AdminLayout` 挂载 `AgentsPage`，`WorkbenchShell` 接入「使用」：切回工作台，`Workbench` 清空当前任务选择、把所选 Agent 写入新任务草稿并聚焦输入框。 |
| 数据库与迁移 | 无新增表或迁移（复用 T07 的草稿/版本表与既有 `catalog_entries` / `catalog_versions`；自定义运行配置作为 `profile` 类不可变目录版本写入，目录项缺失时按需创建）。 |
| 仓储与投影 | `AgentsRepo.listCatalogVersions(kind)`（SQLite 按 entryId、versionNo 升序 join `catalog_entries` 投影名称与启用状态）供 `runtime-catalog` 使用；`tests/fixtures/contracts/v1.json` 新增 `agentRuntimeOptions`、`runtimeProfileDraft`、`saveRuntimeProfileResult` 样本并在契约测试中覆盖正反例。 |
| 验证命令、结果与证据 | `pnpm --filter @mofang/react-app build` 通过；`node --test tests/unit/*.test.mjs` 225 项通过（新增 `tests/unit/agent-center-ui.test.mjs` 13 项：标签/时间格式、状态与引擎筛选、行操作映射、版本抽屉生命周期、发布检查缺项与警告、草稿保存载荷、编辑器种子、运行配置匹配、发布文案与版本摘要、字段定位与聚焦、错误分类与命令失败文案）；`node --test tests/contracts/*.test.mjs` 78 项通过（新增运行配置目录契约与 HTTP 映射）；`node --test tests/integration/*.test.mjs` 344 项通过（新增 `tests/integration/agent-runtime-catalog.test.mjs` 4 项：目录选项与标签、幂等/去重/版本化、自定义配置可发布、角色权限；`agent-drafts` 6 项仍通过）；`pnpm check` 全量通过；`pnpm api:export` 成功并核对 `/api/v1/agents/runtime-options`、`/api/v1/agents/runtime-profiles` 已导出。 |
| 偏差、未验证项及后续处理 | ① 任务文档与 UI 设计中的交付项“格式 / 大小”在现有 `agentDeliverySpecItemSchema` 契约中不存在（仅 key / 文件名 / 必交），未擅自扩契约；编辑器固定说明“格式与大小限制由平台交付校验统一约束”，待后续契约扩展再开放输入。② `requests.lookup` 白名单不含 `agents.*` 操作，命令失联时前端以同幂等键重放 `saveDraft` / `publish` / `disable` / `enable` / `saveRuntimeProfile` 核对，不自动换键。③ 列表引擎筛选在前端对已加载分页生效（状态筛选走服务端 `agents.list` 查询）。④ 桌面冒烟 `apps/desktop/smoke/checks.ts` 已为 `saveRuntimeProfile` 补最小合法输入并保留 `runtimeOptions` 默认 `{}`，实际 Electron 冒烟受当前环境限制仍在 T12 统一验证；未执行 DOM 渲染交互测试（仓库无 DOM 测试栈），规则由纯模型单测覆盖。 |

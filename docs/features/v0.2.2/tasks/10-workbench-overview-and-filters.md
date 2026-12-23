# V22-T10 工作台总览与任务筛选

> 计划日期 2026-12-18 · 状态 已完成 · [v0.2.2 实现任务计划](../00-Implementation-Plan.md) · [任务索引](../README.md)
>
> 前置 V22-T02、V22-T05；基线为 v0.2.1。追踪需求 WB-001、WB-002、WB-005。界面细节见 [UI 设计 §3.1 / §3.2](../ui-design.md#31-总览视图v22-t10)。

## 1. 任务目标

把工作台默认视图升级为项目总览（KPI、需要你处理、模块健康卡、最近任务），并为任务列表增加状态 / Agent / 时间筛选，筛选与搜索叠加后仍严格遵循空间与身份授权。

## 2. 背景与当前问题

工作台目前只有空态画布、侧栏空间 / 最近任务与搜索框；任务列表没有状态 / Agent / 时间筛选（WB-005 未实现）；待确认与待补充项没有统一入口；模块状态分散在运行摘要与诊断中，没有总览视图。

## 3. 要实现的功能

- **任务查询过滤**：`tasks.list` / `tasks.recent` 增加可选过滤参数 `status`（按任务 / 轮次状态枚举）、`agent_id`、时间范围（如 `updated_after` / `updated_before` 或枚举范围）；与现有 `query` 搜索叠加；严格按所有权与空间归属过滤，不泄露未授权条目；分页与计数保持一致。
- **项目总览**：KPI 行（进行中、待我处理、已交付、异常）；「需要你处理」列表（待确认项深链到 `管理 > 授权与审批` 并选中该条；待用户补充项打开对应任务）；模块健康卡（只显示当前角色可访问的模块，含状态胶囊与指标）；最近任务标签页（全部 / 进行中 / 待处理 / 已交付 / 交付失败）。
- **任务筛选界面**：侧栏搜索框旁增加筛选入口（状态、Agent、时间范围），已选条件以可清除 chip 展示；筛选无结果区分「没有任务」与「没有匹配筛选的任务」；切换页面 / 打开任务后返回保留条件。
- **数据一致性**：总览 KPI、标签页与列表数据来自同一授权范围与查询条件；单项任务失败不影响其他任务汇总。

## 4. 不在本任务范围与功能边界约束

不新建索引表或检索服务；不做事件筛选（EV-007）与上下文预算（CT-003）；不改变任务状态机与受理语义；不在前端过滤未授权任务（授权在平台层完成）；不把管理页内容搬进工作台（仅深链跳转）。

## 5. 实现步骤

主要落点为 `packages/contracts/src/public/tasks.ts`、`packages/storage/src/sqlite/tasks-repo.ts`、`packages/platform-core/src/application/`、`packages/react-app/src/features/workbench/`、`features/task-detail/`、`features/workspaces/`、`packages/client/src/`、`tests/`。

1. 定义任务过滤参数契约、校验与 v1 样本正反例。
2. 在仓储与投影实现过滤（状态、Agent、时间）并与 `query` 叠加，补授权边界测试。
3. 实现总览数据查询与模块健康投影，接入待确认 / 待补充待办。
4. 实现总览视图、标签页、筛选入口与条件 chip，保留导航状态。
5. 补过滤组合、分页、跨空间越权、总览空态与深链跳转测试；更新桌面冒烟。

## 6. 测试要求

- 状态 / Agent / 时间筛选单独与叠加搜索均正确，结果与计数一致。
- 跨空间或非所有者任务不会因筛选条件被返回；非法过滤值返回校验错误。
- 总览 KPI 与列表一致；无待办 / 无模块时显示空态；待确认深链选中对应审批项。
- 切换任务或页面后筛选条件保留；清除条件恢复完整列表。

## 7. 完成标准(DoD)

- [x] 任务过滤契约、仓储、投影与 v1 样本同步更新。
- [x] 总览视图、标签页与筛选界面可用，授权边界有测试覆盖。
- [x] `pnpm check` 通过；桌面冒烟在 T12 统一验证。

## 8. 验收方式

```bash
node --test tests/integration/task-search.test.mjs
node --test tests/integration/task-acceptance.test.mjs
node --test tests/contracts/*.test.mjs
pnpm api:export
pnpm check
```

## 9. 实现记录

| 记录项 | 实施结果 |
|---|---|
| 实施日期、分支和提交 | 2026-12-24；分支 `main`；基线提交 `403de17`（T09 与本任务改动均保留在工作区，未执行 `git commit`）。 |
| 实际修改与关键决策 | 1. 契约与传输：在 `packages/contracts/src/public/tasks.ts` 增加 `taskFilterStatusSchema`（执行状态与任务结果枚举的互斥并集）、`taskFilterFields`/`taskFilterSchema` 与 `updated_after <= updated_before` 校验，并给 `listTasksInputSchema`/`recentTasksInputSchema` 附加过滤；`taskListItemPick` 增加 `agent_id` 并导出 `taskListItemSchema`。新增 `packages/contracts/src/public/workbench.ts`（`workbench.overview` 查询、`GET /api/v1/workbench/overview`、KPI/待办/模块健康/标签页 DTO 与目标白名单），`public/index.ts` 与 `tests/fixtures/contracts/v1.json` 以纯增量方式同步（保留旧样本兼容），`tests/contracts/public.test.mjs` 与新增 `tests/contracts/workbench-overview.test.mjs` 覆盖正反例。客户端、HTTP 路由、桌面 dispatch/bridge/preload/renderer client、Web server 与 `apps/platform-host` handler/compose 全链路装配完成。<br>2. 领域与应用：`platform-core/tasks/task-overview.ts` 提供纯标签判定 `matchesOverviewTab` 与 ISO 时间到毫秒的 `taskRepoFilter`；`platform-core/workbench/overview.ts` 提供按能力过滤的模块健康卡投影 `projectModuleCards` 与降级运行时卡 `runtimeModuleCard`；`application/workbench-overview.ts` 在单次事务内完成鉴权、标签计数、分页、待办与指标汇总，事务外只读调用 `runtimeOverview` 并容忍失败。`identity/capabilities.ts` 映射 `workbench.overview` 到 `workbench.use`。<br>3. 关键决策：(a) `status` 设计成扁平枚举（执行状态 PascalCase + 任务结果 snake_case），与 HTTP GET 查询序列化、桌面 IPC 和 `tasks.list`/`tasks.recent` 一致，仓储按 `isExecutionState` 分流到 `executions.state` 或 `tasks.result`；(b) 仓储 `TaskQueryFilter` 为可选参数，list 与 count 共用 `matchesFilter` SQL 构造，保证分页与 `total` 不漂移，且不影响既有 `listRecentOwned(actorId, undefined, 50)` 调用；(c) 应用服务仅校验新增过滤字段，保留 `listTasks` 直接服务调用对原始 `query` 的既有语义（LIKE 元字符转义由仓储负责，边界由公开契约严格校验）；(d) 仅 `Member`/`Builder` 持有 `workbench.use`，Approver/Admin 调用总览返回 `ROLE_FORBIDDEN`；待确认项按 `approval.confirm` 与 `approval.review || requesterId === actorId` 过滤，`task_id` 仅在调用者拥有对应任务与空间时下发；(e) 总览由 `workbench.overview` 独立查询承载（含审批与角色模块卡），KPI、标签页与最近任务共用同一授权快照；单条任务快照损坏或运行时查询失败都不影响其余汇总；(f) 前端筛选状态存于 `Workbench` 之上的账户级 `SessionProvider`（`workbench:task-filters`、`workbench:overview-tab`），经 `normalizeTaskFilter` 消毒后传入查询键与请求，跨工作空间切换、打开任务返回和管理页往返均保留；模块卡点击查看模块详情、卡片「进入模块」按钮按 `target` 深链到管理页或切换总览标签页；待确认项对有 `approval.review` 的角色深链 `管理 > 授权与审批` 并选中该条，纯 `approval.confirm` 角色打开本人任务。 |
| 数据库与迁移 | 无新增表、无表结构变更或迁移。复用现有 `tasks`/`turns`/`executions`/`agent_versions`、`approvals` 与 `audit_entries`。 |
| 仓储与投影 | `packages/storage/src/sqlite/tasks-repo.ts` 的 `matchesFilter` 统一构造状态/Agent/时间/标签页条件，`searchQuery` 在 `query` 或 `agent_id` 存在时加入 `agentVersions`，`listOwned`/`listRecentOwned`/`countOwned`/`countRecentOwned` 全部复用同一谓词且所有权与空间归属谓词始终在外层。投影 `taskListItem` 增加 `agent_id`；`workbench-overview.ts` 的 `projectRows` 对每条任务单独 `try/catch`，坏快照只跳过该行。 |
| 验证命令、结果与证据 | 环境默认 Node 为 v22，以下命令均在 `PATH="/e/programfiles/nodejs:$PATH"`（Node v24.15.0）下通过：<br>- `node --test tests/integration/task-search.test.mjs`：2/2 通过（含新增状态/Agent/时间单独与叠加 `query`、分页 `total`、跨空间/跨所有者不可见、非法过滤值 `MALFORMED_REQUEST`）。<br>- `node --test tests/integration/task-acceptance.test.mjs`：25/25 通过。<br>- `node --test tests/contracts/*.test.mjs`：88/88 通过（含新增 4 项契约测试与 v1 样本）。<br>- `pnpm api:export`：通过，产物 `apps/platform-host/openapi.v1.json`（gitignore 忽略）包含 `/api/v1/workbench/overview`。<br>- `pnpm check`：通过（ESLint、依赖边界 381 文件 0 豁免、`tsc -b`、构建；单元 236/236、契约 88/88、集成 354/354 全通过）。新增 `tests/integration/workbench-overview.test.mjs` 3 项（KPI/标签页/分页一致性、待确认深链与角色越权、坏快照与所有权隔离）与 `tests/unit/workbench-overview.test.mjs` 4 项（筛选模型、总览视图模型与深链选择、模块健康投影、标签判定与时间换算）。<br>桌面冒烟 `apps/desktop/smoke/workbench-smoke.ts` 已补充总览/KPI/右栏项目概况、筛选 chip 保留与清除、右栏开关稳定选择器及抽屉焦点顺序断言，经 `tsc` 构建通过。 |
| 偏差、未验证项及后续处理 | 1. 桌面冒烟 `pnpm test:e2e:desktop` 按 DoD 约定留待 T12 统一执行，本次仅更新冒烟脚本并通过构建与类型检查。<br>2. 当前初始账户持有四个角色，按能力模型只有活动角色为 `Member`/`Builder` 时可进入工作台；`Approver`/`Admin` 直接调用总览返回 `ROLE_FORBIDDEN`，其自身审批可在管理区处理。<br>3. 模块卡同时满足「点击查看详情」与「进入对应管理页或工作台视图」：卡片主体在右栏展示模块详情，卡片底部与详情面板提供显式跳转按钮。<br>4. T09 与本任务改动均保留在工作区（含 T09 未提交内容），后续提交需用户确认。 |
| 导航与模块独立调整（2026-12-24） | 左轨顶部原禁用「工作台」图标改为真实导航入口，默认落地独立的「工作台总览」页；「工作空间」入口与总览各成一级视图。前端按职责拆分：`app/overview-page.tsx` 装配总览、`app/workspace-page.tsx` 装配工作空间、`app/workbench-shell.tsx` 负责 `overview`/`workspace`/`admin` 三视图路由与总览到任务深链；`features/workbench/` 成为总览与任务筛选的独立模块（`WorkbenchSidebar`、`TaskSearchField`、`useWorkbenchFilter` 等），`TaskRow` 提到 `components/`、`TaskCanvas` 归入 `features/workspaces/`，`WorkbenchLayout` 参数化视图与侧栏标题。会话级搜索与筛选条件存于账户级 `SessionProvider`（`workbench:task-search`、`workbench:task-filters`、`workbench:overview-tab`），跨视图切换、打开任务与管理页往返均保留。桌面冒烟与 `ui-design.md` 同步更新。 |

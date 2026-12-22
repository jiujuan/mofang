# V22-T06 工具调用与确认界面

> 计划日期 2026-12-18 · 状态 已完成 · [v0.2.2 实现任务计划](../00-Implementation-Plan.md) · [任务索引](../README.md)
>
> 前置 V22-T02、V22-T05；基线为 v0.2.1。追踪需求 TS-004、AP-002。界面细节见 [UI 设计 §3.3 / §4.3 / §4.4](../ui-design.md#33-任务详情工具调用与确认v22-t06)。

> 口径修订（2026-12-22）：本卡已按 [单用户审批级别](../../single-user-approval/01-Approval-Levels.md) 重写。现行产品形态为本地单用户 + 三档受控审批级别（`read_only` / `auto` / `full_access`），本人可确认本人发起的请求（含高风险），**不对高风险呈现禁用态**；四角色仅作为管理面能力边界与单用户管理视图，不决定审批强度。

## 1. 任务目标

在任务详情展示工具调用与确认卡片，在管理区「授权与审批」处理待确认请求，在「诊断与审计」查看审计记录；让用户看到工具做了什么、为什么被拒绝、确认是否已过期或失效。

## 2. 背景与当前问题

任务时间线目前只有消息、进度、交付与错误；`task-progress.ts` 已按保留事件 `assistant.tool_call` 做宽松解析，`task-conversation.tsx` 也有折叠的工具调用列表，但契约、事件与审批均未正式定义，没有确认卡片、待确认入口与审计页；审批只有后端契约与样本。用户无法在界面确认低风险工具操作，也看不到工具策略决定与审计记录。

## 3. 要实现的功能

- **审批级别选择器**：在新建任务与续聊输入区提供 `ApprovalLevelPicker`（只读 / 自动 / 完全访问，缺省 `auto`），随 `tasks.submit` / `tasks.continue` 提交；文案说明级别只决定「是否需要确认」，不改变工具登记的硬边界；级别由执行快照固定，同一轮重跑沿用原快照。
- **工具调用卡片**：在对话流对应轮次按顺序渲染工具调用（工具名、脱敏参数摘要、状态、耗时，展开看结果或错误摘要）；状态覆盖执行中 / 成功 / 失败 / 待确认 / 已拒绝 / 已过期 / 已失效；失败提供诊断编号入口（复用 `DiagnosticSummary`）。
- **确认卡片**：等待确认时轮次显示「等待确认」，卡片展示任务所选审批级别、风险等级、操作摘要、影响范围、参数摘要、截止倒计时与 `允许一次` / `拒绝`；点击后复用现有确认弹窗模式二次确认并说明外部效果；受理后只提示「已受理」，状态由事件与任务详情刷新；过期 / 失效后不提供再次确认入口。
- **本人确认态**：本地单用户可批准或拒绝本人发起的请求（含高风险），不因风险等级禁用确认按钮；`full_access` 或 `allow` 的决策不生成确认卡片；未登记 / 未绑定 / 越界路径 / 非白名单命令等硬边界拒绝在卡片上给出原因码，不提供「允许一次」入口；审批他人发起的请求仍按 `approval.review` 能力（Approver / Admin）显示，为后续多账户保留。
- **授权与审批页面**（管理区菜单，Approver / Admin 可见）：`待我确认` / `已处理` 标签页，菜单角标显示待确认数量；列表展示风险、操作摘要、发起任务标题、截止倒计时与状态；右侧详情面板展示受限摘要与允许 / 拒绝；不展示任务正文。
- **诊断与审计页面**（管理区菜单，Admin 可见）：按诊断编号查询脱敏摘要（复用现有组件）；审计表展示时间、操作者、角色、操作、对象、结果与筛选；行点击打开右侧脱敏详情抽屉。
- **工作台联动**：总览「需要你处理」中的待确认项深链到 `管理 > 授权与审批` 并选中该条（T10 接入）；待确认数量变化时刷新角标与列表。

## 4. 不在本任务范围与功能边界约束

不做审批分派、批量处理与跨进程待办（AP-005 后置）；不在页面判断工具策略或宿主路径；不把 202 当作执行成功；不展示原始参数、凭证、宿主路径或任务正文；不修改工具策略与审批裁决逻辑（归 T03 / T05）；不把角色切换当作审批级别选择器，也不在页面按角色推导审批强度。

## 5. 实现步骤

主要落点为 `packages/react-app/src/features/task-detail/`、`packages/react-app/src/features/admin/approvals/`（新增）、`packages/react-app/src/features/admin/audit/`（新增）、`packages/client/src/`、`apps/desktop/src/`、`tests/unit/`。

1. 定义前端查询键与 hooks，接入 `approvals.list` / `approvals.get` / `approvals.decide` / `audit.list` 与工具事件时间线投影；用正式工具事件契约替换 `task-progress.ts` 对 `assistant.tool_call` 的宽松解析并复用现有折叠列表组件。
2. 实现工具调用卡片与确认卡片，处理加载、等待、已受理、失败、过期、失效与撤权状态。
3. 实现授权与审批列表与详情面板、角标刷新、确认弹窗与幂等回查。
4. 实现诊断与审计页面：诊断查询、审计表与脱敏详情抽屉。
5. 补纯函数与组件测试：状态映射、倒计时、禁用态、幂等提交流程；更新桌面冒烟选择器。

## 6. 测试要求

- 工具调用卡片按时间线顺序显示，脱敏字段不出现宿主路径或凭证；各状态映射正确。
- 审批级别选择器缺省 `auto`，三档切换文案与快照固定一致；确认卡片在过期 / 失效时禁用并给出原因，高风险本人请求仍可确认；确认提交使用幂等键，回执不确定时按原键回查。
- 审批列表只显示受限摘要；非 Approver / Admin 角色看不到菜单与页面；处理成功后待办移除并进入已处理。
- 审计页对非 Admin 不可见；查询无结果与无权限有不同提示。

## 7. 完成标准(DoD)

- [x] 工具调用卡片、确认卡片、授权与审批页、诊断与审计页可用。
- [x] 状态、禁用态、幂等与权限边界有测试覆盖。
- [x] `pnpm check` 通过；桌面冒烟在 T12 统一验证。

## 8. 验收方式

```bash
node --test tests/unit/*.test.mjs
node --test tests/integration/contracts.test.mjs
pnpm --filter @mofang/react-app build
pnpm check
```

## 9. 实现记录

| 记录项 | 实施结果 |
|---|---|
| 实施日期、分支和提交 | 2026-12-23，`main`，基线 `2b1be38`；实现与文档改动见工作区提交记录。 |
| 实际修改与关键决策 | **共享展示与决策流**：新增 `lib/approval-presentation.ts`（状态 / 风险 / 原因码文案、工具影响、倒计时与失效判定）与 `lib/approval-level.ts`（三档选项与硬边界提示，选择器、确认卡片、管理页共用）；`state/approval-decision.ts` 复用统一命令流提交 `approvals.decide`，以同幂等键重放作为回查（服务端重放返回已存回执；结构化拒绝按确定失败处理并换新请求 ID 重送）；`components/approval-decision-dialog.tsx` 统一二次确认弹窗。<br>**任务详情**：新增 `tool-call-projection.ts` 用正式 `tool.*` 事件与审批视图投影工具调用（执行中 / 成功 / 失败 / 待确认 / 已拒绝 / 已过期 / 已失效），删除 `task-progress.ts` 对 `assistant.tool_call` 的宽松解析；`tool-call-card.tsx` 展示脱敏参数摘要、耗时、结果 / 错误与硬边界原因码，失败复用 `DiagnosticSummary`；`approval-card.tsx` 展示审批级别、风险、操作摘要、影响范围、参数摘要与倒计时，高风险本人请求不禁用，受理后只提示「已受理」，过期 / 失效不再提供入口；`use-task-approvals.ts` 在任务进行或存在待确认时轮询刷新。<br>**管理区**：新增 `features/admin/approvals/`（待我确认 / 已处理标签、受限摘要列表、右侧详情与决定流程、角标数量）与 `features/admin/audit/`（诊断编号查询复用 `DiagnosticSummary`、操作类型 / 日期筛选审计表、右侧脱敏详情）；`AdminLayout` 接入两页，`WorkbenchShell` 计算待确认角标并通过 `initialApprovalId` 预留 T10 深链选中条目。<br>**契约补充**：`approvalViewSchema` 增加 `arguments_hash`（决定必须绑定受审参数哈希）、`approval_level`（确认卡片展示任务所选级别）与 `task_title`（列表标题，服务端截断为单行 120 字），`application/approvals.ts` 从固定策略快照与任务记录投影；`audit.list` 等其余契约不变。 |
| 数据库与迁移 | 无新增迁移；复用 T05 的 `approvals`、`approval_consumptions`、`audit_entries`。 |
| 仓储与投影 | 无新仓储；`taskView` 与时间线事件保持原样，工具调用卡片由前端 `projectToolCalls` 从正式 `tool.*` 事件与 `approvals.list` 投影，审批按执行、工具与参数哈希匹配；同一请求的 `require_approval` 与后续最终决定（`allow` / `deny`）合并为同一张卡片，拒绝原因按 `approval_timed_out` / `approval_invalidated` 等映射为已过期 / 已失效；相邻且同执行、同工具、同参数摘要与原因码的已拒绝卡片由 `collapseAdjacentDenials` 合并并显示 `已拒绝 ×N`（不隐藏真实请求次数）；审批 / 审计查询键加入 `state/query-keys.ts`，随角色切换按非保留根自动清理。 |
| 验证命令、结果与证据 | `node --test tests/unit/*.test.mjs`：207 项通过（新增 `tool-call-projection.test.mjs`、`approval-ui.test.mjs`，覆盖状态映射、倒计时 / 失效、标签分区、审计筛选与无结果 / 无权限文案、审批级别选项与硬边界提示、同键回查与重送）；`node --test tests/integration/contracts.test.mjs`：7 项通过；`node --test tests/integration/approvals.test.mjs` 与 `tool-execution.test.mjs` 通过（补充 `arguments_hash` / `approval_level` / `task_title` 断言）；`pnpm --filter @mofang/react-app build` 退出 0；`pnpm check` 退出 0。另以临时 SSR 渲染校验确认卡片、工具卡片、审批页与审计页可渲染。 |
| 偏差、未验证项及后续处理 | **桌面冒烟未运行**：按任务约定归 T12，本次未运行 `pnpm test:e2e:desktop`。**工作台总览联动**：仅提供 `App` / `WorkbenchShell` 的 `initialAdminSection` + `initialApprovalId` 深链入口与待确认角标轮询刷新，总览「需要你处理」卡片归 T10 接入。**确认卡片「影响范围」**：按工具标识给出通用影响说明，不读取或展示宿主路径与原始参数。 |

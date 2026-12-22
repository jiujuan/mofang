# V22-T02 管理区导航壳层与角色切换

> 计划日期 2026-12-18 · 状态 已完成 · [v0.2.2 实现任务计划](../00-Implementation-Plan.md) · [任务索引](../README.md)
>
> 前置 V22-T01；基线为 v0.2.1。追踪需求 WB-002、IAM-002。界面细节见 [UI 设计 §2](../ui-design.md#2-信息架构与导航)。
>
> 口径修订（2026-12-22）：现行产品形态为本地单用户 + 三档受控审批级别（[单用户审批级别](../../single-user-approval/01-Approval-Levels.md)）。角色切换器定位为**单用户管理视图切换**，不是身份安全边界，也不决定审批强度；审批级别选择器在任务新建 / 续聊输入区独立提供（见 T06）。本任务的管理区壳层、菜单能力过滤与缓存失效策略保持不变。

## 1. 任务目标

在左轨最下方增加「管理」入口（仅当前角色有任一管理权限时显示），进入后显示管理侧栏与内容区，并按当前活动角色过滤菜单；提供角色切换器并在切换后重算权限、失效查询与重挂载工作台子树。

## 2. 背景与当前问题

当前 `react-app` 只有单页工作台（侧栏 / 主区 / 右栏），没有一级导航与管理区；`WorkbenchLayout` 的 rail 只用于折叠侧栏。管理功能（Agent 中心、运行环境、授权审批、诊断审计）没有承载页面，角色切换也没有界面入口。

## 3. 要实现的功能

- **左轨入口**：rail 底部（角色切换器上方）增加「管理」按钮；当前活动角色拥有任一管理能力时显示，否则隐藏；点击进入管理区，选中态与工作台一致。
- **管理壳层**：`Rail | 管理侧栏 | 内容区` 三栏；管理侧栏顶部为「管理」标题与「返回工作台」，菜单按角色能力过滤（Agent 中心：Builder/Admin；能力与运行环境：Admin；授权与审批：Approver/Admin；诊断与审计：Admin；角色与权限：Admin）；菜单项支持待确认角标插槽（由 T06 接入）。
- **角色切换器**：rail 最底部显示当前角色与菜单（列出账户持有角色）；切换调用 `identity.switchRole`，成功后按「默认清空、仅保留 `identity` / `platform`」的封闭策略失效查询与 mutation 缓存并清空受限预览缓存，按 `account_id:revision` 重挂载工作台子树（账户级会话状态位于重挂载子树之外，保留用户的输入草稿）；若当前管理菜单在新角色下不可用，退回工作台并提示。角色切换不改变执行快照中的审批级别。
- **无权限与深链**：直接访问无权限管理菜单时显示无权限页（说明原因、列出可访问菜单、提供切回入口）；接口仍由平台拒绝。
- **页面占位与路由状态**：管理区视图状态（`adminSection`）与工作台视图状态分开，返回工作台保留原空间、任务与筛选；各菜单内容页由 T06 / T08 / T09 填充，本任务提供容器、空态与错误边界。

## 4. 不在本任务范围与功能边界约束

不实现各管理页的具体业务（归 T06 / T08 / T09）；不做成员管理、多账户切换；不在前端判断业务权限（可见性消费服务端能力列表，动作仍由 `allowed_actions` / 阻断码驱动）；不改变工作台四栏布局与现有任务交互。

## 5. 实现步骤

主要落点为 `packages/react-app/src/app/`、`src/layouts/workbench-layout.tsx`、`src/features/admin/`（新增）、`packages/client/src/`、`packages/react-app/src/styles/`、`tests/unit/`。

1. 基于 `identity.current` 查询当前角色与能力，定义管理菜单与可见性纯函数。
2. 扩展 rail 增加「管理」入口与角色切换器，新增管理侧栏与管理内容区壳层。
3. 实现角色切换流程：确认提示、命令幂等、失败回滚、查询失效与受限缓存清理、当前页权限重算。
4. 实现无权限页、菜单空态、错误边界与窄屏抽屉行为。
5. 补菜单可见性矩阵、角色切换与无权限深链的单元与集成测试；更新桌面冒烟脚本的导航选择器。

## 6. 测试要求

- 纯 Member 角色看不到「管理」入口；拥有 Builder / Admin / Approver 任一角色时可见，且侧栏只显示对应菜单。
- 切换角色后菜单、按钮与当前页同步变化；失去权限时退出当前管理页并提示。
- 切换后缓存失效，旧角色的受限数据不再展示；切换失败保持原角色。
- 无权限深链显示无权限页而不是空白；返回工作台保留原选中空间与任务。

## 7. 完成标准(DoD)

- [x] 左轨「管理」入口、管理侧栏与角色切换器可用，菜单按角色过滤。
- [x] 角色切换、无权限页与缓存清理有测试覆盖。
- [x] 工作台原有四栏布局与交互无回归。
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
| 实施日期、分支和提交 | 2026-12-18，`main`，基线 `a66c5a5`；V22-T02 实现提交（保留工作区既有 `docs/design/workbench-ui.html` 改动）。 |
| 实际修改与关键决策 | **管理菜单与可见性模型**：新增 `features/admin/admin-menu.ts`，菜单与能力固定映射（Agent 中心 → `agents.manage`、能力与运行环境 → `runtime.manage`、授权与审批 → `approval.review`、诊断与审计 → `audit.read`、角色与权限 → `identity.manage`）；`visibleAdminMenus` 按服务端 `identity.current.capabilities` 取并集过滤，任一管理能力存在才显示左轨「管理」入口，纯 Member 隐藏入口与全部管理菜单；`resolveAdminView` 处理默认落地、无权限深链（保留无权限页而非回退）与未知 section；`resolveRoleSwitchNavigation` 规定角色切换后当前管理菜单不可用时退回工作台并提示「当前角色无权访问该管理页」。<br>**壳层与 rail**：新增 `layouts/app-rail.tsx` 抽取共享 `nav[aria-label="全局导航"]`，`WorkbenchLayout` 保留原工作台 rail 顶部「工作空间」折叠/展开按钮与四栏布局，仅底部追加「管理」入口（选中态 `bg-selected text-primary`）与角色切换器；新增 `features/admin/admin-layout.tsx`（Rail / 管理侧栏 / 内容区、面包屑「管理 / 菜单名」、当前角色 chip、返回工作台、窄屏管理抽屉、菜单角标 `renderBadge` 插槽、内容错误边界）、`admin-placeholder.tsx`（T05/T06/T08/T09 占位空态）、`no-permission.tsx`（原因、可访问菜单与返回入口）、`roles-and-permissions.tsx`（当前账户卡片、持有角色、活动角色、能力列表、与左轨同源的切换入口、`capability-matrix.ts` 的 §2.3 只读能力矩阵与单账户高风险不可自批说明）。<br>**角色切换流程**：新增 `features/admin/use-identity.ts`（`identity.current` 查询 + `identity.switchRole` 命令，`expected_revision` 取当前 `identity.current.revision`，每次尝试唯一 `request_id` / `idempotency_key`，pending 时禁用重复点击，成功后写回身份并重置缓存）、`role-switch.ts`（成功/失败/`REVISION_CONFLICT` 状态映射：仅成功清除 `openDocument` 并失效角色缓存，失败保持原角色，`REVISION_CONFLICT` 重新拉取 `identity.current`）、`role-cache.ts`（`invalidate`：identity、platform status、agents 列表与 run-summary、workspaces；`remove`：tasks 列表/最近/详情/timeline/context、deliveries、artifact preview、approvals、audit、runtime、sessions，受限数据用 `removeQueries` 清理；本地预览状态由 `openDocument` 清空）。切换前经 `RoleSwitchDialog` 二次确认并展示服务端错误，确认框使用现有 `Modal` 焦点管理与 Esc 关闭。<br>**Admin / Approver 无 `workbench.use`**：`app.tsx` 将 `view: 'workbench' \| 'admin'` 与 `adminSection` 提升到壳层状态并与工作台状态分离，`Workbench` 组件常驻使返回工作台保留空间、选中任务、搜索与展开状态；为 `useWorkbenchStatus`、`useWorkspaces`、`useTaskList`、`useTaskDetail`、`useTaskTimeline`、`useTaskDocument` 增加 `enabled` 门控，管理区或当前角色缺少 `workbench.use` 时不再发出会被平台以 `ROLE_FORBIDDEN` 拒绝的工作台查询，改为 `WorkbenchUnavailable` 明确说明当前角色无工作台能力并保留左轨角色切换器与「进入管理」入口（仅按 capabilities 做展示层提示，动作与数据仍由平台裁决）。支持可选 `initialAdminSection` prop 与状态模拟无权限深链。样式在 `styles/app.css` 增加管理三栏、单栏无工作台壳层、窄屏抽屉与角色 chip 令牌用法，未引入新设计系统、包或进程模型。 |
| 数据库与迁移 | 无改动；复用 V22-T01 已落地的账户活动角色与能力裁决。 |
| 仓储与投影 | 无改动；复用已注册的 `identity.current` / `identity.switchRole` 公共契约、client、Preload、桌面分发与 HTTP 路由，未修改 `tests/fixtures/contracts/v1.json`。 |
| 验证命令、结果与证据 | `node --test tests/unit/admin-navigation.test.mjs`：7 项通过（菜单可见性矩阵、纯 Member 无入口、Builder / Approver / Admin 过滤、能力并集、固定能力映射、无权限深链与未知 section、角色切换成功/失败/`REVISION_CONFLICT` 映射、无权限切换回退规则、缓存失效键集合与 `resetRoleCache` 调用、§2.3 能力矩阵）；`node --test tests/unit/*.test.mjs`：88 项通过；`node --test tests/integration/contracts.test.mjs`：6 项通过；`pnpm --filter @mofang/react-app build`：退出 0；`pnpm check`：退出 0（ESLint、依赖边界、类型检查、构建与单元/契约/集成测试通过，集成 212 项通过）。 |
| 偏差、未验证项及后续处理 | 公共契约、后端、数据库、client/Preload/桌面分发均未改动，因此未运行 `pnpm api:export` 与 `pnpm db:generate`。未修改桌面冒烟脚本：`workbench-smoke.ts` 与 `task-smoke.ts` 依赖的 rail「工作空间」选择器与四栏结构保留。按任务约定未运行 `pnpm test:e2e:desktop` 或 Electron 人工操作，桌面端管理入口、侧栏/抽屉、角色切换确认与 Admin/Approver 无工作台提示的目视与冒烟验证留待 V22-T12 统一验证；T06 / T08 / T09 / T05 的具体管理页仍为占位，菜单待确认角标由 T06 通过 `AdminLayout` 的 `renderBadge` 插槽接入。 |

> 口径修订与 AR-T14 角色债处理（2026-12-22）：角色切换器保留为单用户管理视图入口，不参与审批强度裁决；任务输入区的三档审批级别由 T06 独立接入。AR-T14 指出的三项角色债已在代码中收敛并由单测覆盖：前端能力矩阵由契约 `roleCapabilities` 单一派生（`features/admin/capability-matrix.ts`），角色切换缓存改为默认清空、仅保留 `identity` / `platform` 的封闭策略（`state/role-cache.ts`），工作台子树以 `account_id:revision` 重挂载而账户级 `SessionProvider` 置于其上以保留草稿（`app/workbench-shell.tsx`）；`tests/unit/admin-navigation.test.mjs` 断言矩阵一致性、封闭缓存与单用户审批口径。

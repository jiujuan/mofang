# Mofang Desktop v0.2.2 实现任务计划

> 2026-12-18 · 计划稿 R1 · 基线为 v0.2.1（离线与打包通过，真实推理受限）· [版本路线图](./v0.2.2-dev-roadmap.md) · [UI 设计](./ui-design.md) · [任务索引](#2-任务索引)
>
> 本计划把 [v0.2.2 开发路线图](./v0.2.2-dev-roadmap.md) 的 P0 三项必交与 P1 三项增强拆成可独立实施的任务（V22-T01 至 V22-T12），并把真实推理与试点验收列为发布门禁。需求编号沿用[产品需求](../../product/01-Product-Requirements.md)，工作包对应[研发实施计划](../../product/04-Implementation-Plan.md)。

> 口径修订（2026-12-22，2026-12-20 决策落地）：正文已按 [单用户审批级别](../single-user-approval/01-Approval-Levels.md) 更新。现行产品形态为**本地单用户 + 三档受控审批级别**（`read_only` / `auto` / `full_access`）；T01/T02 的四角色与管理区壳层保留，定位为单用户能力底座与管理视图，不再包含「高风险禁止自批」约束。各任务卡 §9 的实施记录保留当时的历史口径。

## 1. 计划范围与原则

- **范围**：P0 为受控工具与单次确认最小闭环（T03~T06）、本地角色与权限（单账户多角色，T01~T02）、Agent 中心最小闭环（T07~T08）；P1 为运行环境面板（T09）、工作台总览与任务筛选（T10）、受限预览与空间归档（T11）；T12 为真实推理与试点验收门禁。V1.1 与 V1.2 不在本计划内。
- **范围决策**：本版为本地单用户，只做单账户多角色（管理面能力底座与管理视图），不做多账户与成员管理；管理功能统一收进左轨底部「管理」入口与管理侧栏；工具确认强度由每次任务提交的三档审批级别决定（`read_only` / `auto` / `full_access`），本人可确认本人发起的请求（含高风险），工具硬边界在任何档位下都不放宽。
- **依赖基线**：v0.2.1 的 T01~T04、T06、T08、T09 已落地（T09 工作区已实现、待提交），其中 V21-T08 已把引擎兼容契约制推广到 Pi / Codex 并生成配置单一源，不再单列任务；V21-T07 受限预览转入本版 P1 收尾（T11）。真实推理受限项作为外部依赖记录，不作为本版前期任务门禁，但必须由 T12 验收。
- **实现约束**：公共契约先行，Zod 严格 schema 与 v1 样本同步；平台按当前活动角色复核权限与当前轮次；页面不直接访问 Node、Electron、数据库或执行进程；写事务内不等待模型、文件、进程或人工操作；命令重送保留幂等键并更新请求 ID；工具请求等待确认期间不得阻塞写事务，超时按拒绝处理。
- **完成纪律**：每个任务在 §9 填写实施记录并同步 §2 状态；契约或行为变化同步路线图、[v1 样本](../../../tests/fixtures/contracts/v1.json)与相关架构文档；仅文档改动也要核对链接与实际实现。

## 2. 任务索引

| 编号 | 优先级 | 任务与交付 | 直接前置 | 状态 |
|---|---|---|---|---|
| V22-T01 | P0 | [本地角色模型与权限裁决](tasks/01-local-roles-and-authorization.md) | 无 | 已完成 |
| V22-T02 | P0 | [管理区导航壳层与角色切换](tasks/02-management-shell-and-role-switch.md) | T01 | 已完成 |
| V22-T03 | P0 | [工具目录、Agent 绑定与策略决定](tasks/03-tool-catalog-and-policy.md) | 无 | 已完成 |
| V22-T04 | P0 | [受控工具执行与双引擎适配](tasks/04-controlled-tool-execution.md) | T03 | 已完成 |
| V22-T05 | P0 | [单次确认、过期复核与审计](tasks/05-single-confirmation-and-audit.md) | T01、T04 | 已完成 |
| V22-T06 | P0 | [工具调用与确认界面](tasks/06-tool-and-approval-ui.md) | T02、T05 | 已完成 |
| V22-T07 | P0 | [Agent 草稿、发布校验与停用](tasks/07-agent-draft-publish-disable.md) | T01 | 已完成 |
| V22-T08 | P0 | [Agent 中心管理界面](tasks/08-agent-center-ui.md) | T02、T07 | 已完成 |
| V22-T09 | P1 | [能力与运行环境面板](tasks/09-runtime-health-panel.md) | T02 | 已完成 |
| V22-T10 | P1 | [工作台总览与任务筛选](tasks/10-workbench-overview-and-filters.md) | T02、T05 | 已完成 |
| V22-T11 | P1 | [受限预览增强与空间归档](tasks/11-restricted-preview-and-archive.md) | 无 | 已完成 |
| V22-T12 | 门禁 | [真实推理与试点验收](tasks/12-real-inference-and-acceptance.md) | T01–T11 | 已实施（真实推理未验证） |

## 3. 依赖关系与执行顺序

```mermaid
flowchart LR
    T01[V22-T01 角色与裁决] --> T02[V22-T02 管理区壳层]
    T01 --> T05[V22-T05 确认与审计]
    T01 --> T07[V22-T07 Agent 草稿与停用]
    T03[V22-T03 工具目录与策略] --> T04[V22-T04 受控工具执行]
    T04 --> T05
    T02 --> T06[V22-T06 工具与确认界面]
    T05 --> T06
    T02 --> T08[V22-T08 Agent 中心界面]
    T07 --> T08
    T02 --> T09[V22-T09 运行环境面板]
    T02 --> T10[V22-T10 总览与筛选]
    T05 --> T10
    T11[V22-T11 预览与归档]
    T06 --> T12[V22-T12 真实推理与验收]
    T08 --> T12
    T09 --> T12
    T10 --> T12
    T11 --> T12
```

1. **第 1 波（可并行）**：T01 角色与裁决、T03 工具目录与策略、T11 预览与归档。它们分别打底权限、工具策略与独立收尾项。
2. **第 2 波**：T02 管理区壳层（消费 T01）、T04 受控工具执行（消费 T03）、T07 Agent 草稿与停用（消费 T01 权限）。
3. **第 3 波**：T05 单次确认与审计（消费 T01、T04）、T08 Agent 中心界面（消费 T02、T07）、T09 运行环境面板（消费 T02）。
4. **第 4 波**：T06 工具与确认界面（消费 T02、T05）、T10 总览与任务筛选（消费 T02、T05）。
5. **第 5 波**：T12 真实推理与试点验收（消费全部任务与外部授权条件）。

## 4. 工作包与需求映射

| 工作包 | 承接任务 | 关键需求 |
|---|---|---|
| W00 基础工程 | T01、T03、T05、T07、T11 | 角色 / 工具 / 审批 / Agent 草稿 / 归档契约与 v1 样本、HTTP 导出（C11 回归） |
| W01 身份授权 | T01、T02、T05 | 单账户多角色（能力底座 / 管理视图）、活动角色切换、能力裁决、审计记录、单用户三档审批级别（IAM-001~003、AP-004） |
| W02 Agent 与配置 | T07、T08、T09 | Agent 草稿 / 发布 / 版本 / 停用、运行环境面板（AG-001~003、AG-010、AG-011、RT-001/006/007） |
| W03 工作台与输入 | T02、T06、T10 | 管理区壳层、角色切换器、总览、任务筛选、确认界面（WB-001/002/005、AP-002） |
| W04 受理与调度 | T04、T07、T11 | 工具策略快照、停用校验、归档时排队取消（TS-002/003、AG-011、WS-009） |
| W05 双适配器 | T04 | Codex 审批请求处理、Pi 工具受控放行（RT-002/003、AP-002/003、TS-004） |
| W06 事件与详情 | T04、T06、T11 | 工具调用事件与时间线、确认卡片、受限预览（TS-004、EV-001、AR-008） |
| W07 停止与核查 | T05 | 确认过期 / 取消 / 失效、执行前复核、审计（AP-006、AP-007） |
| W08 工具与审批 | T03、T04、T05、T06 | 工具目录、绑定、默认拒绝策略、单次确认与审计（TS-001~004、TS-009、AP-001/004/006/007） |
| W09 产物交付 | T11 | 受限预览增强；归档空间历史文件仍可查（AR-008、DATA-001） |
| W11 发布与试点 | T12 | 真实推理、桌面冒烟与 e2e、发布证据（MVP-16、MVP-21~23、C11） |

## 5. 技术落点

| 能力 | 主要落点 | 明确不做 |
|---|---|---|
| 角色与权限裁决 | `packages/contracts/src/public/identity.ts`（新增）、`packages/platform-core/src/identity/`、`packages/platform-core/src/application/`、`packages/storage/src/sqlite/`、迁移、`apps/platform-host/src/desktop-dispatch.ts`、`apps/desktop/src/` | 多账户、成员开通 / 停用 / 撤权页面；用角色切换绕过所选审批级别或工具硬边界 |
| 管理区壳层 | `packages/react-app/src/app/`、`src/layouts/`、`src/features/admin/`（新增）、`packages/client/src/` | 新设计系统；把管理页混入工作台四栏 |
| 工具目录与策略 | `packages/contracts/src/public/tools.ts`（新增）、`packages/platform-core/src/governance/tool-policy.ts`（新增）、`agents/agent-release.ts`、`packages/storage/src/sqlite/`、迁移 | 完整 Skill 目录管理界面；MCP 连接；未登记工具放行 |
| 工具执行与适配 | `packages/contracts/src/internal/`、`packages/runtime/src/adapters/codex/`、`pi-rpc/`、`packages/runtime/src/runner/`、`packages/platform-core/src/execution/`、`apps/worker/src/` | 在 Worker 内直接批准；绕过宿主策略；按进程名批量终止 |
| 单次确认与审计 | `packages/contracts/src/public/approvals.ts`（扩展现有 schema）、`packages/platform-core/src/governance/`、`application/`、`packages/storage/src/sqlite/`、迁移、HTTP 路由 | 跨进程持久待办、分派、批量审批（AP-005 后置） |
| 工具与确认界面 | `packages/react-app/src/features/task-detail/`、`src/features/admin/approvals/`、`packages/client/src/` | 在页面判断宿主路径或工具策略；把 202 当成功 |
| Agent 草稿与停用 | `packages/contracts/src/public/agents.ts`、`packages/platform-core/src/application/publish-agent.ts`、`agents/agent-release.ts`、`packages/storage/src/sqlite/`、迁移 | 原地覆盖已发布版本；删除历史版本；草稿不完整时允许发布 |
| Agent 中心界面 | `packages/react-app/src/features/admin/agents/`、`packages/client/src/` | 富文本指令编辑器；Skill 选择器（后置） |
| 运行环境面板 | `packages/contracts/src/public/runtime-diagnostics.ts` 或新增 `runtime-overview.ts`、`packages/platform-core/src/application/`、`src/features/admin/runtime/` | 原始日志存储与展示；无授权的凭证字段 |
| 总览与筛选 | `packages/contracts/src/public/tasks.ts`、`packages/storage/src/sqlite/tasks-repo.ts`、`packages/react-app/src/features/workbench/`、`task-detail/` | 新建索引表或检索服务；跨授权范围返回条目 |
| 预览与归档 | `packages/react-app/src/features/deliveries/`、`packages/contracts/src/public/workspaces.ts`、`packages/platform-core/src/workspaces/`、迁移 | 执行脚本 / HTML；绕过一次性票据；归档时删除历史 |
| 验收 | `docs/features/v0.2.2/evidence/release-acceptance.md`、`apps/desktop/smoke/`（`task-smoke.ts`、`workbench-smoke.ts`、`admin-smoke.ts`）、`apps/desktop/smoke.mjs`、`tests/` | 用模拟结果替代真实推理证据；把未验证项写成通过 |

## 6. 验收与风险

- 对应 v0.2.1 已完成的 **MVP-16、MVP-21 ~ MVP-23、C11** 回归，以及 P0 新增行为与 P1 选入项的专项用例；离线自动化用临时库、隔离目录与可控替身。
- 真实推理受限项沿用 [v0.2.0 验收 §5](../v0.2.0/evidence/release-acceptance.md#5-未验证项与剩余风险) 与 v0.2.1 记录，不在本版本重复补齐或改写成通过；补齐需要授权、额度与匹配版本的外部条件，并由 T12 逐条记录。
- 角色、工具、审批、Agent 草稿、归档的公共契约变化必须更新 [v1 样本](../../../tests/fixtures/contracts/v1.json)、正反例和 HTTP 路由导出；新增操作须在 client、Preload、桌面分发中显式注册。
- 三档审批级别与工具硬边界的分离（级别只决定是否确认，不放宽登记 / 绑定 / 路径 / 白名单）、确认过期与执行前复核、角色切换后的缓存封闭清理是本版最高风险点，需在集成测试与桌面冒烟中各有专项证据。
- 证据记录版本、时间、操作、脱敏状态与结果，不提交私钥、凭证、机器绝对路径、用户正文、原始日志或真实数据库。

## 7. 执行约定

- 在仓库根目录运行 `AGENTS.md` 中的命令；新增文件、测试与脚本由对应任务创建。
- 默认启动、发现、CI 与冒烟不发送推理请求；`202` 仅表示命令已受理。
- 完成每个任务后同步任务卡 §9、本计划 §2 与路线图对应状态；接口变化运行 `pnpm api:export` 核对已启用路由与响应。
- 任务卡中的状态与实施记录须如实填写；未执行的检查写「未验证」并说明原因，不勾选为完成。

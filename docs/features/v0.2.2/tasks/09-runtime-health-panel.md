# V22-T09 能力与运行环境面板

> 计划日期 2026-12-18 · 状态 已完成 · [v0.2.2 实现任务计划](../00-Implementation-Plan.md) · [任务索引](../README.md)
>
> 前置 V22-T02；基线为 v0.2.1。追踪需求 RT-001、RT-006、RT-007 的可见面。界面细节见 [UI 设计 §4.2](../ui-design.md#42-能力与运行环境v22-t09)。

## 1. 任务目标

在管理区提供「能力与运行环境」页面：展示 Pi / Codex / Magpie 网关与模型引用的可用状态、版本、最近探测与影响范围，支持只读重新探测与启停，并提供脱敏诊断入口。

## 2. 背景与当前问题

引擎与模型探测结果只在提交前运行摘要和诊断摘要中零散可见；运行配置硬编码为代码单一源，管理员没有集中查看与重新探测的入口；真实推理受限、网关冷却与版本不兼容时缺少集中排障页面。

## 3. 要实现的功能

- **只读查询**：新增 `runtime.overview`（Admin 角色），汇总引擎（Pi / Codex / Magpie）状态（ready / degraded / unavailable / incompatible）、版本、最近探测时间、影响范围说明、模型引用列表（可用 / 仅目录 / 推理已验证 / 冷却中 / 受限及原因与冷却截止）、最近诊断编号；不返回原始日志、凭证、宿主路径或用户正文。
- **重新探测**：新增 `runtime.reprobe`（Admin 角色，命令、幂等键），触发既有只读探测路径（不发送推理请求），返回更新后的状态或失败原因；探测失败保留原状态并提示。
- **启停**：按现有配置能力提供引擎配置启停（若某引擎不支持运行时启停则只读展示并说明）；启停需确认并记录审计。
- **页面**：引擎状态卡片、模型引用列表、顶部降级说明条、重新探测按钮；行点击打开右侧脱敏诊断抽屉（复用 `runtime.diagnostics` 与 `DiagnosticSummary`）。
- **权限**：仅 Admin 可访问与操作；其他角色菜单不可见，直接调用被拒绝且零写入。

## 4. 不在本任务范围与功能边界约束

不新增原始日志存储或展示；不发送推理请求；不实现模型凭证配置编辑（凭证仍以安全引用配置）；不改变引擎发现与兼容判定逻辑（契约制推广归 T12）；不暴露宿主路径、凭证或用户正文。

## 5. 实现步骤

主要落点为 `packages/contracts/src/public/runtime-diagnostics.ts` 或新增 `runtime-overview.ts`、`packages/platform-core/src/application/`、`packages/platform-core/src/catalog/`、`apps/platform-host/src/desktop-dispatch.ts`、`packages/client/src/`、`packages/react-app/src/features/admin/runtime/`（新增）、`tests/`。

1. 定义 `runtime.overview` / `runtime.reprobe` 契约、错误码与 v1 样本。
2. 在 application 层聚合现有探测与模型访问状态，投影白名单字段。
3. 注册 client / Preload / 桌面分发 / HTTP 路由，接入审计。
4. 实现管理区页面：状态卡片、模型列表、降级说明条、重新探测与诊断抽屉。
5. 补越权、探测失败、冷却 / 不兼容状态与零推理请求测试。

## 6. 测试要求

- `runtime.overview` 返回状态、版本、最近探测、影响范围与模型状态，字段白名单不含原始日志、凭证、宿主路径或正文。
- 非 Admin 调用被拒绝且零写入；重新探测不发送推理请求，失败时保留原状态。
- 页面覆盖加载、空态、降级、失败与无权限状态。

## 7. 完成标准(DoD)

- [x] `runtime.overview` / `runtime.reprobe` 契约、服务与路由齐备。
- [x] 管理区运行环境页面可用，覆盖降级与失败状态。
- [x] 权限与脱敏边界有测试覆盖。
- [x] `pnpm check` 通过；桌面冒烟在 T12 统一验证。

## 8. 验收方式

```bash
node --test tests/integration/runtime-diagnostics.test.mjs
node --test tests/integration/pi-probe.test.mjs
node --test tests/integration/codex-probe.test.mjs
node --test tests/contracts/*.test.mjs
pnpm api:export
pnpm check
```

## 9. 实现记录

| 记录项 | 实施结果 |
|---|---|
| 实施日期、分支和提交 | 2026-12-24；分支 `main`；基线提交 `1e5d64e`（改动保留在工作区，未执行 `git commit`）。 |
| 实际修改与关键决策 | 1. 契约与路由：新增 `packages/contracts/src/public/runtime-overview.ts`（`runtime.overview` 查询、`runtime.reprobe` 幂等命令、`GET /api/v1/runtime/overview`、`POST /api/v1/runtime/reprobe`），严格空对象输入、白名单 DTO、枚举与交叉一致性校验；补充 v1 样本与 `tests/contracts/runtime-overview.test.mjs`。`internal/worker.ts` 的 `gatewayProbeSchema` 增量添加可选 `version` 并在 `magpie-probe.ts` 透传，仅用于展示，不改变兼容判定。桌面 dispatch/bridge/preload/renderer client、Web/HTTP client 与路由、Handler 表和 `compose.ts` 全链路装配完成。<br>2. 领域与应用：将 `routeAccess` 原样抽取至纯函数模块 `catalog/model-access.ts`（`pi-catalog.ts` 复用，准入语义不变）；新增纯投影 `catalog/runtime-health.ts` 与编排 `application/runtime-overview.ts`。<br>3. 关键决策：(a) 面板独立维护内存 `lastGood` 快照与并发去重 `pending`，不污染 `PiCatalog` 的准入缓存，探测失败保留上次成功的引擎/模型状态与 `probed_at`；(b) 仅 Worker 链路故障（抛错、结构校验失败或 `gateway.reason === 'worker_unavailable'`）判定 `probe_ok: false` 并返回 `failure_code`；引擎/网关缺失、冷却或不兼容是探测成功事实（`probe_ok: true`）；(c) 模型策略与运行时的关联从自有 Agent 当前发布/草稿的 profile `runtime` 推导，不按名称猜测；已知 `model_restrictions` 优先于探测可用性；(d) 启停按 §3 回退为只读：Pi/Codex 按任务拉起、Magpie 独立管理，三者 `can_toggle: false` 并附中文 `toggle_note` 说明，UI 展示禁用按钮与内联说明，不伪造确认开关；(e) 幂等与审计分阶段提交：事务外执行只读探测，提交事务内复核 Admin 角色与幂等赢家，回执写 `requests`（`resource_id='runtime'`），审计写 `audit_entries`（`operation='runtime.reprobe'`，`succeeded`/`read_only_probe` 或 `failed`/失败码），重放零探测零重复写入；(f) 权限：映射 `runtime.manage`（仅 Admin），先鉴权再探测并在异步返回后复核；前端非 Admin 菜单隐藏、页面无权限态且不自动重试，状态卡片、模型列表、顶部降级条、重新探测反馈与复用 `DiagnosticSummary` 的右侧脱敏抽屉齐备，审计页补充 `runtime.reprobe` 文案。 |
| 数据库与迁移 | 无新增表、无表结构变更或迁移。复用现有 `requests`、`audit_entries`、`model_restrictions`、`catalog_versions`、`agents`/`agent_versions`/`agent_drafts` 与 `tasks`/`turns`。 |
| 仓储与投影 | 只读仓储：经既有 `tx.agents.listOwnedAgents`/`findRelease`/`findDraftByAgent`/`findCatalogVersion`/`listCatalogVersions('model')` 解析模型策略到运行时的绑定与候选路由；`tx.modelRestrictions.active(now)` 读取冷却/受限；`tx.tasks.listRecentOwned(actorId, undefined, 50)` 仅取 `binding.runtime`、`binding.route` 和 `task.diagnosticId` 生成最近诊断编号索引，不读取 `goal`/`instructions`。写入仅限 `tx.requests.add` 与 `tx.audit.add`。投影：`catalog/runtime-health.ts` 纯函数将兼容矩阵映射为 `ready`/`degraded`/`unavailable`/`incompatible`，模型访问映射为 `catalog_only`/`cooldown`/`restricted`（`available`/`inference_verified` 已在契约与 UI 就绪），最终由 `runtimeOverviewResultSchema` 严格白名单校验后输出。 |
| 验证命令、结果与证据 | 环境默认 Node 为 v22，以下命令均在 `PATH="/e/programfiles/nodejs:$PATH"`（Node v24.15.0）下通过：<br>- `node --test tests/integration/runtime-diagnostics.test.mjs`：2/2 通过。<br>- `node --test tests/integration/pi-probe.test.mjs`：16/16 通过。<br>- `node --test tests/integration/codex-probe.test.mjs`：7/7 通过。<br>- `node --test tests/contracts/*.test.mjs`：84/84 通过（含新增 6 项契约测试与 v1 样本）。<br>- `pnpm api:export`：通过，产物 `apps/platform-host/openapi.v1.json`（gitignore 忽略）包含 `/api/v1/runtime/overview` 与 `/api/v1/runtime/reprobe`。<br>- `pnpm check`：通过（ESLint、依赖边界 372 文件 0 豁免、`tsc -b`、构建；单元 232/232、契约 84/84、集成 350/350 全部通过，含新增 `tests/integration/runtime-overview.test.mjs` 6 项与 `tests/unit/runtime-overview-ui.test.mjs` 7 项）。<br>测试证据覆盖：非 Admin（Member/Builder/Approver）桌面与应用层越权调用返回 `ROLE_FORBIDDEN`，全表行数零变化、探测次数零增长；HTTP 200/400/403 与未装配 403 fail-closed；正文/凭证/路径标记不出现在响应中；路由/共享配额/网关冷却与 Magpie 降级、引擎不兼容/降级映射；探测失败保留 `probed_at` 与上次状态并写失败审计、重放不重复探测或落库；全程未发送推理命令。 |
| 偏差、未验证项及后续处理 | 1. 桌面冒烟 `pnpm test:e2e:desktop` 按 DoD 约定留待 T12 统一验证，本次未执行；桌面 bridge/preload/dispatch 已通过 `tsc` 构建与既有测试。<br>2. 真实推理验证属 T12 范围且本任务禁止发送推理请求，当前可用模型状态投影为 `catalog_only`；`available`/`inference_verified` 枚举已在契约、标签与徽标中支持。<br>3. 引擎启停因当前架构不支持而按任务 §3 回退为只读展示并说明，未新增启停命令；后续如支持启停需单独任务补充确认与审计。<br>4. 工作区改动未提交，后续提交需用户确认。 |

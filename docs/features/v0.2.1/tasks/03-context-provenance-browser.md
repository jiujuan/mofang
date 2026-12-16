# V21-T03 上下文来源浏览

> 计划日期 2026-12-16 · 状态 已完成（桌面冒烟未验证） · [v0.2.1 实现任务计划](../00-Implementation-Plan.md) · [任务索引](../README.md)
>
> 无前置任务；基线为已验收的 v0.2.0（V02-T12）。追踪需求 CT-002。消费 v0.2.0 T03 已落库的 context v2 快照。

## 1. 任务目标

让成员按轮查看执行时实际参考的上下文来源：快照版本与摘要、历史消息 / 附件 / 产物引用、授权依据与原生会话绑定，全部只读且受资源授权约束。

## 2. 背景与当前问题

v0.2.0 的 T03 已装配并固定引擎无关的上下文，写入 `snapshots(kind='context', schema_version)`，并记录了 Pi / Codex 的原生会话绑定；T09 记录了交付来源。但这些数据目前只有后端与测试消费，页面没有入口，用户无法核对「这一轮到底参考了什么」。

## 3. 要实现的功能

- **只读查询**：新增 `tasks.context`（输入 task_id、turn_id / execution_id，输出按轮来源投影），复核任务所有权与工作空间归属；不是任务所有者或不在授权空间内一律拒绝。
- **投影内容**：schema_version、snapshot_digest、captured_at、历史消息引用（message_id / turn_id / role / sequence）、附件引用（id / 摘要 / 有效期 / 授权结论）、产物引用（artifact_id / 执行号 / 版本 / 摘要）、授权依据（basis / auth_version / security_epoch）与原生会话绑定摘要（runtime / bound_at / ended_at）。
- **隐私边界**：不返回消息正文、附件正文、宿主路径、凭证或完整快照 JSON；必要的文本只显示摘要或脱敏结果。
- **界面**：在任务详情按轮展示可折叠的来源卡片，显示快照版本与摘要、各类引用数量与授权依据；点击可查看允许展示的引用明细；读取失败提供重试入口。
- **兼容**：v1 快照也给出可展示的最小投影（schema_version=1、引用为空、authorization 为空），不伪造来源。

## 4. 不在本任务范围与功能边界约束

不做上下文预算与裁剪（CT-003）、不做来源图谱或跨任务检索；不修改已固定快照；不返回用户正文；不绕过一次性票据与交付授权；不改变 ADR-0003 的助手对话协议。

## 5. 实现步骤

主要落点为 `packages/platform-core/src/context/context-repo.ts`、`packages/platform-core/src/application/`、`packages/contracts/src/public/`、`packages/client/src/`、`packages/react-app/src/features/task-detail/`、`tests/`。

1. 定义只读查询契约、错误码与 v1 样本，明确允许返回的字段白名单。
2. 复用 `loadTurnContextView` 与 `sensitive-filter` 投影来源，逐字段过滤，不直接序列化快照。
3. 在 client、Preload、桌面分发中注册查询，并补 HTTP 路由导出。
4. 在工作台按轮渲染来源卡片，处理加载中、空数据、失败与撤权状态。
5. 补跨空间越权、v1 兼容、字段白名单与界面渲染测试。

## 6. 测试要求

- 授权成员能看到与落库 digest 一致的快照版本与来源投影。
- 非所有者 / 其他空间访问被拒绝；跨轮、跨任务引用被拒绝。
- 投影中不含用户正文、附件正文、宿主路径或凭证。
- v1 快照返回最小投影且不伪造附件 / 产物来源。
- 桌面白名单与 HTTP 路由只暴露已注册查询。

## 7. 完成标准(DoD)

- [x] `tasks.context` 契约、样本、正反例与路由导出齐备。
- [x] 按轮来源可在页面查看，字段白名单与隐私边界有测试证据。
- [ ] `pnpm check` 与桌面冒烟通过。

## 8. 验收方式

```bash
node --test tests/integration/context.test.mjs
node --test tests/integration/contracts.test.mjs
node --test tests/contracts/*.test.mjs
pnpm api:export
pnpm check
pnpm test:e2e:desktop
```

## 9. 实现记录

| 记录项 | 实施结果 |
|---|---|
| 实施日期、分支和提交 | 2026-12-16，`main`，基线 `1959934`；按约定未自动提交。 |
| 实际修改与关键决策 | 新增只读查询 `tasks.context`（`kind: 'query'`、`idempotency: 'none'`），服务在 `packages/platform-core/src/application/task-context.ts`：经 `forMember` + `ownedTask` 复核成员身份、任务所有权与空间归属，非所有者/跨任务执行/不存在的轮次统一 `RESOURCE_NOT_FOUND`，不泄露资源是否存在；按轮选取当前执行（带 `attempt_no`），显式 `execution_id` 可读取旧尝试固定快照。投影复用 `loadTurnContextView` 做摘要校验（缺失/篡改/摘要不匹配一律 `INTERNAL_ERROR`，不返回快照原文），只逐字段输出白名单：`schema_version / snapshot_digest / captured_at / history_messages / input_refs / artifact_refs / authorization / native_bindings`；附件与产物名称经 `filterSensitiveContent` 过滤，附件授权结论固定为捕获时的 `allowed`；不返回消息正文、`object_ref`、`native_session_id`、`actor_id/workspace_id/instance_id`、凭证或完整快照 JSON。v1 快照最小投影为 `schema_version: 1`、引用为空、`authorization: null`，不伪造来源。在 client、Preload、renderer 桌面客户端、桌面分发白名单与 HTTP 路由显式注册；`createHttpApp` 第三参数注入 `TaskContextRouteDeps`，未注入时 fail-closed 返回 403 `CAPABILITY_REQUIRED`，并导出到 OpenAPI。界面新增右侧任务详情内的 `ContextSourcePanel`（`use-task-context.ts` 查询，随任务详情/撤权/受理路径失效）：按轮渲染默认折叠的 `<details>` 来源卡片，摘要行显示轮次、尝试号、快照版本、摘要前 12 位、历史消息/附件/产物数量与授权依据；展开显示执行 ID、快照版本与完整摘要、捕获时间、授权依据、原生会话绑定、历史消息/附件/产物引用明细，处理加载中、空记录、失败重试与撤权提示。卡片只读，不提供任何修改入口。 |
| 契约与投影扩展 | 公共契约加法扩展：新增 `packages/contracts/src/public/context.ts`，定义 `taskContextInputSchema`（strict：`task_id`、可选 `turn_id` / `execution_id`）、来源投影各子结构、`taskContextResultSchema`、`taskContextOperation`、`taskContextQuerySchema` 与 `taskContextHttp`（`GET /api/v1/tasks/:task_id/context`，查询参数 `turn_id?` / `execution_id?`，成功状态 200），并在 `public/index.ts` 导出全部 schema 与类型。v1 样本新增 `taskContext`（v2 含历史消息、附件、产物、授权与原生绑定）与 `taskContextV1`（v1 最小投影）；契约测试覆盖字段白名单、额外字段拒绝、非法 `schema_version`、短摘要、非 `allowed` 授权结论、非法查询与 HTTP 常量。 |
| 数据库与迁移 | 无新增迁移与表结构变更；读取既有 `snapshots(kind='context')`、`runtime_session_bindings`、`turns/executions/messages/input_refs`。 |
| 验证命令、结果与证据 | `node --test tests/contracts/*.test.mjs` 43 项通过；`node --test tests/unit/*.test.mjs` 60 项通过（含新增 `context-source.test.mjs` 校验摘要截断与来源摘要文案）；`node --test tests/integration/task-context.test.mjs` 3 项通过（按轮投影与落库 digest/captured_at 一致、重试旧/新尝试分别可读、轮次/执行过滤、跨任务与跨成员拒绝、白名单键集合与无正文/凭证/宿主路径/原生会话 ID 泄漏、调用零写入、v1 最小投影、摘要篡改 fail-closed、未注册任务服务 `CAPABILITY_REQUIRED`）；`node --test tests/integration/contracts.test.mjs` 4 项通过（默认 OpenAPI 路径含来源查询、未注入服务 403、200 投影、查询校验与 400/401/403/404 映射）；`node --test tests/integration/*.test.mjs` 首轮 188 项通过，复跑 186 项通过 / 2 项失败均来自既有 `codex-worker.test.mjs`「Codex rejects tool and approval paths…」时序抖动，重跑通过，与本任务无关；`node apps/platform-host/dist/export-api.mjs` 导出含 `/api/v1/tasks/{task_id}/context`；`pnpm lint`、`pnpm check:boundaries`、`pnpm typecheck`、`pnpm --filter @mofang/react-app build` 通过。 |
| 偏差、未验证项及后续处理 | 联调修复：HTTP 来源路由在缺少 `X-Request-Id` 时原回退为空字符串，生成的 `diagnostic_id` 不满足非空约束导致序列化 500；改为缺失或含空白时生成随机 UUID，并在契约集成测试覆盖无请求头场景。本机已有 `pnpm dev` 进程占用 `apps/platform-host/dist/vendor/better-sqlite3/prebuilds/win32-x64.node`，`pnpm build` / `pnpm check` / `pnpm test:e2e:desktop` 在平台宿主构建复制阶段会 `EPERM`，本轮未重跑完整 `pnpm check` 与 Electron 桌面冒烟（沿用 T02 记录：本环境桌面冒烟 150 秒无输出被终止）；为验证本任务，单独用 esbuild 重建 `apps/platform-host/dist/transports/http/index.mjs` 与 `export-api.mjs` 后运行上述测试与导出。需在停止 `pnpm dev` 的环境补跑 `pnpm check` 与 `pnpm test:e2e:desktop`，并在 Electron 中检查来源卡片折叠/展开、键盘焦点、错误重试与撤权状态。`continueTask` 的公共契约仍限制 `artifact_refs` 为空（既有 mvp 约束），本任务未放宽；集成测试通过改写已落库快照的 `artifact_refs` 验证投影白名单，后续若开放续聊产物引用需补真实写入路径的端到端用例。 |

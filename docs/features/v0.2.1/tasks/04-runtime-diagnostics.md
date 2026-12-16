# V21-T04 运行诊断摘要

> 计划日期 2026-12-16 · 状态 已完成（桌面冒烟未验证） · [v0.2.1 实现任务计划](../00-Implementation-Plan.md) · [任务索引](../README.md)
>
> 无前置任务；基线为已验收的 v0.2.0（V02-T12）。追踪需求 RT-008。真实推理受限、双引擎排障需求明确时选入。

## 1. 任务目标

按诊断编号或 Runtime Instance 提供脱敏的启动、协议与错误摘要，让试点排障不必翻原始日志，也不泄露凭证或用户正文。

## 2. 背景与当前问题

任务回执与详情已有 `diagnostic_id`，失败轮次显示失败阶段与诊断编号；Codex 接入后错误来源跨宿主、适配器与网关，但平台没有按实例检索的摘要查询，排障只能依赖本地原始日志。

## 3. 要实现的功能

- **只读查询**：新增 `runtime.diagnostics`，按 diagnostic_id 或 instance_id 返回关联执行、runtime、启动阶段、错误分类、重试 / 受限提示与发生时间。
- **脱敏口径**：只投影预定义枚举与摘要字段；不保存、不返回原始日志、命令参数、宿主路径、凭证、模型正文与附件内容。
- **授权**：调用方只能查询自己有权访问的任务关联诊断；越权返回资源不存在，不暴露实例是否存在。
- **入口**：任务详情失败提示处的诊断编号可打开摘要；无匹配数据时给出明确说明，不由摘要推断执行结果。

## 4. 不在本任务范围与功能边界约束

不做实时日志流、跨用户审计查询、原始日志下载或日志聚合服务；不把诊断摘要当成停止 / 成功的证据；不改变现有错误码语义。

## 5. 实现步骤

主要落点为 `packages/contracts/src/public/`、`packages/platform-core/src/application/`、`packages/react-app/src/features/task-detail/`、`tests/`。

1. 定义查询契约、错误码、字段白名单与 v1 样本。
2. 从已记录的命令回执、事件与诊断编号投影摘要，不新增原始日志存储。
3. 注册 client、Preload、桌面分发与 HTTP 路由导出。
4. 在失败提示处增加摘要入口，并处理无数据 / 越权 / 加载失败状态。
5. 补脱敏、越权与字段白名单测试。

## 6. 测试要求

- 有诊断编号时能返回对应阶段的脱敏摘要。
- 查询输出不含原始日志、路径、凭证与用户正文。
- 跨任务 / 跨空间查询被拒绝且不泄露存在性。
- 无数据时返回明确空结果，界面不推断执行成功或失败。

## 7. 完成标准(DoD)

- [x] 查询契约、脱敏字段与授权边界有测试证据。
- [x] 界面入口可用，且未引入原始日志存储（桌面冒烟未验证，见 §9）。

## 8. 验收方式

```bash
node --test tests/integration/codex-platform.test.mjs
node --test tests/contracts/*.test.mjs
pnpm api:export
pnpm check
```

## 9. 实现记录

| 记录项 | 实施结果 |
|---|---|
| 实施日期、分支和提交 | 2026-12-16，`main`，基线 `ce19f53`；按约定未自动提交。 |
| 实际修改与关键决策 | 新增只读查询 `runtime.diagnostics`（`kind: 'query'`、`idempotency: 'none'`），入参严格二选一：`diagnostic_id`（任务诊断编号或 `runtime.failed` 事件诊断编号）或 `instance_id`（当前本机安装实例）。`instance_id` 只与会话实例比较，不匹配统一 `RESOURCE_NOT_FOUND`；查询仅返回调用方自有且工作空间归属正确的任务，越权与无数据使用同一不泄露存在性的错误。摘要在 `packages/platform-core/src/application/runtime-diagnostics.ts` 从既有 `tasks / executions / commands / receipts / events` 投影：`startup_stage` 由事件状态与命令受理记录推导，错误分类由 `runtime.failed` 事件或执行错误字段推导，未知码折叠为 `INTERNAL_ERROR`；重试 / 受限提示来自固定白名单。只输出预定义枚举与摘要，不新增原始日志、命令参数或快照存储，不返回消息正文、附件正文、宿主路径、凭证、`object_ref`、`native_session_id` 或完整快照 JSON。未注册数据的诊断编号返回空结果，界面明确说明不代表执行成功或失败。 |
| 契约与路由 | 新增 `packages/contracts/src/public/runtime-diagnostics.ts`，导出严格 selector、枚举、白名单输出、`runtimeDiagnosticsOperation` 与 `runtimeDiagnosticsHttp`（`GET /api/v1/runtime/diagnostics`，成功 200）；`public/index.ts` 同步导出 `failurePhaseSchema` 等既有 executions 枚举与 `operationErrorCodes`。v1 样本新增 `runtimeDiagnostics`、`runtimeDiagnosticsRestricted`、`runtimeDiagnosticsEmpty`。client、`DesktopBridge`、Preload、renderer client、桌面分发白名单与 HTTP 路由均显式注册；HTTP 未注入服务时 fail-closed 返回 403 `CAPABILITY_REQUIRED`，已导出到 OpenAPI。 |
| 数据库与迁移 | 无新增表、列或迁移；只读仓储新增 `findOwnedByDiagnostic`、`diagnosticEvents`、`diagnosticEvidence`，返回的命令 / 回执字段已白名单化，`evidence_json` 不出仓储。 |
| 界面 | `task-detail` 在失败轮的“诊断编号”旁渲染可折叠 `DiagnosticSummary`（`use-runtime-diagnostics.ts` 查询）：显示尝试号、runtime、启动阶段与时间、错误码与失败阶段、事件诊断编号、重试 / 受限提示；处理加载中、无数据、加载失败重试与撤权，明确摘要不作为停止或成功证据。 |
| 验证命令、结果与证据 | `node --test tests/integration/codex-platform.test.mjs` 18 项通过；`node --test tests/contracts/*.test.mjs` 46 项通过；`node --test tests/integration/runtime-diagnostics.test.mjs` 2 项通过（按事件 / 任务诊断编号与实例查询、阶段与错误分类、白名单键、敏感标记零泄漏、未知 / 跨成员 / 异实例 `RESOURCE_NOT_FOUND`、空实例结果、零写入）；`node --test tests/integration/contracts.test.mjs` 5 项通过（OpenAPI 新路由、fail-closed、200/400/401/404 映射）；`pnpm api:export` 通过，`openapi.v1.json` 含 `/api/v1/runtime/diagnostics`；`pnpm check` 通过（ESLint、依赖边界、类型检查、构建、单元 / 契约 / 集成测试，191 项集成全通过）。 |
| 偏差、未验证项及后续处理 | 桌面冒烟 `pnpm --filter @mofang/desktop smoke` 在本机失败：`dist/main/index.cjs` 在 Node 下读取 `electron.app.isPackaged` 得到 undefined（错误发生在既有启动代码，非本任务新增逻辑），因此诊断摘要卡片的实际 Electron 展开 / 键盘焦点 / 失败重试状态未人工验证；需在可运行 Electron 的环境补测。为兼容当前 Node 22 下 TS 源码与构建产物可能形成不同 `PlatformError` 类实例，桌面分发和 HTTP 路由新增按已知错误码集合的结构化识别，避免把 `SqliteError.code` 误判为平台错误；`task-acceptance` 等既有回滚用例复测通过。当前本机身份模型只有一个授权账户，跨成员会话以 `SESSION_EXPIRED` 拒绝；跨空间资源由所有权与工作空间联合校验，服务侧越权路径通过未知诊断编号用例覆盖。 |

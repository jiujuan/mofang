# V22-T03 工具目录、Agent 绑定与策略决定

> 计划日期 2026-12-18 · 状态 已完成 · [v0.2.2 实现任务计划](../00-Implementation-Plan.md) · [任务索引](../README.md)
>
> 无前置任务；基线为 v0.2.1。追踪需求 TS-001~003、TS-009。首批受控工具范围：`fs.read`、`fs.write`、`shell.exec`（白名单命令）。

> 注（2026-12-20）：单用户审批级别变更已取代本文件原「单账户下高风险操作禁止自批」的口径，详见 [单用户审批级别](../../single-user-approval/01-Approval-Levels.md)。

## 1. 任务目标

建立首批受控工具的目录、Agent 发布绑定与默认拒绝的策略引擎：未登记、未绑定、参数非法或越出边界的工具调用一律拒绝；可约束的低风险操作给出允许或请求确认；高风险操作给出请求确认或拒绝。

## 2. 背景与当前问题

`platform-core` 的 `governance/` 为空目录；`contracts/public/approvals.ts` 只有样本 schema；`agent-release.ts` 的 `piProfileSchema` 允许 `allowed_tools: []`、`approval_mode: 'none'`，没有工具登记校验。适配器侧 Codex 拒绝所有工具请求、Pi 将 `toolUsed` 判为 `invalid_answer`，平台没有任何工具策略决定能力。

## 3. 要实现的功能

- **工具目录**：登记工具标识、名称、用途、状态（启用 / 停用）、版本、参数约束与风险等级；首批登记 `fs.read`（读本轮输入与执行工作目录内文件，低风险）、`fs.write`（写执行工作目录内文件，低风险，产物候选）、`shell.exec`（仅白名单命令，高风险）。复用 `catalog_versions`（`kind='tool'`）或新增迁移扩展约束；停用工具禁止新绑定。
- **只读查询**：新增 `tools.list`（返回工具标识、名称、用途、状态、版本、风险等级与参数约束摘要，不含凭证或宿主路径）。
- **Agent 绑定校验**：发布与草稿校验（T07 复用）检查 `allowed_tools` 只包含已登记且启用的工具；`approval_mode` 与工具风险组合必须合法；绑定结果写入发布版本的配置摘要。
- **策略决定引擎**：纯函数 `decideToolCall({ tool, args, agentPolicy, executionContext })` 返回 `allow` / `deny` / `require_approval` 与原因码。规则顺序：未登记 / 停用 → 拒绝；未绑定 → 拒绝；参数结构非法 → 拒绝；路径越出允许根目录、符号链接、宿主路径或凭证字段 → 拒绝；`shell.exec` 非白名单 → 拒绝，白名单命中 → 请求确认（高风险）；`fs.read` / `fs.write` 在工作目录内 → 允许（低风险）；其余默认拒绝。
- **执行快照**：受理 / 重跑时把 Agent 的工具策略（允许工具、审批模式、风险规则版本）固定进执行快照，后续策略变更不影响在途执行。
- **脱敏**：策略决定的参数摘要经 `sensitive-filter` 过滤，不含凭证、宿主路径与用户正文。

## 4. 不在本任务范围与功能边界约束

不做完整工具与 Skill 目录管理界面（本版只做最小目录与绑定，管理界面后置）；不做 MCP 连接（TS-007）与工具审核（TS-008）；不在 Worker 内裁决策略；不执行工具调用本身（归 T04）；不实现确认流程与审批表（归 T05）；写事务内不执行工具或等待人工决定；不新建独立进程或服务。

**ToolGateway 边界约束**：工具目录与策略按可抽取为独立 ToolGateway 的端口设计，不依赖 host、数据库与进程；本版以进程内模块实现。独立 gateway 待出现 MCP / 外部工具托管、凭证代理、统一网络出口与配额或多租户治理需求时再立项。

## 5. 实现步骤

主要落点为 `packages/contracts/src/public/tools.ts`（新增）与 `public/index.ts`、`packages/platform-core/src/governance/tool-policy.ts`（新增）、`packages/platform-core/src/agents/agent-release.ts`、`packages/platform-core/src/application/`、`packages/storage/src/sqlite/` 与迁移、`packages/client/src/`、`apps/platform-host/src/desktop-dispatch.ts`、`tests/`。

1. 定义 `tools.list` 契约、工具摘要与错误码，更新 v1 样本与正反例。
2. 迁移登记首批工具与目录版本；仓储提供工具查询与状态检查。
3. 扩展 Agent 发布校验，拒绝未登记 / 停用工具与非法审批模式组合，返回字段级错误。
4. 实现策略决定纯函数与原因码，补路径边界、白名单、默认拒绝等单测。
5. 在任务受理 / 重跑时固定工具策略快照；注册查询与测试。

## 6. 测试要求

- 未登记、停用、未绑定工具一律拒绝；非法参数结构拒绝；路径穿越 / 符号链接 / 宿主路径拒绝。
- `shell.exec` 非白名单命令拒绝，白名单命中返回请求确认；`fs.read` / `fs.write` 工作目录内返回允许，目录外拒绝。
- Agent 发布绑定未登记工具被拒绝且零写入；策略快照随执行固定，不随后续配置变化。
- 策略结果与参数摘要不含凭证、宿主路径与用户正文。

## 7. 完成标准(DoD)

- [x] 工具目录、绑定校验、策略决定与原因码有契约、样本和测试覆盖。
- [x] 执行受理时固定工具策略快照，在途执行不受后续变更影响。
- [x] 公共契约、v1 样本与 HTTP 导出同步更新。
- [x] `pnpm check` 通过。

## 8. 验收方式

```bash
node --test tests/unit/tool-policy.test.mjs
node --test tests/integration/agent-release.test.mjs
node --test tests/contracts/*.test.mjs
pnpm api:export
pnpm check
```

## 9. 实现记录

| 记录项 | 实施结果 |
|---|---|
| 实施日期、分支和提交 | 2026-12-18，`main`，基线 `96f913d`；V22-T03 实现提交 `b309608`。 |
| 实际修改与关键决策 | **公共契约**：新增 `packages/contracts/src/public/tools.ts`，定义 `tools.list`（query，无幂等键，HTTP `GET /api/v1/tools`）、工具摘要（`tool_id` / `name` / `purpose` / `status` / `version` / `risk_level` / `parameter_constraints`）、策略决定 `allow` / `deny` / `require_approval` 与原因码枚举；`packages/contracts/src/internal/tools.ts` 定义 `toolIdSchema`、`toolRulesSchema`（`workspace_read` / `workspace_write` / `shell_command`）、`toolCatalogSpecSchema` 与 `toolPolicySnapshotSchema`；Pi / Codex profile 的 `allowed_tools` 由空元组放宽为非空去重工具列表，`approval_mode` 保持 `none` / `required`。<br>**目录与初始化**：`governance/tool-catalog.ts` 定义 `ToolCatalogRepo` 端口、`initialToolCatalog` 与记录解析；首批内置 `fs.read`（低风险）、`fs.write`（低风险，带 `content_max_bytes`）、`shell.exec`（高风险，命令白名单 `git` / `node` / `npm` / `pnpm` / `ls` / `cat` / `pwd` / `echo`）。`application/tool-catalog.ts` 的 `initializeToolCatalog` 在 Admin 权限下幂等补齐缺失工具，已存在条目（含已停用）不重写、不重新启用、不新增版本；`tools.list` 复用 `agents.read` 能力（Member / Builder / Admin 可读，Approver 拒绝）。<br>**Agent 绑定校验**：`agents/agent-release.ts` 的 `validatePublishConfig` 检查 `allowed_tools` 类型、重复、已登记、已启用、目录规则可解析，并按风险等级校验审批组合（空工具必须 `none`；含高风险工具必须 `required`；仅低风险工具两种模式均可），字段级错误路径为 `profile.allowed_tools[index]` / `profile.approval_mode`；校验失败零写入。发布时绑定工具目录版本写入 `agent_bindings (kind='tool')`，绑定内容纳入 Agent 版本摘要，配置变化会改变摘要。<br>**策略引擎**：`governance/tool-policy.ts` 纯函数 `decideToolCall` 默认拒绝，顺序为未登记 / 停用 → 未绑定 → 参数结构非法 → 凭证字段或路径边界（穿越、绝对路径、宿主路径、盘符、UNC、`file:`、允许根之外、符号链接命中）→ `shell.exec` 白名单与参数限制 → 风险分级（高风险在 `required` 下返回 `require_approval` / `approval_required`，在 `none` 下拒绝为 `approval_unavailable`；低风险工作目录内允许）；参数摘要与工具 ID 经 `sensitive-filter` 过滤并截断，`fs.write` 的 `content` 只输出字节数，不输出正文。<br>**执行快照**：`application/pi-catalog.ts` 发布解析时汇总 `toolPolicy`（规则版本 `1`、`allowed_tools`、`approval_mode`、绑定工具规则）；`submit-task.ts` 与 `continue-task.ts` 将 `tool_policy` 写入执行快照 `policy`，`retry-task.ts` 沿用原有快照复制逻辑，在途重试不受后续工具目录或 Agent 配置变化影响；旧快照缺少 `tool_policy` 仍可读取与续接。<br>**接线**：`PlatformClient` 增加 `listTools`，桌面桥 / Preload / renderer 客户端、`desktop-dispatch.ts`、`embedded.ts` 注册 `tools.list`；`apps/platform-host/src/transports/http/tools.ts` 注册 `GET /api/v1/tools`，未注入服务时以 `CAPABILITY_REQUIRED` 失败关闭，并映射未授权、会话过期与非法输入。 |
| 数据库与迁移 | 无新迁移；复用现有 `catalog_entries` / `catalog_versions`（`kind='tool'`）与 `agent_bindings`（`kind='tool'`）表，未改动 Drizzle schema。 |
| 仓储与投影 | 新增 `ToolCatalogRepo`（`findLatestTool` / `ensureTool` / `listTools` / `listBound`）及 SQLite 实现 `packages/storage/src/sqlite/tools-repo.ts`，在 `LocalTransaction` 上暴露 `tx.tools`；`agents-repo` 的 `publish` 新增写入工具绑定；`tools.list` 作为只读投影输出目录摘要。 |
| 验证命令、结果与证据 | `node --test tests/unit/tool-policy.test.mjs`：7 项通过（未登记 / 停用 / 未绑定拒绝、非法参数、凭证字段与正文脱敏、路径 / 符号链接 / 宿主路径、允许路径与确定性摘要、白名单与审批模式、默认拒绝）；`node --test tests/integration/tools-catalog.test.mjs`：3 项通过（幂等初始化与停用保持、`tools.list` 排序与能力裁决、HTTP 路由与错误映射）；`node --test tests/integration/agent-release.test.mjs`：5 项通过（发布绑定校验与零写入、绑定写入与摘要变化、任务受理 / 重跑 / 续接快照固定与旧快照兼容）；`node --test tests/integration/contracts.test.mjs`：6 项通过；`node --test tests/contracts/*.test.mjs`：53 项通过；`pnpm api:export`：退出 0，重新生成（已忽略的）`apps/platform-host/openapi.v1.json` 并包含 `GET /api/v1/tools`；`pnpm check`：退出 0（ESLint、依赖边界、类型检查、构建、单元 / 契约 / 集成共 217 项全部通过）。 |
| 偏差、未验证项及后续处理 | 未新增迁移：任务卡允许复用 `catalog_versions (kind='tool')`，首批工具通过 `initializeToolCatalog` 幂等种子写入而非迁移硬编码；停用状态通过 `catalog_entries.status` 控制，停用工具不会重新启用。未执行工具调用本身、确认流程与审批表、MCP / Skill 目录管理界面（分别归 T04、T05、T07 / T08）。按任务约定未运行 `pnpm test:e2e:desktop` 或 Electron 人工操作，桌面环境中 `tools.list` 的桥接与 UI 消费待 T04 / T06 / T08 接线时验证。Node 版本为 v22.23.4，仅触发 `engines` 警告，不影响检查结果。 |

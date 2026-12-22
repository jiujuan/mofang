# 放开 Pi 受控工具：根治 DSML 外泄的实施计划

> 2026-12-22 · 实施计划 · 上游依据：[续聊中 DSML 原文外泄诊断](./README.md) 与 `docs/features/v0.2.2/tasks/03-tool-catalog-and-policy.md`、`04-controlled-tool-execution.md`。
> 本计划回答「选择放开受控工具这条路」后如何落地，从用户点名的 `engines.toml` 与 `pi-probe-rpc.ts` 开始，按单一职责、高内聚低耦合拆分模块边界。

## 1. 结论与原子性前提

**`engines.toml` 与 `pi-probe-rpc.ts` 是能力开关，不能单独先上线。** Pi 1.10 在原生工具执行前没有 RPC 层拦截点：摘掉 `--no-tools` 后，模型一旦发起 `bash`，Pi 会在自己的进程里直接执行，适配器收到的 `tool_execution_start` 已经是事后事件（`docs/features/v0.2.2/tasks/04-controlled-tool-execution.md` §9 已记录此风险）。因此：

- **前置闸门（M1）与启动开关（M0）必须在同一个发布单元内原子生效**；只允许「闸门就位 + 开关打开」或「两者都不上」，禁止先摘 `--no-tools`。
- 闸门走 Pi 1.10 已验证的扩展事件 `tool_call`（`docs/extensions.md` §Tool Events：*Fired after `tool_execution_start`, before the tool executes. Can block*）+ RPC 扩展 UI 子协议 `extension_ui_request` / `extension_ui_response`（`docs/rpc-extension-ui.md`）。这样宿主在工具真正执行前完成 `worker.tool_request` → `tool_decision` 裁决，失败即 `{ block: true }`。
- 工具白名单首期只开 `read`、`bash`，对应平台目录 `fs.read`、`shell.exec`；**不开 `edit` / `write` / `codemode` / `tool_search`**，避免绕过参数规范化与目录约束。

## 2. 现有链路与 Pi 1.10 能力依据

| 环节 | 现状 | 依据 |
|---|---|---|
| 启动隔离 | `isolationFlags` 固定含 `--no-tools`、`--no-extensions` | `packages/runtime/src/adapters/pi-rpc/pi-probe-rpc.ts:27-30` |
| 能力声明 | `[pi.capabilities] tools = "unsupported"`、`approval = "unsupported"` | `tooling/config/engines.toml:49-56`；生成物 `packages/contracts/src/internal/engines.generated.ts`、`packages/runtime/src/engines.generated.ts` |
| 工具白名单 | Pi 支持 `--tools <list>` 显式 allowlist；`--no-extensions` 仍会加载显式 `-e <path>` | Pi 1.10 `docs/cli.md:123-130,198-201` |
| 前置拦截 | 扩展 `pi.on("tool_call", ...)` 可 `return { block: true, reason }`，早于工具执行 | Pi 1.10 `docs/extensions.md:973-1012` |
| 进程内往返 | RPC 模式下 `ctx.ui.confirm()` 发 `extension_ui_request`，等待客户端回 `extension_ui_response` | Pi 1.10 `docs/rpc-extension-ui.md:3-10,182-194`；`dist/modes/rpc/rpc-types.d.ts:406-476` |
| 宿主裁决 | `worker.tool_request` → `decideToolCall`（默认拒绝）→ `tool_decision` | `packages/runtime/src/runner/runtime-worker.ts:150-226`、`packages/platform-core/src/execution/tool-approval.ts:195-263` |
| 现有缺口 | `pi-execution.ts:120-145` 的 `beginPiTool` 在 `tool_execution_start` 之后才请求裁决；`rpc-client.ts` 未处理 `extension_ui_request` | `packages/runtime/src/adapters/pi-rpc/pi-execution.ts`、`rpc-client.ts` |

## 3. 模块边界（单一职责 / 高内聚低耦合）

| 模块 | 唯一变化原因 | 明确不负责 |
|---|---|---|
| `tooling/config/engines.toml` + 生成物 | 引擎对外声明的能力状态 | 启动参数、RPC 行为 |
| `pi-probe-rpc.ts` | 隔离参数、私有 `agentDir` 配置与闸门注入 | 工具名映射、策略裁决 |
| `pi-tool-guard-source.ts`（新增） | 注入 Pi 进程的闸门脚本文本；只做「拦截 → 询问 → 阻断」 | 平台工具名、策略、文件 IO、日志 |
| `pi-tool-bridge.ts`（新增） | Pi 工具调用 ↔ 平台工具请求/决定的纯映射与关联 | 进程管理、RPC 帧、策略裁决 |
| `rpc-client.ts` | JSONL 帧、请求关联、`extension_ui_request/response` 透传 | 工具语义、策略 |
| `pi-execution.ts` | 执行生命周期与 `tool.*` 事件上报 | 前置裁决、工具映射 |
| `platform-core` 策略与目录 | 固定快照下的默认拒绝与审批级别 | Pi 工具名与参数归一化 |

依赖方向严格向下：`pi-probe-rpc.ts` → `pi-tool-guard-source.ts`；`pi-execution.ts` → `pi-tool-bridge.ts` → `rpc-client.ts`；`pi-tool-bridge.ts` 不导入 `platform-core`，只通过 `requestTool` 注入钩子与宿主解耦。

## 4. 分阶段实施

### M0 · 能力声明与启动开关（用户点名的第一步）

| 文件 | 动作 | 要点 |
|---|---|---|
| `tooling/config/engines.toml` | 修改 | `[pi.capabilities] tools = "native"`；`approval` 暂保持 `"unsupported"`（确认卡片与审批表归 V22-T05/T06，不在本计划内）。`tools` 与 `approval` 均不在 `requiredRuntimeCapabilities`（`packages/contracts/src/internal/runtime.ts:89`），不影响现存兼容门禁 |
| `packages/contracts/src/internal/engines.generated.ts`、`packages/runtime/src/engines.generated.ts` | 生成 | 运行 `pnpm engines:generate`；`pnpm engines:check` 必须一致 |
| `packages/runtime/src/adapters/pi-rpc/pi-probe-rpc.ts` | 修改 | `isolationFlags` 移除 `--no-tools`；增加 `--tools read,bash`；保持 `--no-extensions` 并显式追加 `-e <agentDir>/tool-guard.mjs`；`launchPi` 与 `settings.json` / `models.json` 一并写入闸门文件（0o600）。保留 `--no-mcp`、`--no-skills`、`--offline`、`--no-session`、`--no-context-files` 等隔离 |

**M0 不能单独提交生效**：必须与 M1 同一发布单元合入，否则会出现原生工具未受控执行的窗口。

### M1 · 前置闸门与桥接（根治核心）

1. **新增 `pi-tool-guard-source.ts`**：导出纯文本常量 `piToolGuardSource`。脚本内容仅包含：
   - `pi.on('tool_call', async (event, ctx) => { ... })`
   - 把 `{ toolCallId: event.toolCallId, toolName: event.toolName, input: event.input }` 序列化进 `ctx.ui.confirm(title, message, timeout)` 的 `message`（内部管道、不落盘、上限 64 KB）
   - 收到 `confirmed === true` 返回 `undefined` 放行；否则 `return { block: true, reason: 'tool_denied_by_host' }`
   - 任何异常、超时或字段缺失一律 fail closed 阻断
2. **新增 `pi-tool-bridge.ts`**：
   - `mapPiToolToPlatform(toolName, input)`：纯函数，仅映射首期白名单并严格校验参数形状：
     - `read` `{ path }` → `fs.read` `{ path }`（带 `offset` / `limit` 直接拒绝，避免语义失真后静默读全文）
     - `bash` `{ command }` → `shell.exec` `{ command, args }`（仅做无 shell 元字符的词法切分；含 `&&`、`|`、重定向、`$()`、反引号等一律拒绝，交给 `decideToolCall` 的 `shell_command` 白名单规则）
     - 其余一律 `deny('tool_unregistered')`
   - 维护有界 `requestId → { toolCallId, result }` 表，负责把 `extension_ui_request` 解析为 `ToolRequestInput` 调用 `requestTool`，再把 `ToolRequestResult` 转成 `extension_ui_response`（`confirmed: allow` 或 `cancelled: true`）
3. **修改 `rpc-client.ts`**：新增 `onExtensionUiRequest` 回调与 `sendExtensionUiResponse(id, confirmed)`；`createJsonlRpc` 对 `type === 'extension_ui_request'` 且 `method === 'confirm'` 的记录走回调，不混入 `response` 关联；保持传输层对工具语义无感知。
4. **修改 `pi-execution.ts`**：
   - 用 `createPiToolBridge` 接线 `requestTool`；删除 `beginPiTool` 中的事后裁决（保留 `tool_execution_start/end` 仅用于 `reportToolEvent` 生命周期上报，按 `toolCallId` 关联桥接结果）
   - `tool_call` 阻断导致的 `tool_execution_end.isError` 不污染最终 `candidate_text`；模型会收到工具错误并自行改用文本回答

### M2 · 平台策略与发布绑定（让受控工具真正可用）

- `packages/platform-core/src/agents/pi-preset.ts`：`allowed_tools` 调整为 `['fs.read']`、`approval_mode` 保持 `'none'`。
  - **与只读隔离红线的冲突取舍**：`scheduler.ts:88-91` 的 `requiresWorkspaceWrite` 把 `shell_command` 与 `workspace_write` 同样视为需要写入权限；当前 `workspaceWriteEnabled` 全局关闭，若默认预设绑定 `shell.exec`，所有带工作空间目录绑定的任务都会在准备阶段以 `WORKSPACE_EDIT_UNSUPPORTED` 失败（实测 17 个既有集成用例回归）。因此首期只绑定低风险只读工具 `fs.read`，Pi 侧仍以 `--tools read,bash` 声明工具、由前置闸门对 `bash` 按 `tool_not_registered` fail closed，DSML 原文外泄的根治效果不受影响。
  - **后续放开 `shell.exec` 的条件**：先打开受控写入能力（或按目录/任务授权），同时将 `allowed_tools` 扩为 `['fs.read', 'shell.exec']`、`approval_mode` 改为 `'required'`（`agent-release.ts:111` 要求绑定高风险工具时不得为 `'none'`）；人工确认 UI 仍归 T05/T06，未确认时按 `approval_timed_out` 拒绝。
- **绑定落库是发布的一部分**：`initializePiPreset` 在同一事务内经 `ensureInitialToolCatalog` 幂等补齐内置工具目录，再把 `allowed_tools` 解析为 `toolBindings` 传给 `agents.publish` 并纳入发布摘要；否则执行期 `toolPolicyFor` 会因 `tool_binding_missing` 失败。内置目录 seeding 放在 `governance/tool-catalog.ts`（domain），供 `application/tool-catalog.ts` 与 `agents/pi-preset.ts` 共用，避免 domain → application 反向依赖。
- 执行快照 `tool_policy` 在受理/重跑时固定，沿用 `submit-task.ts` / `continue-task.ts` 既有逻辑，不改公开契约与 `v1.json`。

### M3 · 测试、文档与验收

- 更新 `tests/integration/workspace-engines.test.mjs:197-201`（`hasTools: true` + 工具名断言）与 `tests/integration/pi-worker.test.mjs:169`（启动参数断言）。
- 新增纯函数单测：`pi-tool-bridge` 的映射正反例、shell 元字符拒绝、未知工具拒绝、超时/取消 fail closed。
- 新增集成用例：真实 Pi 1.10 + 本地替身网关，模型发起 `bash` 时断言**宿主先收到 `worker.tool_request` 且工具未执行**；允许则执行并产生 `tool.*` 事件，拒绝则 Pi 阻断且不产生文件副作用。
- 回写文档：`docs/features/arch-refactor/01-Architecture-Audit.md:410`、`docs/architecture/09-Workspace-Directory-and-Execution-Isolation.md:310`、`docs/features/v0.2.2/tasks/04-controlled-tool-execution.md` §9，以及本目录 `README.md` 索引。

## 5. 关键实现约束

1. **参数形状必须与 `decideToolCall` 对齐**：`fs.read` 仅 `{ path }`、`fs.write` 仅 `{ content, path }`、`shell.exec` 仅 `{ command, args }`（`packages/platform-core/src/governance/tool-policy.ts:179-229`）。任何多余字段都会导致 `invalid_arguments`；桥接层必须吞掉 Pi 的 `offset`/`limit`/`timeout` 等可选参数而非透传。
2. **不把工具正文写进诊断或事件**：`extension_ui_request.message` 只走进程内 stdin/stdout 管道，不进入 `worker.report`、SQLite 或日志；`argument_summary` 仍由宿主 `filterSensitiveContent` 脱敏。
3. **超时与取消**：`ctx.ui.confirm` 的 `timeout` 略大于 Worker 的 `approval_deadline_ms + approvalFallbackGraceMs`（`runtime-worker.ts:268`），避免 Pi 先于宿主超时；`abort` / 执行结束时未决 `extension_ui_request` 一律回 `cancelled: true`，不留悬挂工具调用。
4. **响应关联与幂等**：`extension_ui_request.id` 与 `worker.tool_request.request_id` 建立一对一映射，重复请求或未知 `id` 直接拒绝；`tool_decision` 仍由宿主按 `(generation, execution_id, request_id)` 去重。
5. **首期不扩大工具面**：`--tools read,bash` 是显式 allowlist，新增工具必须同时修改白名单、桥接映射与策略绑定三处，缺一不可（fail closed）。

## 6. 验证门禁

| 层次 | 命令 / 场景 | 通过口径 |
|---|---|---|
| 配置 | `pnpm engines:generate && pnpm engines:check` | 两份生成物一致，无 stale |
| 全量 | `pnpm check` | ESLint、依赖边界、类型检查、构建、单元/契约/集成全通过 |
| 桌面 | `pnpm test:e2e:desktop` | 无「本轮执行失败」，工具受控用例产生正确时间线 |
| 真实 Pi | `tests/integration/workspace-engines.test.mjs` 安装 Pi 1.10 用例 | 网关请求 `hasTools: true` 且仅含 `read`/`bash`；拒绝路径下任务副本零改动 |
| 人工复现 | 原始复现场景：长回答失败后同任务追问「重新把上面问题再回答一遍」 | 不再出现 `<｜｜DSML｜｜ calls>` 原文；模型要么通过受控工具查仓库再回答，要么收到明确拒绝后直接回答 |

## 7. 风险与未验证项

1. **Magpie 对 DeepSeek-V4.1-Flash 的系统提示**：若网关仍注入 DSML 工具协议而 Pi 的 `tools` 声明格式不同，模型可能继续输出 DSML 文本；需以真实网关 + 真实模型复现验证，必要时在网关侧关闭注入或保留 M3 的标记拒收作为兜底。
2. **`shell.exec` 白名单与复现命令的落差**：用户复现中的 `ls -la && find ... | head -50` 含 shell 管道，会被 `decideToolCall` 拒绝；首期模型会自动退化为单条命令或纯文本回答，这是策略边界而非缺陷，但需在验收中与用户确认可接受。
3. **人工确认链路**：`require_approval` 的持久化审批表与界面卡片归 V22-T05/T06；本计划不提前实现，首期以超时拒绝 fail closed。
4. **Pi 版本行为**：`tool_call` 阻断与 `extension_ui_request` 子协议基于本机 Pi 1.10.0 文档与类型定义，升级 Pi 时须重跑真实引擎用例。

## 8. 落地记录（M0 + M1 + M2 + M3，2026-12-22）

**已原子落地**：能力开关、前置闸门、桥接与平台策略绑定在同一发布单元生效；人工确认 UI 仍归 T05/T06，首期在未人工确认时按 `approval_timed_out` fail closed。

| 模块 | 落地文件 | 行为 |
|---|---|---|
| 能力声明与启动 | `tooling/config/engines.toml`、`engines.generated.ts`、`pi-probe-rpc.ts` | `tools = "native"`；移除 `--no-tools`，改为 `--tools read,bash`，保持 `--no-extensions` 并显式 `-e <agentDir>/tool-guard.mjs`（0o600） |
| 前置闸门 | `pi-tool-guard-source.ts`（新增） | `session_start` / `agent_start` 发 `notify` 就绪信号；`tool_call` 将 `{toolCallId, toolName, input}` 编码进 `ctx.ui.confirm` 的 `message`，仅 `confirmed === true` 放行，其余 fail closed |
| 桥接映射 | `pi-tool-bridge.ts`（新增） | `read` → `fs.read {path}`（拒绝 `offset`/`limit`）、`bash` → `shell.exec {command, args}`（拒绝 shell 元字符与引号）；重复/畸形/未知请求一律 `cancelled: true` 或 `confirmed: false`；有界决策表与挂起请求取消 |
| 传输与生命周期 | `rpc-client.ts`、`pi-execution.ts` | `extension_ui_request/response` 透传；启动前等待闸门就绪通知，否则 `notStarted('rpc_setup_failed')`；`tool_execution_*` 仅上报已放行调用，通过 `onDecision` 解决「`tool_execution_start` 早于宿主裁决」的时序 |
| 平台策略与发布绑定（M2） | `governance/tool-catalog.ts`、`application/tool-catalog.ts`、`agents/pi-preset.ts` | 内置目录 seeding 下沉到 domain；Pi 预设 `allowed_tools: ['fs.read']`、`approval_mode: 'none'`（避开 `requiresWorkspaceWrite` 与只读隔离的冲突），发布时写入 `toolBindings` 并纳入 digest；`apps/desktop/smoke/checks.ts`、`pi-catalog.test.mjs`、`task-acceptance.test.mjs` 同步断言 |
| 续聊上下文 | `adapters/context.ts`、`pseudo-tool-call-sanitizer.ts`（新增） | role 标签化历史转录前置能力边界说明；仅对 `outcome_notice` 就地剥离 DSML 伪工具调用块并留 `（已省略工具调用标记）`，当前问题与普通历史回答不改写 |

**验证结果与证据**：

- `pnpm engines:generate && pnpm engines:check`：两份生成物一致。
- `pnpm check`（ESLint、依赖边界、类型检查、构建、单元/契约/集成 322/322）：通过。
- `pnpm test:e2e:desktop`：在本次沙箱环境中未通过——`ELECTRON_RUN_AS_NODE=1` 继承导致 Electron 以纯 Node 启动，清除后推进到最后一个 `checkTaskWorkbench` 阶段被沙箱拦截（`wsl.exe` 与 WorkBuddy 凭证文件读取拒绝），属环境限制而非本改动引起；桌面端关键操作仍需在非沙箱环境复核。
- `tests/unit/pi-tool-bridge.test.mjs`：映射正反例、重复与畸形请求、超时/取消 fail closed 全部通过。
- `tests/unit/continuation-context.test.mjs`：Pi/Codex 转录前置能力边界说明，`outcome_notice` 中闭合/未闭合 DSML 调用块就地剥离，当前问题与普通历史回答不被改写。
- `tests/integration/pi-controlled-tools.test.mjs`（真实 Pi 1.10 + 替身网关）：网关请求仅含 `read`/`bash`；`bash {command: 'touch marker.txt'}` 被宿主拒绝后，任务副本无 `marker.txt`、无 `worker.tool_event`，模型收到工具错误后正常回答；`read` 放行路径产生 `started`/`finished` 两条生命周期事件。
- 更新 `pi-probe.test.mjs`、`workspace-engines.test.mjs`、`pi-worker.test.mjs` 与 `worker-peer.mjs` 的 `hasTools: true` 与前置握手断言。
- `tests/integration/pi-preset-tools.test.mjs`（M2，2/2 通过）：默认预设发布幂等、固定快照与 `agent_bindings` 均只含 `fs.read`；`fs.read` 直接允许，`shell.exec` 在默认只读模式下按 `tool_not_registered` 前置拒绝且不产生审批。

**未验证项与剩余风险**：默认预设当前仅开放 `fs.read`，`bash` 仍由前置闸门 fail closed；要在默认配置下放开 `shell.exec`，须先解决受控写入与 `requiresWorkspaceWrite` 的能力对齐（见 §4 M2）；人工确认 UI（T05/T06）与真实 Magpie 网关对 DeepSeek-V4.1-Flash 的 DSML 提示注入未在人工复现中确认；桌面 e2e 环境限制同上。

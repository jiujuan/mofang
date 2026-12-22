# V22-T04 受控工具执行与双引擎适配

> 计划日期 2026-12-18 · 状态 已完成 · [v0.2.2 实现任务计划](../00-Implementation-Plan.md) · [任务索引](../README.md)
>
> 前置 V22-T03；基线为 v0.2.1。追踪需求 TS-002~004、TS-009、AP-002、AP-003。消费 T03 的工具目录与策略决定，确认流程由 T05 落库、界面由 T06 呈现。

## 1. 任务目标

让 Codex 与 Pi 的工具请求都经平台策略裁决后执行或拒绝：Codex 的 server request 按策略响应而不是一律拒绝；Pi 的工具调用按能力声明与白名单受控放行；工具调用事件统一进入时间线，参数与结果脱敏。

## 2. 背景与当前问题

`codex-execution.ts` 对任何 `event.type === 'request'` 直接回 `-32601` 拒绝；`pi-execution.ts` 只要检测到 `toolUsed` / `tool_execution_*` 就把结果判为 `settledFailure('invalid_answer')`。Worker 与宿主之间没有工具请求 / 决定的往返协议，执行事件里也没有统一的工具调用记录。

## 3. 要实现的功能

- **内部协议扩展**：Worker 向宿主发送工具请求（`tool_name`、`arguments_hash`、脱敏参数摘要、执行 / 轮次标识），宿主返回 `allow` / `deny` / `pending_approval`；等待确认期间 Worker 暂停该工具请求，收到决定后继续或拒绝，超时按拒绝处理；Worker 上报工具开始 / 结束 / 失败事件与结果摘要。
- **Codex 适配**：对 `request` 类 server request（如命令执行、文件变更）不再直接拒绝，转为向宿主发起工具请求并按决定响应（接受或拒绝）；无法识别或策略不支持的请求仍拒绝并记录原因；自然结束后的工具结果不判为失败。
- **Pi 适配**：按执行快照中的 `allowed_tools` 与能力声明放行或禁用工具；允许且完成的工具调用映射为统一工具事件；无法拦截的敏感能力保持禁用并在能力说明中标注差异（AP-003）；不再因受控工具调用直接判 `invalid_answer`。
- **目录与隔离**：Worker 只允许在当次执行工作目录与获授权输入内读写；路径越界、符号链接逃逸、宿主路径一律拒绝；工具失败不进入正式交付清单。
- **事件与时间线**：统一事件类型 `tool.requested` / `tool.decided` / `tool.started` / `tool.finished` / `tool.failed`（含工具名、参数摘要、决策、耗时、结果或错误摘要），经现有事件服务按轮投影到时间线；不含原始敏感参数、凭证或宿主路径。
- **停止与恢复**：等待确认期间收到停止请求时按拒绝处理并结束；Worker 重启或回执丢失时保持待确认或失败，不盲目重放工具调用。

## 4. 不在本任务范围与功能边界约束

不做审批表、过期与执行前复核（归 T05）；不做界面卡片与确认交互（归 T06）；不放行未登记工具或任意命令；不在 Worker 内做策略裁决；不改变调度名额、停止绑定与交付校验语义；不按进程名批量终止。

## 5. 实现步骤

主要落点为 `packages/contracts/src/internal/`、`packages/runtime/src/adapters/codex/codex-execution.ts`、`packages/runtime/src/adapters/pi-rpc/pi-execution.ts`、`packages/runtime/src/runner/runtime-worker.ts`、`packages/platform-core/src/execution/execution-control.ts`、`apps/worker/src/`、`tests/`。

1. 扩展内部协议与 Worker 消息，定义工具请求 / 决定 / 超时语义与错误码。
2. 在宿主执行控制中接入 T03 策略决定，处理 `allow` / `deny` / 等待确认（T05 接入前的默认拒绝路径先打通）。
3. 改造 Codex 适配器处理 server request；改造 Pi 适配器按 `allowed_tools` 放行与映射工具事件。
4. 持久化工具调用记录与统一事件，接入时间线投影与脱敏。
5. 补双引擎允许 / 拒绝 / 超时 / 停止 / 重启用例，更新 worker 测试桩。

## 6. 测试要求

- Codex 收到工具 / 审批请求时按策略返回接受或拒绝，不再一律 `-32601`；未绑定工具被拒绝。
- Pi 允许的工具调用成功完成且不判 `invalid_answer`；未绑定或无法拦截的工具被禁用或拒绝。
- 策略拒绝、参数非法、路径越界、命令不在白名单时工具不执行，记录拒绝事件与原因。
- 等待确认期间停止 / 超时按拒绝处理；Worker 重启不重放已执行或未知状态的工具调用。
- 工具事件与摘要不含凭证、宿主路径与用户正文。

## 7. 完成标准(DoD)

- [x] 内部协议、双引擎适配与工具事件有实现和测试覆盖。
- [x] 工具调用受策略与目录隔离约束，越界与未绑定调用被拒绝。
- [x] 时间线能读取工具调用事件且已脱敏。
- [x] `pnpm check` 通过；真实引擎验证由 T12 记录。

## 8. 验收方式

```bash
node --test tests/integration/codex-worker.test.mjs
node --test tests/integration/pi-worker.test.mjs
node --test tests/integration/execution-recovery.test.mjs
pnpm check
```

## 9. 实现记录

| 记录项 | 实施结果 |
|---|---|
| 实施日期、分支和提交 | 2026-12-18，`main`，基线 `bf61133`（V22-T03 文档提交）；实现尚未提交。 |
| 实际修改与关键决策 | **内部协议**：`packages/contracts/src/internal/worker.ts` 新增 `worker.tool_request`（`request_id`、`tool_name`、进程内 `arguments` + sha256 `arguments_hash`、脱敏 `argument_summary`、`allowed_roots` / `symlinks` 事实）、`worker.tool_event`（`started` / `finished` / `failed`、耗时与摘要）、`worker.command.tool_decision`（`allow` / `deny` / `pending_approval` + 原因码）；`startPlanSchema` 增加可选 `tool_policy`，旧快照缺失按「无允许工具」失败关闭。<br>**公共契约**：`packages/contracts/src/public/events.ts` 新增 `tool.requested` / `tool.decided` / `tool.started` / `tool.finished` / `tool.failed` 五类事件，载荷只含工具名、参数哈希、脱敏摘要、决策、原因码、耗时与结果 / 错误摘要；`tools.ts` 原因码追加 `approval_timed_out` / `execution_stopped` / `worker_disconnected`。`tests/fixtures/contracts/v1.json` 与契约测试补样本和正反例。<br>**宿主裁决**：`packages/platform-core/src/execution/execution-control.ts` 为唯一裁决方，读取执行快照固定的 `tool_policy` 调用 `decideToolCall`；校验 generation / 命令 / 修订号与 `arguments_hash`，拒绝 `allowed_roots` 非 `.`、控制字符与不可序列化参数；`require_approval` 仅在内存登记待确认并返回 `pending_approval`，等待期间暂停该请求，`tick` 到期、停止 / 终态结算与连接断开分别按 `approval_timed_out` / `execution_stopped` / `worker_disconnected` 拒绝；按 `(generation, execution_id, request_id)` 去重防重放，`tool.*` 事件按 source key 幂等写入；仅已决 `allow` 的 `worker.tool_event` 可进入时间线，摘要经 `filterSensitiveContent` 脱敏。`scheduler.ts` 从受理 / 续接固定快照读取 `tool_policy` 下发到 start plan；`tasks-repo.ts` 新增 `policyContent(executionId)` 与 `ContentEvent.source`。修复 `appendContent` 在同一事务内连续追加多个事件时复用旧 `session.lastSequence` 的冲突，改为读取当前会话游标。<br>**Worker**：`packages/runtime/src/runner/runtime-worker.ts` 维护待决工具请求表，生成 request id / 参数哈希 / 初始摘要并发送 `worker.tool_request`，等待宿主 `tool_decision`（忽略 `pending_approval`、重复决定幂等），默认 120s 超时按 `approval_timed_out` 拒绝；停止 / 关闭 / 运行结束时拒绝该执行全部待决请求，投递结果按 `execution_stopped` 处理。适配器钩子 `requestTool` / `reportToolEvent` 加入 `adapter.ts`。<br>**Codex**：`codex-execution.ts` 将 `item/commandExecution/requestApproval`、`execCommandApproval` 映射为 `shell.exec`（`{command, args}`），`item/fileChange/requestApproval`、`applyPatchApproval` 映射为 `fs.write`（`{path, content}` 并附带执行根符号链接前缀检测 `tool-facts.ts`）；按宿主决定回复 `{decision:'accept'|'decline'}`，不再一律 `-32601`；仅允许的工具项上报 started / finished / failed；未映射的 server request 仍回 `-32601` 并以 `invalid_answer` 失败关闭。`codex-app-server.mjs` 增加 `rpc.respond`。<br>**Pi**：`pi-execution.ts` 移除 `toolUsed → invalid_answer`，按 `tool_execution_start` / `tool_execution_end` 走 `requestTool`，仅 `allow` 后发布统一工具事件；`pi-probe-rpc.mjs` 返回执行根；原生 `tool_execution_*` 事件经宿主裁决后映射为统一工具事件。<br>**时间线**：`packages/react-app/src/features/task-detail/task-progress.ts` 为五类 `tool.*` 事件增加进度标题；事件投影复用现有 `tasks.timeline` / `sessions.events`。 |
| 数据库与迁移 | 无新迁移；复用既有 `snapshots` 读取固定 `tool_policy`、复用 `events` 表按 `session_id + source + source_key` 幂等写入，仅扩展仓储查询与事件 `source` 字段；确认流程持久化表归 T05。 |
| 仓储与投影 | `tasks.policyContent` 读取 `snapshots(kind='policy', sequence=1)` 并容错旧快照；`tasks.appendContent` 支持 `source: 'adapter' \| 'platform'` 与同事务多事件游标推进；`execution-control` 写入 `tool.requested` / `tool.decided`（平台）与 `tool.started` / `tool.finished` / `tool.failed`（适配器），`sessions.events` 与 `tasks.timeline` 原样投影；React 时间线进度条展示工具事件标题。 |
| 验证命令、结果与证据 | `node --test tests/integration/tool-execution.test.mjs`：8 项通过（策略允许 / 拒绝、路径 / 凭证 / 命令白名单、参数摘要脱敏、待确认登记、超时拒绝、停止拒绝、自然结算与断开拒绝、旧快照缺失 `tool_policy` 拒绝、非法请求忽略 / 拒绝且不泄露原值）；`node --test tests/integration/codex-worker.test.mjs tests/integration/pi-worker.test.mjs`：53 项通过（Codex 审批请求 accept / decline 与未映射 `-32601`、工具事件、超时拒绝；Pi 允许 / 拒绝 / 失败工具事件与不再判 `invalid_answer`）；`node --test tests/contracts/*.test.mjs`：56 项通过（含新增工具事件、工具请求 / 决定 / 事件与 `start.tool_policy` 样本及正反例）；`node --test tests/integration/execution-recovery.test.mjs tests/integration/agent-release.test.mjs ...`：137 项通过；`pnpm api:export`：退出 0，无新增 HTTP 路由，`openapi.v1.json` 无变化；`pnpm check`：退出 0（ESLint、依赖边界、类型检查、构建、单元 / 契约 / 集成共 234 项全部通过）。2026-12-23 受控写入（B1~B5）补充：`node --test tests/integration/workspace-changes-apply.test.mjs` 7 项通过（含 `fs.write` 确认 → 执行 → 封存变更集 → 预览 → 回写用例）；`node --test tests/unit/pi-tool-bridge.test.mjs tests/unit/workspace-staging.test.mjs tests/integration/pi-preset-tools.test.mjs tests/integration/pi-controlled-tools.test.mjs` 通过；`pnpm check` 退出 0（333 项测试）。 |
| 偏差、未验证项及后续处理 | **真实 Pi 工具**：2026-12-18 核实，真实 Pi 1.10 仍以有 tools 启动，原生工具执行已做真实验证；适配器已按统一事件接入宿主裁决并映射 `tool.*` 事件。2026-12-22 放开受控工具：`pi-probe-rpc.ts` 移除 `--no-tools` 并注入前置闸门，宿主拒绝在工具执行前生效（`tests/integration/pi-controlled-tools.test.mjs` 真实 Pi 1.10 用例验证 `touch marker.txt` 被拒后副本零副作用）。2026-12-23 受控写入（B1~B5）：Pi 以 `--tools read,write,bash` 启动，`write { path, content }` 严格映射为 `fs.write`，符号链接检测基准修正为任务副本 `work_root`；适配器本地拒绝以 `worker.tool_denial` 回报宿主并写入 `tool.requested` / `tool.decided`（adapter deny）与审计，不创建审批；默认 Pi 预设绑定 `fs.read` + `fs.write`、`approval_mode: 'required'`（预设摘要变化发布新目录版本，旧任务快照不变）；`workspaceWriteSupported(runtime, mode)` 仅 `pi + staging` 为真，写入只落在任务副本并经确认后由变更集回写，Codex 与 Git worktree 保持只读，需要写入的任务在 Git 仓库目录上改走 staging 副本；桌面宿主 `embedded.ts` 默认开启 `workspaceWriteEnabled`（`MOFANG_WORKSPACE_WRITE=disabled` 关闭），`compose` / `scheduler` 默认值保持 `false`。新增 `workspace-changes-apply` 集成用例覆盖 `fs.write` 待确认 → 批准 → 执行 → 封存变更集 → 预览 → 回写。人工确认 UI 仍归 T05/T06。**未执行的确认与重启用例**：待确认仅保存在宿主内存与 Worker 内存，无审批表、未实现单次确认 / 过期复核 / 执行前复核（归 T05），也未做界面确认卡片与时间线可视化检查（归 T06）；Worker 断开或宿主重启后待决请求按拒绝处理、不重放工具调用，持久待确认状态由 T05 承接。**Codex 覆盖范围**：仅映射四类审批方法，其他 server request 保持 `-32601` 并失败关闭；`item/*` 无审批请求时只作为引擎内部工具项，不产生平台工具事件。**未运行桌面 e2e / Electron 人工检查**；Node v22.23.4 仅触发 `engines` 警告。 |

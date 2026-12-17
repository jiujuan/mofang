# V22-T04 受控工具执行与双引擎适配

> 计划日期 2026-12-18 · 状态 待实施 · [v0.2.2 实现任务计划](../00-Implementation-Plan.md) · [任务索引](../README.md)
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

- [ ] 内部协议、双引擎适配与工具事件有实现和测试覆盖。
- [ ] 工具调用受策略与目录隔离约束，越界与未绑定调用被拒绝。
- [ ] 时间线能读取工具调用事件且已脱敏。
- [ ] `pnpm check` 通过；真实引擎验证由 T12 记录。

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
| 实施日期、分支和提交 | 待实施。 |
| 实际修改与关键决策 | 待实施。 |
| 数据库与迁移 | 待实施。 |
| 仓储与投影 | 待实施。 |
| 验证命令、结果与证据 | 待实施。 |
| 偏差、未验证项及后续处理 | 待实施。 |

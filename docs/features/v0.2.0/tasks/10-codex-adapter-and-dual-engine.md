# V02-T10 Codex App Server 适配器与双引擎 Worker

> 计划日期 2026-12-15 · 状态 待开始 · [v0.2.0 实现任务计划](../00-Implementation-Plan.md) · [任务索引](../README.md)
>
> 前置任务为 [V02-T03](03-context-assembly-and-snapshot.md)、[V02-T04](04-scheduler-and-concurrency.md)、[V02-T08](08-stop-timeout-and-review.md)。
> 追踪需求 RT-001、RT-002、RT-003、RT-005、RT-006、RT-007、EX-002。对应 MVP-21。

## 1. 任务目标

接入 Codex 第二引擎：经 App Server 完成真实输入、事件、停止与文件交付，与 Pi 共用同一套公共契约；固定版本下验证 Codex 与 Pi 均可接收本轮快照。

## 2. 背景与当前问题

v0.1 只有 Pi RPC Worker。v0.2.0 需要双引擎：Worker 按执行号独立保存进程、超时、中断与待确认证据；Codex 有自身线程 / 会话语义，需要原生会话绑定，同时不能改变平台任务编号。

## 3. 要实现的功能

- **Codex 适配器**：`packages/runtime/src/adapters/codex/`，经 App Server 完成输入、事件、停止与文件交付，遵循统一适配器契约。
- **双引擎 Worker**：按执行号独立保存进程与状态（每轮一个执行，独立超时、中断与待确认证据）；Pi 适配器同步支持本轮上下文（多轮）。
- **能力 / 健康 / 兼容**：标记原生、模拟、降级、不支持或未知；硬性能力未知或未达标禁止开跑（RT-005）；区分可用、降级、断连、不可用（RT-006）；记录并验证引擎、适配器与协议版本，不兼容时拒绝生产执行（RT-007）。
- **原生会话绑定**：持久化 `runtime_session_bindings`，原生标识变化不改变平台任务编号（EX-002）。
- **上下文翻译**：消费 T03 产出的引擎无关上下文视图，Pi 拼 prompt、Codex 走 thread input，适配器只做翻译。

## 4. 不在本任务范围与功能边界约束

不引入审批、MCP、Shell 或工具路径（V1.0 后置）；不做 Pi SDK 同进程接入（RT-004 P2）；不改变公共操作与 HTTP 路由（沿用 ADR-0001）；不在默认启动或测试中发送真实推理请求。

## 5. 实现步骤

主要落点为 `packages/runtime/src/adapters/codex/`、`packages/runtime/src/runner/`、`packages/contracts/src/internal/worker.ts`、`apps/worker/src/`、`apps/platform-host/src/`、`packages/platform-core/src/catalog/`、`packages/storage/src/sqlite/schema/catalog.ts`、`packages/storage/src/sqlite/migrations/`、`tooling/probes/`、`tests/integration/`。

1. 参照 T01 方式完成 Codex App Server 协议探测与兼容矩阵，默认只读、不触发推理。
2. 定义统一适配器接口与事件映射，实现 Codex 最小闭环（输入、事件、停止、交付）。
3. 改造 Worker 按执行号管理进程与状态，兼容双引擎；Pi 适配器接收本轮上下文。
4. 实现能力、健康与兼容检查，并在固定版本校验中使用。
5. 持久化并查询原生会话绑定；补充双引擎与停止隔离测试。

## 6. 测试要求

- Codex 与 Pi 各走通文件与会话入口（MVP-21）。
- 停止只作用于指定执行，不影响另一引擎或另一轮。
- 能力未知禁止开跑；版本不兼容拒绝生产执行。
- 两引擎事件字段同构；原生标识变化不影响任务编号。

## 7. 完成标准(DoD)

- [ ] Codex 适配器完成输入、事件、停止与文件交付最小闭环。
- [ ] Worker 按执行号隔离进程与状态，Pi / Codex 共用契约。
- [ ] 能力、健康、兼容检查与原生会话绑定可用。

## 8. 验收方式

```powershell
pnpm test:contracts
node --test tests/integration/pi-worker.test.mjs
pnpm check
pnpm test:e2e:desktop
```

保留协议探测、双引擎事件同构与停止隔离的测试证据；真实推理验证在 T12 单独执行。

## 9. 实现记录

待实施。完成后按实际结果填写实施日期、分支与提交、实际修改与关键决策、验证命令与结果、偏差与未验证项。

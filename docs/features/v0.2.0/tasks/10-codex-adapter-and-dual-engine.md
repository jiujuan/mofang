# V02-T10 Codex App Server 适配器与双引擎 Worker

> 计划日期 2026-12-15 · 状态 已实现并验证 · [v0.2.0 实现任务计划](../00-Implementation-Plan.md) · [任务索引](../README.md)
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

- [x] Codex 适配器完成输入、事件、停止与文件交付最小闭环。
- [x] Worker 按执行号隔离进程与状态，Pi / Codex 共用契约。
- [x] 能力、健康、兼容检查与原生会话绑定可用。

## 8. 验收方式

```powershell
pnpm test:contracts
node --test tests/integration/pi-worker.test.mjs
pnpm check
pnpm test:e2e:desktop
```

保留协议探测、双引擎事件同构与停止隔离的测试证据；真实推理验证在 T12 单独执行。

## 9. 实现记录

| 记录项 | 实施结果 |
|---|---|
| 实施日期、分支和提交 | 2026-12-15，`main`，基线提交 `853f2b6`（T09 按轮交付清单、重传与来源链）；按约定未自动提交。 |
| 实际修改与关键决策 | 契约（`packages/contracts/src/internal/`）：新增 `runtime.ts`（`runtimeKindSchema = pi\|codex`、`runtimeEngineSchema`、`capabilityStateSchema = native/emulated/degraded/unsupported/unknown`、`healthStateSchema = available/degraded/disconnected/unavailable`、`runtimeCapabilitiesSchema`、五态能力映射与兼容矩阵 `runtimeMatrixByKind`，`requiredRuntimeCapabilities = input/events/interrupt/file_delivery`）；`model-policy.ts` 新增 `codexProfileSchema` 并用 `runtimeProfileSchema` 判别联合（Pi/Codex），`agent-release.ts` 发布校验改用该联合以允许 `runtime: codex`，公共发布契约字段与 HTTP 路由不变；`task-snapshots.ts` 新增引擎无关 `turnContextViewSchema`（v1/v2 上下文快照、消息/输入/产物引用与授权视图）；`worker.ts` 的 `startPlanSchema.runtime` 改用 `runtimeKindSchema` 并新增可选 `context: turnContextViewSchema`，探测响应加入 `engine/engine_version/adapter_version/protocol_version/capabilities/health/compatible` 与双引擎 `engines`，`workerReportSchema` 新增可选 `native_session_id`（仅 trim 后 1..512 字符串）。运行适配器：新增 `adapters/adapter.ts` 统一 `RuntimeAdapter`/`RuntimeExecution`/`ExecutionHooks` 接口与 `adapters/context.ts`（`piPromptForPlan`、`codexInputForPlan` 仅消费上下文视图做引擎翻译：Pi 将历史/当前消息拼为带角色前缀文本，Codex 转为 `thread/start` 后 `turn/start` 的 input items；无 context 时保持旧 Pi prompt 兼容）；新增 `adapters/codex/codex-app-server.mjs`（JSONL JSON-RPC 2.0 编解码、解码限长/UTF-8、`initialize` 握手与协议版本校验、请求关联与错误处理、兼容矩阵、隔离启动：独立 `mkdtemp` cwd、受限环境白名单和私有 `CODEX_HOME`、stderr 仅诊断计数不落正文、`abortable`/关闭退让与退出确认）与 `adapters/codex/codex-execution.ts`（只读握手后 `thread/start`（`cwd`、`model=route`、`approvalPolicy: never`、`sandbox: read-only`）→ `turn/start`，事件映射：`item/agentMessage/delta` 与完成文本→`answer` 进度、reasoning delta→`thinking` 分块限流并经 `workerProgressSchema` 裁剪、`thread/started` 变化经 `onNativeSession` 上报、`turn/completed` 终态判定；工具类 item 或服务端请求（审批/执行等）回复 `-32601` 并记为不支持，最终归为 `settled_with_failure/invalid_answer`；停止发 `turn/interrupt` 并仅在有匹配 interrupt 回执时记 `interrupted/settled_aborted`，未发 `turn/start` 时停止为 `stopped_before_prompt`，超时/断连/协议错为 `unknown`（观测到自有进程退出 `code`/`signal` 时 `failed/owned_process_exited`），未确认退出追加 `cleanup_failed` 诊断）；Pi 适配器 `createPiAdapter` 接入同一接口与上下文翻译，并在 `get_state` 校验通过后读取 Pi 原生 `sessionId`（1.10.0 在 `--no-session` 下仍生成会话级 UUIDv7）经统一 `ExecutionHooks.onNativeSession` 上报，缺失或非法（非 1..512 字符）按 `not_started rpc_setup_failed` 处理，与 Codex 共用同一原生会话绑定路径。双引擎 Worker（`runner/runtime-worker.ts`，由 `pi-worker.ts` 改名并保留 `createPiWorker` 兼容别名；主入口 `createRuntimeWorker`）：按 `execution_id` 维护独立 `runs`（控制句柄、修订、观测进度、停止意图、诊断、终态与绑定），`start` 每执行仅一次，`inspect`/`interrupt` 按执行号与修订隔离，停止只作用于该执行的控制句柄；报告含状态迁移 `preparing/starting/running/finished|unknown`、证据与已观测 `native_session_id`，进度使用 `source_key` 隔离；`close` 并行关闭各执行并在任一未确认退出时失败；`apps/worker/src/start-worker.ts` 传入隔离父目录给 Pi 与 Codex 执行选项。平台能力与绑定：新增 `platform-core/src/catalog/runtime-compatibility.ts`（按引擎从 `engines`/回退 `runtime` 取探测，校验 `status=ready`、健康 `available`、`compatible !== false`、引擎/适配器/协议/引擎版本与固定矩阵一致、`requiredRuntimeCapabilities` 必须全部 `native`，未知/未知能力均拒绝；旧夹具无 `engine/capabilities` 时仅校验版本兼容），`application/pi-catalog.ts` 在路由访问、绑定解析与运行摘要中统一按 profile 运行时校验并在未知/不兼容时以 `MODEL_ACCESS_RESTRICTED` + `runtime_incompatible` 拒绝提交与解析（`environment.runtime` 按该引擎状态映射），`scheduler.ts` 在调度事务内 `loadTurnContextView` 并把上下文视图放入 `start.plan`（能力变化后开跑前复核），`execution-control.ts` 在收到带 `native_session_id` 的 `finished` 上报时同事务调用 `bindExecutionSession` 持久化绑定（绑定失败不阻断证据与状态转换），任务/轮次/执行编号保持不变。协议探测（`tooling/probes/`）：新增 `codex-rpc.mjs` 转发与只读 CLI `codex-app-server.mjs`（默认只读发现/`--matrix` 输出兼容矩阵，仅 `initialize` + `initialized`，无 live 推理模式，拒绝未知参数）；`adapters/pi-rpc/magpie-probe.ts` 的 `probePi`/`probePiCatalog` 输出引擎元数据与 `engines: { pi, codex }`，`apps/platform-host/src/worker-probe.ts` 透传 `engines`。 |
| 数据与仓储 | 原生会话绑定表 `runtime_session_bindings` 已在 T03 迁移 `0004_context_and_runtime_bindings.sql` 创建（STRICT，runtime 枚举含 `pi`/`codex`，含执行/原生标识部分唯一索引 `current_binding(execution_id)`、`native_binding(runtime, native_session_id)` 与 CHECK 约束），本次未新增表或迁移，迁移数仍为 10、业务表仍为 30；Pi 与 Codex 均经同一 `execution-control` 路径在收到报告时复用 `context-repo.ts` 的 `bindExecutionSession` 与 `storage` 的 `bindNativeSession`（同执行同 runtime+native 幂等、旧绑定以 `bound_at` 结束并保留历史、同 runtime/native 被其他执行占用时拒绝、`currentBinding`/`bindings`/`bindingByNative` 可查询），`pnpm db:generate` 输出 “No schema changes, nothing to migrate”。 |
| 验证命令、结果与证据 | `pnpm build` 通过（9/9 包）。`pnpm test:contracts` 37/37 通过（既有 v1 样本与严格正反例保持通过）。`pnpm exec node --test tests/integration/pi-worker.test.mjs` 27/27 通过（更新原“同执行重复 start 拒绝”断言为同执行新命令仍拒绝，新增多轮上下文视图翻译为带角色历史 + 当前消息 prompt 的用例；断言 Pi 报告中 `preparing` 之后均携带 `native_session_id`，且与观测到的隔离进程 PID 一一对应、并发执行互不相同）；`pnpm exec node --test tests/integration/execution-recovery.test.mjs` 20/20 通过（新增 Pi 运行时报告持久化原生会话绑定用例：`runtime='pi'`、按原生标识可查询、重复报告不新增绑定、任务/会话/执行/轮次编号不变）。新增 `tests/integration/codex-worker.test.mjs` 15/15：正常闭环（隔离目录/受限环境、只发 `initialize/thread/start/turn/start` 与 `initialized`、`thread/start` 参数、输入 items、`native_session_id` 上报、进度与报告不含正文/私有 stderr、诊断 `stderr_truncated`、报告经 `parseWorkerReport` 校验、清理隔离目录）、流式 `thinking/answer` 进度（`workerProgressSchema` 校验）、线程切换产生两段绑定标识、失败分类（工具 item 与审批请求回复 `-32601` → `invalid_answer`、`failed` → `request_failed`、进程退出 → `owned_process_exited`、坏协议/空线程 → `not_started rpc_setup_failed`、版本不符 → `not_started runtime_unavailable` 且零启动）、启动前停止 `stopped_before_prompt`、同 Worker 并发两 Pi 一 Codex 的停止隔离（仅目标执行得到匹配 `interrupt_command_id` 的 `settled_aborted`，其他执行保持 running 且无中断/终态报告）。新增 `tests/integration/codex-probe.test.mjs` 5/5：CLI 默认只读/`--matrix`/拒绝未知参数与拒绝 live 模式、兼容矩阵字段、JSONL 记录解析正反例、假 App Server 进程桩（`tests/fixtures/runtime/codex/app-server-peer.mjs`）的只读握手与字段/路径/隔离泄露检查、缺失/版本不兼容/坏协议分支。新增 `tests/integration/codex-platform.test.mjs` 17/17：Codex Profile 发布与 `agent_binding` 解析、环境摘要、13 种能力/健康/兼容/版本/协议失配均以 `runtime_incompatible` 拒绝并在未知硬能力时提交零写入、排队后能力变 unknown 在 `tick` 时失败且零新启动命令；端到端执行（队列→worker→host→控制）持久化 `thread-fixture-1`→`thread-fixture-2` 两段绑定（历史已结束、当前唯一、按原生标识查询、任务/会话/执行编号不变）、按轮交付 `result.md`、会话消息与上下文输入一致。`pnpm check` 全绿（lint、依赖边界、类型检查、构建、单测 36、契约 37、集成 167）。`pnpm db:generate` 无变更。`pnpm test:e2e:desktop` 在当前环境未通过：Electron 启动阶段报 `Cannot read properties of undefined (reading 'isPackaged')`（桌面主进程未在 Electron 运行时中加载），与本次改动无关，记为未验证项。 |
| 偏差、未验证项及后续处理 | `runtime_session_bindings` 沿用 T03 已建表与索引，未按任务文字重复新建迁移（最终表结构与约束已满足持久化/查询/不变任务编号要求）。Pi 适配器的原生会话标识来自 Pi RPC `get_state.sessionId`，因启动参数保持 `--no-session`，该会话为进程内内存会话（不落 Pi session 文件、执行结束随隔离目录清理），仅用于统一记录与查询原生绑定、追踪执行来源，不提供跨进程恢复或续聊恢复；Pi 的跨轮上下文仍由平台快照装配。兼容判定对没有引擎元数据的旧探测夹具仅保留版本与状态校验以兼容既有测试；新探测一律要求完整能力矩阵且硬性能力仅接受 `native`（`emulated/degraded/unknown` 均拒绝，未启用模拟回退白名单）。Codex 协议仅做只读探测与假进程桩验证，未运行真实 Codex 二进制或真实推理（按计划留待 T12）；桌面端到端测试因环境无法启动 Electron 未验证，未新增界面。审批、MCP、Shell 与工具路径未引入：服务端请求一律 `-32601` 且工具 item 归为失败，未做 Pi SDK 同进程接入。 |

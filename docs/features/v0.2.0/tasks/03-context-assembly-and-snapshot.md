# V02-T03 上下文装配与快照模块（context）

> 计划日期 2026-12-15 · 状态 已实现并验证 · [v0.2.0 实现任务计划](../00-Implementation-Plan.md) · [任务索引](../README.md)
>
> 前置任务为 [V02-T01](01-contracts-and-data-model.md)、[V02-T02](02-task-domain-and-continue.md)。
> 追踪需求 CT-001、CT-004、EX-001、EX-004、IN-001。对应 MVP-22、C11。

## 1. 任务目标

新增引擎无关的上下文装配与快照模块，统一本轮实际发送给引擎的上下文，并记录历史消息、附件引用、历史产物版本 / 摘要与授权依据。

## 2. 背景与当前问题

现状 `taskContextSpecSchema` 只是身份与权限引用且 `input_refs` 为空，context 逻辑散落在 `submit-task.ts`、`task-queue.ts` 与契约中。多轮、附件与双引擎要求平台规范化上下文，适配器只做翻译（路线图 §5.1）。

## 3. 要实现的功能

- **context 模块**：新增 `packages/platform-core/src/context/`，包含 `context-snapshot.ts`（v2 schema、版本化、摘要）、`context-builder.ts`（按会话顺序装配历史消息 + 本轮消息 + `input_refs` + 历史产物引用 + 授权依据）、`context-repo.ts`。
- **引擎无关输出**：产出只读、不可变的规范上下文视图，供 Pi / Codex 适配器翻译（T10）。
- **原生会话绑定**：记录 `runtime_session_bindings`，原生会话标识变化不改变平台任务编号（EX-002）。
- **统一授权校验**：替换 `task-queue.ts` 中反序列化 `contextJson` 做授权校验的散落逻辑，由 context 模块与授权策略统一提供。
- **边界处理**：上下文超限返回明确错误并拒绝提交（不静默裁剪）；敏感信息过滤与 T06 协作（CT-004）。

## 4. 不在本任务范围与功能边界约束

不做附件上传与存储（T06）、不做引擎协议翻译（T10）、不做长期记忆 / 向量检索 / 上下文压缩（后置或 CT-003 P1）。不把凭证、宿主路径或用户正文写入快照或日志。

## 5. 实现步骤

主要落点为 `packages/platform-core/src/context/`、`packages/contracts/src/internal/task-snapshots.ts`、`packages/platform-core/src/application/{submit-task,continue-task}.ts`、`packages/storage/src/sqlite/schema/execution.ts`、`packages/storage/src/sqlite/tasks-repo.ts`、`tests/unit/context*.test.mjs`、`tests/integration/`。

1. 定义规范上下文结构与版本；纯函数 builder 接受历史消息、当前消息、输入引用、产物引用与授权依据，输出可摘要快照。
2. 快照落库复用 `snapshots(kind='context')`，按执行唯一，重启与回放可读。
3. 定义适配器所需的只读上下文视图，交由 T10 消费。
4. 装配时复核附件与产物引用的有效期、权限与摘要；撤权资料不进入模型。
5. 增加超限检测与明确错误码，补充单元与集成测试。

## 6. 测试要求

- 同一会话不同轮的快照互不覆盖，历史消息顺序稳定。
- 附件与产物引用的版本、摘要一致；撤权或过期引用被拒绝且不进入上下文。
- 超限返回明确错误；快照重启后可读回。
- 快照内容不含凭证、宿主路径与受限原文。

## 7. 完成标准(DoD)

- [x] `platform-core/src/context/` 成为上下文装配与快照的单一 owner。
- [x] 每轮快照可追溯历史消息、输入与产物版本及授权依据。
- [x] 授权、超限与敏感过滤有自动化测试覆盖。

## 8. 验收方式

```powershell
node --test tests/unit/context*.test.mjs
pnpm test:contracts
pnpm check
```

保留快照内容、授权拒绝与超限错误的测试证据。

## 9. 实现记录

| 记录项 | 实施结果 |
|---|---|
| 实施日期、分支和提交 | 2026-12-15，`main`，基线 `c5e9d19`；按约定未自动提交。 |
| 实际修改与关键决策 | 新增 `packages/platform-core/src/context/`：`context-snapshot.ts` 负责 v2 版本常量、数量/字节上限、规范序列化与摘要、v1/v2 快照校验解析；`context-builder.ts` 为纯函数装配器，按 `sequence` 稳定排序历史消息，合并本轮消息、输入引用、历史产物引用与授权依据，输出可摘要 v2 快照及引擎无关只读视图 `TurnContextView`（深冻结）；`context-repo.ts` 定义 `ContextRepo`，提供 `assembleTurnContext`、`loadTurnContextView`、`bindExecutionSession`；`context-authorization.ts` 构造/校验授权依据并提供调度统一校验 `authorizeTaskContext`；`sensitive-filter.ts` 按合成凭证模式与 Unix/Windows/UNC 宿主路径做保守脱敏。`packages/contracts/src/internal/task-snapshots.ts` 导出 `TASK_CONTEXT_SCHEMA_VERSION=2`、`taskContextLimits`（历史消息 256 / 输入 32 / 产物 64）及子引用类型；`public/errors.ts` 新增 `CONTEXT_LIMIT_EXCEEDED`、`INPUT_REF_UNAVAILABLE`（产物拒绝复用 `ARTIFACT_UNAVAILABLE`）。快照只保存引用与元数据，不写入消息正文、凭证、宿主路径或 `credentialRef`；`history_messages` 记录本轮之前的历史消息引用，本轮消息通过执行→轮次→消息唯一关联并进入只读视图。输入引用装配时复核主体/空间、清理状态、有效期、版本、摘要与名称安全；产物引用须属于同一任务的历史轮次且 `available`、未过期、未清理、摘要匹配，撤权/过期引用在事务内抛出明确错误且不写入任何快照。超限（数量、消息总字节 256 KiB、快照字节 64 KiB）显式返回 `CONTEXT_LIMIT_EXCEEDED`，不静默裁剪。`task-queue.ts` 删除本地反序列化 `contextJson` 的授权逻辑，改由 `authorizeTaskContext` 统一校验 v1/v2 身份、版本、空间归属与授权依据（`grant` 依据在授权策略落地前 fail closed）。`task-acceptance.ts` 默认装配改为 `assembleTurnContext`，context 快照经 `createContextSnapshot` 固定版本与摘要；`TaskContextInput` 增加 `sessionId`、`inputRefs`、`artifactRefs`，`submit-task.ts` 与 `continue-task.ts` 传入。 |
| 数据与仓储 | 新增迁移 `0004_context_and_runtime_bindings.sql` 与 Drizzle 快照：`input_refs`（主体/空间外键、版本、名称、对象引用唯一、媒体类型、大小、摘要、有效期与清理时间约束，供上下文装配复核及 T06 扩展）与 `runtime_session_bindings`（`execution_id` 外键、`runtime` 枚举 `pi`/`codex`、`native_session_id`、`bound_at`/`ended_at`；部分唯一索引 `current_binding(execution_id) where ended_at is null` 与 `native_binding(runtime,native_session_id) where ended_at is null`）。生成的 SQL 缺少 `STRICT`，已手工补齐并由存储测试验证 27 张业务表全部为 `STRICT`。`storage/sqlite/tasks-repo.ts` 实现 `createContextRepo`（快照/执行/消息/输入引用/产物查询与原生会话绑定、重绑、当前绑定与历史查询），`storage/sqlite/index.ts` 注入事务上下文。 |
| 验证命令、结果与证据 | `node --test tests/unit/context*.test.mjs` 8 项通过：历史顺序与只读视图/摘要、敏感脱敏、超限拒绝与边界保留、输入引用版本/摘要/有效期/越权拒绝、历史产物引用拒绝路径、快照版本/摘要校验与 v1 兼容、授权依据与统一校验（含篡改、过期会话、畸形 JSON）。`node --test tests/integration/context.test.mjs` 5 项通过：同会话三轮快照互不覆盖且历史顺序稳定、重启后 `loadTurnContextView` 可读且敏感内容已脱敏、摘要篡改被拒绝、超限续聊返回 `CONTEXT_LIMIT_EXCEEDED` 且无写入、过期/清理/跨主体输入引用与隔离/过期产物引用被拒绝且不进入上下文、原生会话重绑不改变任务/会话标识并强制单活绑定、篡改上下文授权后调度以 `ACCESS_DENIED` 失败且不发送启动命令。`pnpm test:contracts` 32 项通过；`pnpm check` 通过（lint、边界、typecheck、构建、单测 32、契约 32、集成 105）。`pnpm db:generate` 输出无待生成变更。 |
| 偏差、未验证项及后续处理 | `input_refs` 表在 T03 先行建立以支撑引用复核（数据设计未含 `version` 列，为满足 context v2 引用版本补充该列）；T06 在其上实现上传、清理、接口与 `turn_inputs` 外键收紧。`runtime_session_bindings` 暂以 `runtime` 列替代数据设计的 `instance_id` 外键（`instances` 表由 T04/T10 引入，届时收紧），原生绑定只记录标识、不改写任务编号。快照 `history_messages` 仅含本轮之前的历史消息，本轮消息未重复写入快照（v2 schema 无 `current_message` 字段），通过执行→轮次→消息关联并在只读视图提供。调度启动计划仍使用任务首轮 `goal`/`instructions`，多轮上下文向引擎的翻译与 Pi/Codex 适配器消费 `loadTurnContextView` 留给 T10；未运行桌面端到端冒烟与真实推理。敏感过滤为基于模式的基线脱敏，附件内容级过滤与隔离由 T06/T13 继续覆盖。 |

# V02-T03 上下文装配与快照模块（context）

> 计划日期 2026-12-15 · 状态 待开始 · [v0.2.0 实现任务计划](../00-Implementation-Plan.md) · [任务索引](../README.md)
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

- [ ] `platform-core/src/context/` 成为上下文装配与快照的单一 owner。
- [ ] 每轮快照可追溯历史消息、输入与产物版本及授权依据。
- [ ] 授权、超限与敏感过滤有自动化测试覆盖。

## 8. 验收方式

```powershell
node --test tests/unit/context*.test.mjs
pnpm test:contracts
pnpm check
```

保留快照内容、授权拒绝与超限错误的测试证据。

## 9. 实现记录

待实施。完成后按实际结果填写实施日期、分支与提交、实际修改与关键决策、验证命令与结果、偏差与未验证项。

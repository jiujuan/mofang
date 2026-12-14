# V01-T02 扩展公共操作、事件与 Worker 契约

> 计划日期 2026-12-14 · 状态 契约已完成 · [MVP v0.1 实现方案](../00-Implementation-Plan.md) · [任务索引](../README.md)
>
> 本任务可独立开始，无前置任务。
> 追踪需求 AG-004～005、EX-003～006、EV-009、AR-004。对应 A03、A04、A07。

## 1. 任务目标

把工作空间、模型选择、任务操作、会话事件和成果访问定义为共享的 Zod 契约。桌面适配器、Core 和测试使用同一套输入输出定义。

## 2. 背景与当前问题

现有 `submitTaskOperation` 支持任务基本字段，严格输入会拒绝新模型字段。公共事件只认识 `runtime.finished`。内部协议只完成握手，直接在各种 IPC handler 中增加对象会产生不一致的校验与错误语义。

## 3. 要实现的功能

- 定义方案 §6 的公共命令和查询，增加能力查询 `getCapabilities()`，保留 `getStatus()` 的现有严格返回值。
- 给 `tasks.submit` 增加可选 `model_binding_id`，给运行摘要增加候选列表、限制和访问状态，给详情增加可选的已选路由与交付摘要。
- 定义订阅、取消订阅、回放和错误契约，以及内部 `probe/start/interrupt/inspect/close` 命令、回执和执行报告。

本任务只修改契约、客户端类型与测试样本，不写数据库。

## 4. 不在本任务范围与功能边界约束

遵循 [ADR-0001](../../../ADR/ADR-0001-Public-API-Contracts-and-Multi-Transport.md)。不新增通用远程调用入口，不让 Renderer 访问内部协议、下载票据、路径或环境变量。已有 v1 合法样本需继续解析。发布版是否允许省略选择由 Host 业务规则判断。

## 5. 实现步骤

主要落点为 `packages/contracts/src/public/`、`packages/contracts/src/internal/`、`packages/client/src/index.ts`、`apps/desktop/src/bridge/public-api.ts`、`tests/fixtures/contracts/v1.json` 和 `tests/contracts/`。

1. 复用 `Operation` 定义普通查询、命令的输入、成功结果和 `ApiError`。明确 `workspaces.create/rename`、`tasks.submit/cancel` 的幂等元数据，给改名加预期修订号。`requests.lookup` 限定允许核对的操作。`tasks.inspect` 只能核查有权查看的执行，不允许传入命令或目标进程。
2. 用 `agents.runSummary` 返回 `agent_version_id`、受控 `model_binding_id`、Provider、Model、可用性、原因、冷却时间和能力摘要。保留历史任务稳定的显示标签，区分请求路由和可空的实际路由。
3. 保持 v1 严格输入，拒绝未知键。旧请求、省略绑定、多候选未选、旧 Host 缺少能力分开测试。兼容性只涉及可选字段，不能拓宽任意模型参数。
4. 在现有事件帧中增加受理、状态变化、运行异常和交付结果等已知事件，统一 `event_id`、会话、执行、来源、序号、版本和时间。未知版本走诊断分支并重新查快照。
5. 定义内部命令和回执的 `generation`、`command_id`、`execution_id`、修订号、去重来源键和结束证据。原始 Pi JSONL 不作为公共事件。内部协议独立导出。
6. 从操作推导客户端类型。迁移期间让现有启动页继续只依赖 `getStatus` 子集，各业务接线任务按能力逐步注入，禁止通过类型断言假装方法已实现。

## 6. 测试要求

- 旧样本、新绑定、同一输入的 IPC 与已存在 HTTP 测试适配器正例均通过。检查缺幂等键、伪造 URL、凭证、路径或 Agent 覆盖字段的反例。
- 覆盖缺口区间、事件版本、未知错误码、内部消息错代际、响应关联不匹配及缺失 `execution_id`。业务级校验在后续任务补足。
- 检查页面包和客户端无法导入内部协议。本任务不扩大 Fastify 已注册路由集合。

## 7. 完成标准(DoD)

- [x] 公共和内部 Zod 入口分别导出，客户端从操作推导签名。旧 v1 样本与 Electron 启动冒烟通过。
- [x] 受限路由、多 Provider、历史选模、停止进度和成果引用均有契约测试。
- [x] 命令要求尝试 ID 与幂等键，订阅有独立取消句柄，文件能力只接受成果 ID。DesktopBridge 从客户端选择已接通的方法。

## 8. 验收方式

```powershell
pnpm build
pnpm test:contracts
pnpm test:integration
pnpm check:boundaries
pnpm api:export
```

检查新增正反例、导出的 OpenAPI 和现有响应样本。记录新旧客户端兼容矩阵以及尚未接入的操作。

## 9. 实现记录

| 记录项 | 实际结果 |
|---|---|
| 实施日期、分支和提交 | 2026-12-14，`main`，基线 `4907238`。工作区交付。 |
| 实际修改与关键决策 | `packages/contracts/src/public/` 定义平台能力、空间、Agent 选模、任务、意图核对、回放和成果访问。`internal/` 增加版本化选模策略、Worker 协议及可信票据。`packages/client` 推导操作签名并独立定义 `HostFiles`。`tests/fixtures/contracts/mvp-v0.1.json` 增加独立样本，保留已有 `v1.json`。 |
| 验证命令、结果与证据 | `pnpm check` 通过，包含构建 9 个包、单元 3 项、契约 19 项、集成 19 项、Lint、类型和依赖边界。`pnpm api:export` 通过，默认 OpenAPI 3.1.0 只有 `GET /health`。`pnpm test:e2e:desktop` 通过，Electron 报告 `Mofang desktop ready`。 |
| 偏差、未验证项及后续处理 | 保留可解析附件引用的 v1 提交 Schema，另提供 Desktop MVP 空附件约束。`DesktopBridge` 和启动 UI 只消费 `getStatus`。新增普通操作、订阅与文件类型由对应任务接线，真实业务权限、持久化去重和 Worker 端口仍由后续任务验证。 |

### 兼容与接线

| 调用端和 Host | 行为 |
| --- | --- |
| 旧调用端 → 新契约 | 原 v1 请求和响应可解析。省略 `model_binding_id` 的受理条件由 Host 检查发布版唯一默认候选。 |
| 新调用端 → 旧 Host | 缺失能力响应时 `supportsModelBinding` 返回 false。等待用户获得支持该选择的 Host。 |
| 新调用端 → 新 Host | 能力与候选有效时发送稳定绑定 ID。Host 校验发布版、成员授权和候选可用性。旧字段及成功回执语义保持兼容。 |
| 时间线接收端 → 未知事件 | 保留已确认游标，记录诊断并重新读取任务快照。撤权时结束流。 |

T03 可用版本化策略和任务引用设计存储。T04 从空间 Operation 接入真实鉴权与 IPC。T05 映射目录可见、认证失败和冷却。T07 使用 `parseWorkerCommand`、`parseWorkerResponse`、`parseWorkerReport` 校验代际及关联，Host 按 `(generation, execution_id, source_key)` 去重。Worker 报告修订号回显关联命令修订。独立的停止证据可先于命令回执到达。自然结束需有效最终回答和可确认的 settle，异常退出须验证受控进程身份。文件层在 T09 校验 UTF-8 字节上限与完整性。

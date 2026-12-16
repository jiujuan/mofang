# V21-T03 上下文来源浏览

> 计划日期 2026-12-16 · 状态 待开始 · [v0.2.1 实现任务计划](../00-Implementation-Plan.md) · [任务索引](../README.md)
>
> 无前置任务；基线为已验收的 v0.2.0（V02-T12）。追踪需求 CT-002。消费 v0.2.0 T03 已落库的 context v2 快照。

## 1. 任务目标

让成员按轮查看执行时实际参考的上下文来源：快照版本与摘要、历史消息 / 附件 / 产物引用、授权依据与原生会话绑定，全部只读且受资源授权约束。

## 2. 背景与当前问题

v0.2.0 的 T03 已装配并固定引擎无关的上下文，写入 `snapshots(kind='context', schema_version)`，并记录了 Pi / Codex 的原生会话绑定；T09 记录了交付来源。但这些数据目前只有后端与测试消费，页面没有入口，用户无法核对「这一轮到底参考了什么」。

## 3. 要实现的功能

- **只读查询**：新增 `tasks.context`（输入 task_id、turn_id / execution_id，输出按轮来源投影），复核任务所有权与工作空间归属；不是任务所有者或不在授权空间内一律拒绝。
- **投影内容**：schema_version、snapshot_digest、captured_at、历史消息引用（message_id / turn_id / role / sequence）、附件引用（id / 摘要 / 有效期 / 授权结论）、产物引用（artifact_id / 执行号 / 版本 / 摘要）、授权依据（basis / auth_version / security_epoch）与原生会话绑定摘要（runtime / bound_at / ended_at）。
- **隐私边界**：不返回消息正文、附件正文、宿主路径、凭证或完整快照 JSON；必要的文本只显示摘要或脱敏结果。
- **界面**：在任务详情按轮展示可折叠的来源卡片，显示快照版本与摘要、各类引用数量与授权依据；点击可查看允许展示的引用明细；读取失败提供重试入口。
- **兼容**：v1 快照也给出可展示的最小投影（schema_version=1、引用为空、authorization 为空），不伪造来源。

## 4. 不在本任务范围与功能边界约束

不做上下文预算与裁剪（CT-003）、不做来源图谱或跨任务检索；不修改已固定快照；不返回用户正文；不绕过一次性票据与交付授权；不改变 ADR-0003 的助手对话协议。

## 5. 实现步骤

主要落点为 `packages/platform-core/src/context/context-repo.ts`、`packages/platform-core/src/application/`、`packages/contracts/src/public/`、`packages/client/src/`、`packages/react-app/src/features/task-detail/`、`tests/`。

1. 定义只读查询契约、错误码与 v1 样本，明确允许返回的字段白名单。
2. 复用 `loadTurnContextView` 与 `sensitive-filter` 投影来源，逐字段过滤，不直接序列化快照。
3. 在 client、Preload、桌面分发中注册查询，并补 HTTP 路由导出。
4. 在工作台按轮渲染来源卡片，处理加载中、空数据、失败与撤权状态。
5. 补跨空间越权、v1 兼容、字段白名单与界面渲染测试。

## 6. 测试要求

- 授权成员能看到与落库 digest 一致的快照版本与来源投影。
- 非所有者 / 其他空间访问被拒绝；跨轮、跨任务引用被拒绝。
- 投影中不含用户正文、附件正文、宿主路径或凭证。
- v1 快照返回最小投影且不伪造附件 / 产物来源。
- 桌面白名单与 HTTP 路由只暴露已注册查询。

## 7. 完成标准(DoD)

- [ ] `tasks.context` 契约、样本、正反例与路由导出齐备。
- [ ] 按轮来源可在页面查看，字段白名单与隐私边界有测试证据。
- [ ] `pnpm check` 与桌面冒烟通过。

## 8. 验收方式

```bash
node --test tests/integration/context.test.mjs
node --test tests/integration/contracts.test.mjs
node --test tests/contracts/*.test.mjs
pnpm api:export
pnpm check
pnpm test:e2e:desktop
```

## 9. 实现记录

待实施。完成后填写实施日期、分支与提交、实际修改与关键决策、验证命令与结果、偏差与未验证项。

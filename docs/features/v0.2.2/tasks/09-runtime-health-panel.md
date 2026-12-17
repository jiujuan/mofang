# V22-T09 能力与运行环境面板

> 计划日期 2026-12-18 · 状态 待实施 · [v0.2.2 实现任务计划](../00-Implementation-Plan.md) · [任务索引](../README.md)
>
> 前置 V22-T02；基线为 v0.2.1。追踪需求 RT-001、RT-006、RT-007 的可见面。界面细节见 [UI 设计 §4.2](../ui-design.md#42-能力与运行环境v22-t09)。

## 1. 任务目标

在管理区提供「能力与运行环境」页面：展示 Pi / Codex / Magpie 网关与模型引用的可用状态、版本、最近探测与影响范围，支持只读重新探测与启停，并提供脱敏诊断入口。

## 2. 背景与当前问题

引擎与模型探测结果只在提交前运行摘要和诊断摘要中零散可见；运行配置硬编码为代码单一源，管理员没有集中查看与重新探测的入口；真实推理受限、网关冷却与版本不兼容时缺少集中排障页面。

## 3. 要实现的功能

- **只读查询**：新增 `runtime.overview`（Admin 角色），汇总引擎（Pi / Codex / Magpie）状态（ready / degraded / unavailable / incompatible）、版本、最近探测时间、影响范围说明、模型引用列表（可用 / 仅目录 / 推理已验证 / 冷却中 / 受限及原因与冷却截止）、最近诊断编号；不返回原始日志、凭证、宿主路径或用户正文。
- **重新探测**：新增 `runtime.reprobe`（Admin 角色，命令、幂等键），触发既有只读探测路径（不发送推理请求），返回更新后的状态或失败原因；探测失败保留原状态并提示。
- **启停**：按现有配置能力提供引擎配置启停（若某引擎不支持运行时启停则只读展示并说明）；启停需确认并记录审计。
- **页面**：引擎状态卡片、模型引用列表、顶部降级说明条、重新探测按钮；行点击打开右侧脱敏诊断抽屉（复用 `runtime.diagnostics` 与 `DiagnosticSummary`）。
- **权限**：仅 Admin 可访问与操作；其他角色菜单不可见，直接调用被拒绝且零写入。

## 4. 不在本任务范围与功能边界约束

不新增原始日志存储或展示；不发送推理请求；不实现模型凭证配置编辑（凭证仍以安全引用配置）；不改变引擎发现与兼容判定逻辑（契约制推广归 T12）；不暴露宿主路径、凭证或用户正文。

## 5. 实现步骤

主要落点为 `packages/contracts/src/public/runtime-diagnostics.ts` 或新增 `runtime-overview.ts`、`packages/platform-core/src/application/`、`packages/platform-core/src/catalog/`、`apps/platform-host/src/desktop-dispatch.ts`、`packages/client/src/`、`packages/react-app/src/features/admin/runtime/`（新增）、`tests/`。

1. 定义 `runtime.overview` / `runtime.reprobe` 契约、错误码与 v1 样本。
2. 在 application 层聚合现有探测与模型访问状态，投影白名单字段。
3. 注册 client / Preload / 桌面分发 / HTTP 路由，接入审计。
4. 实现管理区页面：状态卡片、模型列表、降级说明条、重新探测与诊断抽屉。
5. 补越权、探测失败、冷却 / 不兼容状态与零推理请求测试。

## 6. 测试要求

- `runtime.overview` 返回状态、版本、最近探测、影响范围与模型状态，字段白名单不含原始日志、凭证、宿主路径或正文。
- 非 Admin 调用被拒绝且零写入；重新探测不发送推理请求，失败时保留原状态。
- 页面覆盖加载、空态、降级、失败与无权限状态。

## 7. 完成标准(DoD)

- [ ] `runtime.overview` / `runtime.reprobe` 契约、服务与路由齐备。
- [ ] 管理区运行环境页面可用，覆盖降级与失败状态。
- [ ] 权限与脱敏边界有测试覆盖。
- [ ] `pnpm check` 通过；桌面冒烟在 T12 统一验证。

## 8. 验收方式

```bash
node --test tests/integration/runtime-diagnostics.test.mjs
node --test tests/integration/pi-probe.test.mjs
node --test tests/integration/codex-probe.test.mjs
node --test tests/contracts/*.test.mjs
pnpm api:export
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

# V22-T11 受限预览增强与空间归档

> 计划日期 2026-12-18 · 状态 待实施 · [v0.2.2 实现任务计划](../00-Implementation-Plan.md) · [任务索引](../README.md)
>
> 无前置任务；基线为 v0.2.1。追踪需求 AR-008、WS-009。收尾 V21-T07（受限在线预览）并落地空间归档。

## 1. 任务目标

让成员只读预览安全类型的交付产物（文本 / JSON / CSV），并让空间所有者归档不再使用的空间：归档后禁止新建、历史可查，运行中任务继续完成，排队中任务取消。

## 2. 背景与当前问题

`document-viewer.tsx` 只渲染 Markdown，文本 / JSON / CSV 等产物没有预览入口（V21-T07 未实施）；空间只有创建与改名，没有归档或删除入口，旧空间长期堆积在侧栏。

## 3. 要实现的功能

- **受限预览**：扩展现有交付查看器，支持安全文本（`.txt` / `.log` 等纯文本）、JSON、CSV / TSV 的只读预览；JSON 可读格式化但保留值语义；限制预览大小，超限时截断并明确提示；头部显示文件名、类型、大小、校验状态。
- **安全边界**：不执行脚本 / HTML / Markdown 内嵌 HTML，不加载外部资源；预览沿用一次性票据与独立下载授权，不能绕过鉴权；读取失败可重试；撤权后停止展示并清空受限缓存。
- **空间归档契约**：新增 `workspaces.archive` / `workspaces.restore`（幂等键、修订号校验，仅空间所有者）；归档时标记 `archived_at`，取消该空间排队中的任务，运行中任务允许完成；归档后禁止新建任务与续聊提交新轮（历史只读），历史事件、交付与有效期内文件仍可查；恢复后重新允许新建。
- **列表与投影**：`workspaces.list` 返回归档状态与时间；`tasks.list` / 任务详情按授权展示归档空间历史；归档空间的新建入口禁用并说明原因。
- **界面**：侧栏空间 `⋮` 菜单增加归档 / 恢复与确认说明；归档空间进入「已归档」分组（默认折叠）；交付查看器扩展安全类型预览与截断提示。

## 4. 不在本任务范围与功能边界约束

不执行不可信内容（脚本 / HTML）；不做逻辑产物版本链（AR-005）；不做空间删除与物理清理；不做保留期策略变更（DATA-001 沿用现有）；归档不删除历史事件、产物或审计；不绕过一次性票据与独立下载授权。

## 5. 实现步骤

主要落点为 `packages/react-app/src/features/deliveries/`、`packages/react-app/src/features/workspaces/`、`packages/contracts/src/public/workspaces.ts`、`packages/platform-core/src/workspaces/`、`packages/platform-core/src/application/`、`packages/storage/src/sqlite/` 与迁移、`apps/platform-host/src/desktop-dispatch.ts`、`packages/client/src/`、`tests/`。

1. 定义归档 / 恢复契约、错误码与 v1 样本正反例。
2. 迁移为空间增加归档字段与约束；实现归档事务（取消排队任务、保留运行中任务）与恢复。
3. 在提交 / 续聊受理处复核空间归档状态，归档空间拒绝新轮且零写入。
4. 扩展交付查看器支持文本 / JSON / CSV 预览、大小限制、截断提示与撤权清理。
5. 实现侧栏归档分组、菜单与确认；补预览安全、归档与越权测试。

## 6. 测试要求

- 文本 / JSON / CSV 产物只读预览正确，超限截断有提示；脚本 / HTML 不执行；未授权或过期票据不能预览或下载。
- 归档取消排队任务、运行中任务完成；归档后新建与续聊被拒绝，历史事件与文件仍可查；恢复后可新建。
- 非所有者归档被拒绝且零写入；并发归档 / 恢复由修订号 CAS 拒绝冲突；重复请求幂等。
- 归档空间不出现在可选新建任务的空间列表，或入口禁用并说明原因。

## 7. 完成标准(DoD)

- [ ] 受限预览与空间归档契约、迁移、服务与界面齐备。
- [ ] 预览安全边界与归档生命周期有测试覆盖。
- [ ] 公共契约、v1 样本、HTTP 导出与桌面分发同步。
- [ ] `pnpm check` 通过；桌面冒烟在 T12 统一验证。

## 8. 验收方式

```bash
node --test tests/unit/artifact-preview.test.mjs
node --test tests/integration/workspaces.test.mjs
node --test tests/integration/result-delivery.test.mjs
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

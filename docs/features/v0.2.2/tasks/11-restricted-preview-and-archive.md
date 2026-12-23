# V22-T11 受限预览增强与空间归档

> 计划日期 2026-12-18 · 状态 已完成 · [v0.2.2 实现任务计划](../00-Implementation-Plan.md) · [任务索引](../README.md)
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

- [x] 受限预览与空间归档契约、迁移、服务与界面齐备。
- [x] 预览安全边界与归档生命周期有测试覆盖。
- [x] 公共契约、v1 样本、HTTP 导出与桌面分发同步。
- [x] `pnpm check` 通过；桌面冒烟在 T12 统一验证。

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
| 实施日期、分支和提交 | 2026-12-24；分支 `main`；按契约、平台与分发、界面、测试、文档拆分为 5 个提交。 |
| 实际修改与关键决策 | 1. 契约：`workspaceSchema` 增量增加 `archived_at`（可空、可选，兼容旧响应）；新增 `workspaces.archive` / `workspaces.restore`（strict input、幂等键必填、修订号校验）与 HTTP 映射 `POST /api/v1/workspaces/:workspace_id/archive|restore`；新增 409 错误码 `WORKSPACE_ARCHIVED`、`WORKSPACE_STATE_CONFLICT`；`lookupRequest` 资源白名单与请求投影同步；预览契约增加 `truncated` 标记，安全类型增加 `.log` / `.text`。<br>2. 迁移与仓储：`workspaces` 增加可空 `archived_at` 与 `workspace_archive_time` CHECK；迁移 `0020_workspaces_archive.sql` 重建表（补齐 `STRICT`，旧行 `archived_at` 为 NULL）。`WorkspacesRepo.archive/restore` 以 owner + id + revision + 状态（`is null`/`is not null`）做 CAS 并递增修订号；`TasksRepo.listQueuedOwned` 只取当前轮处于 `Queued` 的执行，按创建时间与 ID 排序。<br>3. 应用层：`member-access.writableWorkspace` 只在归档时抛 `WORKSPACE_ARCHIVED`，读操作仍走 `ownedWorkspace`；归档/恢复复用 `acceptCommand`（幂等键 + 请求哈希）；CAS 失败时若仍处于源状态返回 `REVISION_CONFLICT`，否则返回 `WORKSPACE_STATE_CONFLICT`。归档事务内对 `cancelDecision === 'cancel_before_send'` 的排队执行调用 `transitionExecution(..., 'Cancelled')`，运行中执行不触碰；恢复只清空归档标记。`tasks.submit` / `tasks.continue` / `tasks.retry` 只在目标校验与提交处检查归档状态，回执重放优先命中，因此已受理请求仍可幂等核对；被拒请求零写入。<br>4. 前端：侧栏拆分活动与「已归档」分组（默认折叠、显示数量、搜索时临时展开）；空间 `⋮` 菜单按状态显示「归档」/「恢复」；确认弹窗复用命令流并支持修订号冲突刷新与「核对并重试原请求」；归档空间隐藏 `+` 新建入口，`TaskComposer` / `TaskContinueComposer` 禁用提交与工具并显示原因，`TaskCanvas` 显示归档说明；`useWorkspaces` 默认回退优先活动空间，归档空间仍可选中查看历史。<br>5. 受限预览：`preparePreviewText` 统一做边界截断（字节/字符上限按 UTF-16 安全切片、行上限按逻辑行切片；JSON 使用有界格式化器并保留数字/重复键/转义原文，仅在未截断时做 `JSON.parse` 校验；控制字符探测继续拒绝二进制）；`previewArtifact` 不再因超限拒绝，而是返回内容与 `truncated: true`；`previewGateFor` 对安全类型始终放行（由服务端截断）；查看器头部保留文件名、类型、大小与核验状态并显示截断提示；撤权/票据失效时清理预览状态与 React Query `artifacts.preview` 缓存，Markdown 文档摘要同时撤下并停用自动预览请求。 |
| 数据库与迁移 | 新增迁移 `packages/storage/src/sqlite/migrations/0020_workspaces_archive.sql`（及 journal idx 20 与快照）：`workspaces` 重建为含 `archived_at integer` 的 `STRICT` 表，保留原有外键、唯一索引、`one_default_workspace` 部分唯一索引与 `workspaces_by_owner` 索引，新增 `workspace_archive_time` CHECK（`archived_at is null or archived_at >= created_at`）；历史数据原样回填且 `archived_at` 为 NULL。`packages/storage/src/sqlite/schema/workspaces.ts` 同步字段与 CHECK。 |
| 仓储与投影 | `packages/storage/src/sqlite/workspaces-repo.ts` 实现 `archive` / `restore` 条件更新并返回更新后的 `WorkspaceRecord`；`packages/storage/src/sqlite/tasks-repo.ts` 实现 `listQueuedOwned`；`packages/platform-core/src/workspaces/workspaces-repo.ts` 与 `packages/platform-core/src/tasks/task-repo.ts` 更新端口；`application/workspaces.ts` 的 `view()` 输出 `archived_at`（活动为 `null`，旧记录兼容）；`workspaces.list` 与 `tasks.list` / 任务详情 / 交付清单继续按所有权投影，归档空间历史可查。 |
| 验证命令、结果与证据 | 以下命令均已实际运行并通过：<br>- `node --test tests/unit/artifact-preview.test.mjs`：10/10 通过（新增 `.log`/`.text`、超限文本截断与行截断、代理对安全、JSON 有界格式化、脚本/HTML 保持惰性文本）。<br>- `node --test tests/contracts/*.test.mjs`：92/92 通过；新增 `tests/contracts/workspace-archive.test.mjs` 4 项覆盖归档/恢复契约与 HTTP 映射、`archived_at` 兼容、冲突错误码与截断预览；`tests/fixtures/contracts/v1.json` 增量补充正反例与截断样本。<br>- `node --test tests/integration/workspaces.test.mjs`：13/13 通过；新增「归档取消排队、运行中完成、新建/续聊被拒零写入、历史与文件可读、恢复后新建、并发归档 CAS 唯一胜者」与「越权归档/恢复被拒零写入」2 项。<br>- `node --test tests/integration/result-delivery.test.mjs`：24/24 通过（超限预览改为截断断言，补充 `.log`/`.text` 预览）。<br>- `pnpm api:export`：通过，`apps/platform-host/openapi.v1.json` 包含两个归档/恢复端点与 `archived_at` / `truncated` schema。<br>- `pnpm check`：通过（ESLint、依赖边界 387 文件 0 豁免、`tsc -b`、构建；单元 240/240、契约 92/92、集成 356/356）。 |
| 偏差、未验证项及后续处理 | 1. 按用户确认，未新增「管理 → 归档管理」独立页，归档空间仅在左栏「已归档」分组查看与恢复。<br>2. 桌面冒烟按 DoD 约定留待 T12 统一执行，本次未运行 `pnpm test:e2e:desktop`。<br>3. 原有 `ARTIFACT_PREVIEW_TOO_LARGE` 错误码保留在契约中作为兼容词表，但预览路径不再返回该错误。<br>4. 全部改动已提交至分支 `main`，无未纳入的功能性改动。 |

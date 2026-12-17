# V21-T06 任务搜索

> 计划日期 2026-12-16 · 状态 条件选入 · [v0.2.1 实现任务计划](../00-Implementation-Plan.md) · [任务索引](../README.md)
>
> 无前置任务；基线为已验收的 v0.2.0（V02-T12）。追踪需求 WB-006。历史任务多到难以定位时选入。

## 1. 任务目标

在工作台按任务标题、编号与 Agent 搜索历史任务，结果严格遵循工作空间与身份授权，不泄露未授权条目。

## 2. 背景与当前问题

`tasks.list` / `tasks.recent` 已有分页与按轮摘要投影，左栏按空间分组展示任务。任务数量增长后缺少定位手段；直接让页面过滤已加载条目会漏掉未加载任务，也可能把受限条目暴露给无权用户。

## 3. 要实现的功能

- **查询参数**：`tasks.list` / `tasks.recent` 增加可选 `query`（标题 / 编号 / Agent 名称），保持分页与现有排序；查询在存储层应用，先授权再过滤。
- **匹配范围**：任务标题与任务编号精确 / 前缀匹配，Agent 名称按已授权的发布版本标签匹配；不搜索任务正文、消息内容与产物正文。
- **授权边界**：只返回调用方有权访问的工作空间内任务；无权限任务即使匹配也不出现在计数、分页与建议中。
- **界面**：左栏增加搜索框与清除动作，显示命中数量与空结果提示；保留空间分组与状态圆点，不改变最近任务入口。

## 4. 不在本任务范围与功能边界约束

不建独立索引表或检索服务；不做全文检索、正则输入和跨空间聚合；不搜索对话正文与附件；不引入新的排序口径（如动态优先级）。

## 5. 实现步骤

主要落点为 `packages/contracts/src/public/tasks.ts`、`packages/storage/src/sqlite/tasks-repo.ts`、`packages/react-app/src/features/task-detail/` 与 `tests/`。

1. 扩展查询契约与 v1 样本，限定 query 长度与允许字符。
2. 在仓储的授权查询中应用转义后的过滤条件，保持分页总数一致。
3. 更新工作台列表钩子与左栏搜索控件，处理加载中、空结果与失败重试。
4. 补越权、分页一致性、特殊字符转义与界面测试。

## 6. 测试要求

- 标题 / 编号 / Agent 名称命中正确，分页总数与实际可见条目一致。
- 无权限任务不出现在结果、计数或建议中。
- 特殊字符与超长输入不会破坏查询或泄露其他空间数据。
- 清空查询恢复原列表行为。

## 7. 完成标准(DoD)

- [ ] 搜索契约、授权过滤与分页一致性有测试证据。
- [ ] 工作台搜索入口可用且不改变已有列表语义。

## 8. 验收方式

```bash
node --test tests/integration/workspaces.test.mjs
node --test tests/unit/workbench-multiturn.test.mjs
node --test tests/contracts/*.test.mjs
pnpm check
```

## 9. 实现记录

### 已确认实现方案

- 左栏顶部单一搜索框，query 同时下发各空间 `tasks.list` 与「最近」`tasks.recent`，保留空间分组；搜索时临时展开分组。
- `total` 作为可选字段进入公共契约，计数与列表共用授权 + 搜索条件，旧 reader 与 v1 样本保持可读。
- 标题、编号与已授权 Agent 发布版本标签统一采用「精确 / 前缀」匹配；ASCII 大小写不敏感。
- 输入防抖 250ms 即搜，清除按钮立即恢复；加载中保留旧结果，失败可重试。

### 改动落点

- 契约：`packages/contracts/src/public/tasks.ts` 新增 `taskQuerySchema`（trim、1–64、限定安全字符），两个查询操作的输入加可选 `query`，`taskListPageSchema` 加可选 `total`；`tests/fixtures/contracts/v1.json` 与 `tests/contracts/public.test.mjs` 同步正反例。
- 存储：`packages/storage/src/sqlite/tasks-repo.ts` 在授权查询内对 `task.id`、`task.goal`、`agent_versions.name` 做转义后的 LIKE 前缀过滤；搜索时联接发布版本表；`countOwned` / `countRecentOwned` 复用同一 where 条件计数，保证 total 与可见条目一致。
- 应用：`packages/platform-core/src/application/submit-task.ts` 透传 `query` 并回填 `total`；仓储接口签名在 `task-repo.ts` 同步。
- 界面：`query-keys.ts` 把 query 纳入 key 并保留前缀 key 供缓存失效；`use-tasks.ts` 透传 query；`task-list.tsx` / `recent-tasks.tsx` 展示命中数与空结果；`workspace-sidebar.tsx` 增加搜索框与清除按钮；`app.tsx` 持有输入与防抖状态。新增纯函数 `task-search.ts` 供单测覆盖。
- 测试：`tests/integration/task-search.test.mjs` 覆盖标题 / 编号 / Agent 名称命中、跨空间与越权不可见、分页 total 一致、LIKE 特殊字符转义超长输入与清空恢复；`tests/unit/workbench-multiturn.test.mjs` 增加归一化与文案单测。

### 验收补充命令

除任务文档第 8 节命令外，新增搜索集成测试：

```bash
node --test tests/integration/task-search.test.mjs
```

### 验收记录（2026-12-17）

- `node --test tests/integration/workspaces.test.mjs`：10 项通过。
- `node --test tests/unit/workbench-multiturn.test.mjs`：17 项通过。
- `node --test tests/contracts/*.test.mjs`：48 项通过。
- `node --test tests/integration/task-search.test.mjs`：1 项通过。
- `node --test tests/integration/task-acceptance.test.mjs`：36 项通过（既有分页语义未回归）。

### 已知风险

- `pnpm check` 中的 `build:desktop` 在 Windows 下复制 `better-sqlite3` 原生模块时因文件占用失败（`unlink ... win32-x64.node`），与本次改动无关；各包 `tsc -b` 与全部分层测试均已单独通过。关闭占用进程后重跑即可。

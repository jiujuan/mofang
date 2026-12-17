# Mofang Desktop v0.2.1 实现任务计划

> 2026-12-16 · 计划稿 R3 · 基线为 v0.2.0 已验收（V02-T12 完成，离线与打包通过、真实推理受限） · [版本路线图](./v0.2.1-dev-roadmap.md) · [任务索引](#2-任务索引)
>
> 本计划把 [v0.2.1 开发路线图](./v0.2.1-dev-roadmap.md) 的 P0 三项必交与 P1 四项条件选入拆成可独立实施的任务（V21-T01 至 V21-T07）。V21-T08 引擎兼容契约制已选入并完成（Magpie 试点、Pi / Codex 推广与配置单一源生成）。需求编号沿用[产品需求](../../product/01-Product-Requirements.md)，工作包对应[研发实施计划](../../product/04-Implementation-Plan.md)。原 V21-T01「验收收尾与发布证据」由 V02-T12 完成，已移除并重排编号。

## 1. 计划范围与原则

- **范围**：P0 为同轮重跑、失败重试入口、上下文来源浏览；P1 为运行诊断、会话关闭、任务搜索、受限在线预览；V21-T08 引擎兼容契约制已完成。V1.1 与 V1.2 不在本计划内。
- **依赖基线**：v0.2.0 的 V02-T01 至 V02-T12 全部完成；[发布验收](../v0.2.0/evidence/release-acceptance.md)结论为离线与打包通过、真实推理受限。受限项作为外部依赖记录，不作为本版门禁，也不重复发布动作。
- **实现约束**：公共契约先行，Zod 严格 schema 与 v1 样本同步；平台复核权限与当前轮次，页面不直接访问 Node、Electron、数据库或执行进程；写事务内不等待模型、文件、进程或人工操作；命令重送保留幂等键并更新请求 ID。
- **完成纪律**：每个任务在 §9 填写实施记录并同步 §2 状态；契约或行为变化同步路线图、[v1 样本](../../../tests/fixtures/contracts/v1.json)与相关架构文档；仅文档改动也要核对链接与实际实现。

## 2. 任务索引

| 编号 | 优先级 | 任务与交付 | 直接前置 | 状态 |
|---|---|---|---|---|
| V21-T01 | P0 | [同轮重跑执行与尝试约束](tasks/01-same-turn-rerun.md) | 无 | 已完成 |
| V21-T02 | P0 | [失败任务重试入口与界面](tasks/02-retry-entry-and-ui.md) | T01 | 已完成（桌面冒烟未验证） |
| V21-T03 | P0 | [上下文来源浏览](tasks/03-context-provenance-browser.md) | 无 | 已完成（桌面冒烟未验证） |
| V21-T04 | P1 | [运行诊断摘要](tasks/04-runtime-diagnostics.md) | 无 | 已完成（桌面冒烟未验证） |
| V21-T05 | P1 | [会话关闭](tasks/05-session-close.md) | T02 | 已取消（改为输入框停止生成入口） |
| V21-T06 | P1 | [任务搜索](tasks/06-task-search.md) | 无 | 条件选入 |
| V21-T07 | P1 | [受限在线预览增强](tasks/07-restricted-preview.md) | 无 | 已完成（桌面冒烟未验证） |
| V21-T08 | 已选入 | [引擎兼容契约制（Magpie 试点与配置单一源）](tasks/08-engine-config-single-source.md) | 无 | 已完成 |

## 3. 依赖关系与执行顺序

```mermaid
flowchart LR
    T01[V21-T01 同轮重跑] --> T02[V21-T02 重试入口]
    T01 --> T05[V21-T05 会话关闭 P1]
    V020[v0.2.0 已验收] --> T03[V21-T03 来源浏览]
    V020 --> T04[V21-T04 运行诊断 P1]
    V020 --> T06[V21-T06 任务搜索 P1]
    V020 --> T07[V21-T07 受限预览 P1]
    V020 --> T08[V21-T08 引擎兼容契约制 · Magpie 试点]
```

1. **先 T01 → T02**：后端先定义重跑命令、尝试约束与事件，再接工作台入口与确认交互，避免界面先于语义。
2. **T03 独立推进**：消费已有 context v2 快照，不阻塞重跑，可与 T01 并行。
3. **P1 按证据插入**：T04 运行诊断已由真实推理受限暴露明确需求，建议优先选入；T05 依赖 T02 的入口语义；T06 / T07 按试点反馈决定，不进入关键路径。
4. **T08 契约制**：Magpie 试点、Pi / Codex 推广与配置单一源生成均已完成；三引擎共用下限 + 黑名单 + 行为契约门控，`tooling/config/engines.toml` 为唯一人工编辑源，`pnpm engines:check` 提供一致性门禁。

## 4. 工作包与需求映射

| 工作包 | 承接任务 | 关键需求 |
|---|---|---|
| W00 基础工程 | T01、T03 | 契约与 v1 样本、按轮尝试的数据核对（C11 回归） |
| W03 工作台与输入 | T02、T03、T07 | 重试入口、来源浏览、受限预览（WB-007、CT-002、AR-008） |
| W04 受理与调度 | T01、T05 | 同轮重跑、会话关闭与未结案约束（EX-011、EX-009） |
| W06 事件与详情 | T03、T04 | 来源投影与诊断摘要（CT-002、RT-008） |
| W09 产物交付 | T01 | 重跑新 Execution 的独立产物来源，不覆盖旧尝试（AR-001 / 002、DL-002） |
| W11 发布与试点 | 各任务 | 承接 v0.2.0 验收结论，记录 P1 选入项的试点证据 |

## 5. 技术落点

| 能力 | 主要落点 | 明确不做 |
|---|---|---|
| 同轮重跑 | `packages/contracts/src/public/tasks.ts`、`packages/platform-core/src/tasks/task-policy.ts`、`packages/platform-core/src/application/`、`packages/storage/src/sqlite/`、`tests/integration/` | 新建 Execution 之外的尝试实体；改调度名额语义；重放未知状态 |
| 重试界面 | `packages/react-app/src/features/task-detail/`、`packages/client/src/`、`apps/desktop/src/` | 绕过确认直接重跑；把 202 当成功；在页面判断宿主路径 |
| 来源浏览 | `packages/platform-core/src/context/context-repo.ts`、`packages/contracts/src/public/`、`packages/react-app/src/features/task-detail/` | 返回快照 JSON 原文、用户正文或宿主路径；跨工作空间读取 |
| 运行诊断 | `packages/contracts/src/public/`、`packages/platform-core/src/application/` | 保存或返回原始日志、凭证、用户正文 |
| 会话关闭 | `packages/contracts/src/public/`、`packages/platform-core/src/tasks/` | 删除历史、文件或事件；自动重开会话 |
| 任务搜索 | `packages/contracts/src/public/tasks.ts`、`packages/storage/src/sqlite/tasks-repo.ts` | 新建索引表或检索服务；跨授权范围返回条目 |
| 受限预览 | `packages/react-app/src/features/deliveries/` | 执行脚本 / HTML；绕过一次性票据与独立下载授权 |
| 引擎兼容契约制（T08） | `tooling/config/engines.toml`、`tooling/config/generate-engines.mjs`、`packages/contracts/src/internal/engines.generated.ts`、`packages/runtime/src/engines.generated.mjs`、`packages/contracts/src/internal/runtime.ts`、`packages/runtime/src/adapters/pi-rpc/pi-probe-rpc.mjs`、`magpie-probe.ts`、`codex-app-server.mjs`、`packages/platform-core/src/catalog/runtime-compatibility.ts`、`tooling/probes/pi-magpie.mjs`、`tests/unit/engines-config.test.mjs` | 运行时读取 TOML；把测试反例改成引用生产下限值；接受任意引擎版本；把契约通过等同真实推理通过 |

## 6. 验收与风险

- 对应 v0.2.0 已完成的 **MVP-16、MVP-21 ~ MVP-23、C11** 回归，以及 P0 新增行为与 P1 选入项的专项用例；离线自动化用临时库、隔离目录与可控替身。
- 真实推理受限项沿用[v0.2.0 验收 §5](../v0.2.0/evidence/release-acceptance.md#5-未验证项与剩余风险)，不在本版本重复补齐或改写成通过；补齐需要授权、额度与匹配版本的外部条件。
- T01 / T03 的公共契约变化必须更新 [v1 样本](../../../tests/fixtures/contracts/v1.json)、正反例和 HTTP 路由导出；新增操作须在 client、Preload、桌面分发中显式注册。
- 证据记录版本、时间、操作、脱敏状态与结果，不提交私钥、凭证、机器绝对路径、用户正文、原始日志或真实数据库。

## 7. 执行约定

- 在仓库根目录运行 `AGENTS.md` 中的命令；新增文件、测试与脚本由对应任务创建。
- 默认启动、发现、CI 与冒烟不发送推理请求；`202` 仅表示命令已受理。
- 完成每个任务后同步任务卡 §9、本计划 §2 与路线图对应状态；接口变化运行 `pnpm api:export` 核对已启用路由与响应。

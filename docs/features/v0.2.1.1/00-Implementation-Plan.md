# Mofang Desktop v0.2.1.1 实现任务计划

> 2026-12-19 · 计划稿 R2 · 基线为当前主干 · [版本路线图](./v0.2.1.1-dev-roadmap.md) · [任务索引](#2-任务索引) · [技术方案 R2](../../architecture/09-Workspace-Directory-and-Execution-Isolation.md)

## 1. 计划范围与原则

- 阶段编号与技术方案 R2 §7 一致。Windows Desktop 优先，当前包版本及与 v0.2.2 共享主干、迁移序列的约定见路线图。
- 契约先行，保留旧 v1 样本、受理回执和历史执行。任务固定绑定身份，启动和回写仍复核当前授权。写命令采用幂等受理，文件 I/O 与人工操作在数据库写事务之外进行。
- 每个任务在 §9 填写实施记录并同步任务状态。契约或行为变化同步 [v1 样本](../../../tests/fixtures/contracts/v1.json)、产品验收与相关架构。Desktop 路由先按需接入，本地 Web 的新路由在 P5 实测后启用。

## 2. 任务索引

| 编号 | R2 阶段 | 任务与交付 | 直接前置 | 状态 |
|---|---|---|---|---|
| V211-T01 | P1 | [目录绑定契约、迁移与兼容读取](tasks/01-contracts-and-migration.md) | 无 | 已完成（桌面冒烟未验证） |
| V211-T02 | P1 | [工作空间目录领域与用例](tasks/02-workspace-directory-domain.md) | T01 | 待实施 |
| V211-T03 | P1 | [宿主目录选择能力与工作空间界面](tasks/03-directory-host-and-ui.md) | T02 | 待实施 |
| V211-T04 | P2 | [任务副本与 staging 执行隔离](tasks/04-execution-workspace-staging.md) | T01、T02 | 待实施 |
| V211-T05 | P2 | [每轮变更集、确认回写与中断恢复](tasks/05-changeset-and-apply.md) | T04 | 待实施 |
| V211-T06 | P3 | [Git worktree 任务副本](tasks/06-git-worktree-isolation.md) | T04、T05 | 待实施 |
| V211-T07 | P4 | [serial 串行副本策略](tasks/07-serial-workspace-scheduling.md) | T02、T04、T05 | 待实施 |
| V211-T08 | P5 | [本地 Web 目录选择与信任接口](tasks/08-local-web-directory-host.md) | T02、T03 | 待实施 |
| V211-T09 | 发布门禁 | [端到端验收与文档同步](tasks/09-acceptance-and-docs.md) | T01–T08 | 待实施 |

## 3. 依赖关系与执行顺序

```mermaid
flowchart LR
    T01[T01 契约与迁移] --> T02[T02 目录授权]
    T02 --> T03[T03 Desktop 目录选择]
    T01 --> T04[T04 staging 与执行隔离]
    T02 --> T04
    T04 --> T05[T05 确认回写与恢复]
    T04 --> T06[T06 Git worktree]
    T05 --> T06
    T02 --> T07[T07 serial 串行副本]
    T04 --> T07
    T05 --> T07
    T02 --> T08[T08 本地 Web]
    T03 --> T08
    T06 --> T09[T09 验收与文档]
    T07 --> T09
    T08 --> T09
```

1. **P1** 依次完成 T01、T02、T03。T04 可在 T02 完成后与 T03 并行开发。
2. **P2** 完成 T04、T05，P1 Desktop 目录闭环就绪后跑端到端。真实双引擎权限验证通过后才对相应组合开放编辑。
3. **P3 / P4** T06、T07 复用 T04 和 T05，可并行实施。各自通过真实仓库权限或物理目录调度验收后启用。
4. **P5** T08 在 T02、T03 基础上可提前开发，验证真实 Web 入口后启用。若接入变更集 HTTP 操作，待 T05 完成并执行相同授权和恢复验收。
5. **发布门禁** T09 汇总 T01–T08 证据，核对阶段成果、正式启用范围和仍待验证的组合。

## 4. 工作包与需求映射

| 工作包 | 承接任务 | 关键需求 |
|---|---|---|
| W00 基础工程 | T01、T09 | 旧版兼容、样本及临时数据库迁移 |
| W03 工作台与输入 | T03、T05、T09 | 目录选择与信任、预览、冲突和继续执行（WB-001/002、WS-003） |
| W04 受理与调度 | T02、T04、T07 | 版本化授权、每轮隔离、目录准入（WS-003/004、EX-001） |
| W06 事件与详情 | T01、T05、T09 | 准备阶段诊断、变更集和恢复事件（EV-001、RT-008） |
| W09 产物交付 | T04、T05、T06 | 每轮候选输出、文件回写、恢复与清理（AR-001/002、DATA-001） |
| W11 发布与试点 | T08、T09 | 真实入口、双引擎验收与证据（MVP-17/20、C09） |

## 5. 技术落点

| 能力 | 主要落点 |
|---|---|
| 契约与迁移 | `packages/contracts/src/public/`、内部 Worker 协议、`packages/storage/src/sqlite/`、固定 v1 样本 |
| 目录与界面 | `packages/platform-core/src/workspaces/`、`application/`、Desktop Main/Preload、`packages/client/` 与 React 工作空间界面 |
| 副本与调度 | `packages/runtime/src/workspace/`、双引擎适配器、Platform Core 调度和租约 |
| 变更集与恢复 | Platform Core 变更集及应用用例、Storage 操作/步骤记录、React 任务详情 |
| 本地 Web | `apps/platform-host/src/transports/http/`、浏览器客户端、OpenAPI 导出 |

## 6. 验收与风险

- 以 [R2 分阶段验收](../../architecture/09-Workspace-Directory-and-Execution-Isolation.md#7-分阶段实施与验证) 和各任务测试要求为准。测试替身覆盖故障和重放，真实引擎、已支持仓库与 Web 入口各留验收证据。
- 发布前验证绑定凭据、重绑与撤权竞争、轮次恢复、旧客户端兼容及受支持组合。证据由临时资源产生并脱敏；容量与保留期、git 依赖可见性按试点记录。

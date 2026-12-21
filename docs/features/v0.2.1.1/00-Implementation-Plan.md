# Mofang Desktop v0.2.1.1 实现任务计划

> 2026-12-19 初稿 · 2026-12-21 重构后校准（R3） · 基线 `6811827`（AR-T06–AR-T15 已合入） · [版本路线图](./v0.2.1.1-dev-roadmap.md) · [任务索引](#2-任务索引) · [技术方案 R2](../../architecture/09-Workspace-Directory-and-Execution-Isolation.md)

## 1. 计划范围与原则

- 阶段编号与技术方案 R2 §7 一致。Windows Desktop 优先，当前包版本及与 v0.2.2 共享主干、迁移序列的约定见路线图。
- 契约先行，保留旧 v1 样本、受理回执和历史执行。任务固定绑定身份，启动和回写仍复核当前授权。写命令采用幂等受理，文件 I/O 与人工操作在数据库写事务之外进行。
- 每个任务在 §9 填写实施记录并同步任务状态。契约或行为变化同步 [v1 样本](../../../tests/fixtures/contracts/v1.json)、产品验收与相关架构。Desktop 路由先按需接入，本地 Web 的新路由在 P5 实测后启用。
- **重构后约束（2026-12-21 校准）**，T02–T09 均须遵守：
  - [边界基线](../../../tooling/boundaries/baseline.json) 已清零，新代码不得新增违例：领域模块不得导入 `application/`，`kernel/` 不得导入领域或应用层，`storage` 对 `@mofang/platform-core/dependencies` 只做类型导入，feature 之间只经 `index.ts`，`ui/` 不导入 `features/`。
  - 公共操作按 AR-T09 的统一登记方式落地：只改契约（`packages/contracts/src/public/`）、用例与 [handlers.ts](../../../apps/platform-host/src/handlers.ts) 处理器表，HTTP 状态由 `operationHttpStatus` 穷举映射，不新建路由文件。
  - 契约分层按 AR-T13：内部 Worker 协议只保留有真实读者的字段；恢复或新增字段须同时接入消费者（如 `packages/runtime/src/runner/runtime-worker.ts`）并补样本与测试。
  - 存储按表拆分（AR-T08）：新表建独立端口与 `packages/storage/src/sqlite/*-repo.ts`，在 [dependencies.ts](../../../packages/platform-core/src/dependencies.ts) 的 `LocalTransaction` 与 [sqlite/index.ts](../../../packages/storage/src/sqlite/index.ts) 中装配，不继续扩展 `WorkspacesRepo`。
  - 迁移先改 `packages/storage/src/sqlite/schema/*` 再运行 `pnpm db:generate --name <模块>_<变更>`；0014、0015 已占用，下一个可用编号为 **0016**；已发布迁移不手工改写。
  - 集成测试统一用 [host-fixture.mjs](../../../tests/support/host-fixture.mjs)（`createHostFixture`），表数与迁移数用 [migration-schema.mjs](../../../tests/support/migration-schema.mjs) 推导，不写死数字。
  - 文件系统、卷与对象标识、链接边界、Git 调用等 OS I/O 不进入 `platform-core`，只声明端口，由 `packages/storage/src/files/` 或宿主适配实现。

## 2. 任务索引

| 编号 | R2 阶段 | 任务与交付 | 直接前置 | 状态 |
|---|---|---|---|---|
| V211-T01 | P1 | [目录绑定契约、迁移与兼容读取](tasks/01-contracts-and-migration.md) | 无 | 已完成（§9.1 口径校准已随 T02/T05 关闭；桌面冒烟由 T03/T09 验证） |
| V211-T02 | P1 | [工作空间目录领域与用例](tasks/02-workspace-directory-domain.md) | T01 | 已实施（2026-12-21） |
| V211-T03 | P1 | [宿主目录选择能力与工作空间界面](tasks/03-directory-host-and-ui.md) | T02 | 已实施（2026-12-21） |
| V211-T04 | P2 | [任务副本与 staging 执行隔离](tasks/04-execution-workspace-staging.md) | T01、T02 | 已实施（2026-12-21） |
| V211-T05 | P2 | [每轮变更集、确认回写与中断恢复](tasks/05-changeset-and-apply.md) | T04 | 已实施（2026-12-21） |
| V211-T06 | P3 | [Git worktree 任务副本](tasks/06-git-worktree-isolation.md) | T04、T05 | 已实施（2026-12-21；T09 复验桌面冒烟通过） |
| V211-T07 | P4 | [serial 串行副本策略](tasks/07-serial-workspace-scheduling.md) | T02、T04、T05 | 已实施（2026-12-22；T09 复验桌面冒烟通过） |
| V211-T08 | P5 | [本地 Web 目录选择与信任接口](tasks/08-local-web-directory-host.md) | T02、T03 | 已实施（2026-12-22；T09 复验回环与 37 路径 OpenAPI） |
| V211-T09 | 发布门禁 | [端到端验收与文档同步](tasks/09-acceptance-and-docs.md) | T01–T08 | 已实施（2026-12-22，发布门禁通过） |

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

1. **P1** 依次完成 T02、T03；T02 开工前先落地 T01 §9.1 的契约与仓储校准。T04 可在 T02 完成后与 T03 并行开发。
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
| 契约与迁移 | `packages/contracts/src/public/`（`workspaces.ts`、`executions.ts`、`events.ts`、`errors.ts`、`operation.ts`、`requests.ts`）、`packages/contracts/src/internal/worker.ts`、`packages/storage/src/sqlite/schema/workspaces.ts` 与 `schema/execution.ts`、`packages/storage/src/sqlite/migrations/`、`tests/fixtures/contracts/v1.json` |
| 目录领域与用例 | 领域规则 `packages/platform-core/src/workspaces/directory*.ts`；用例 `packages/platform-core/src/application/workspace-directory.ts`，复用 `ServiceDependencies`、`application/member-access.ts`、`kernel/errors.ts`、`application/accept-command.ts`；接入 `application/workspaces.ts`、`submit-task.ts`、`continue-task.ts`、`retry-task.ts`、`task-acceptance.ts`；端口 `workspaces/directory-repo.ts`，实现 `packages/storage/src/sqlite/workspace-directory-repo.ts` 与 `packages/storage/src/files/` |
| 宿主登记与传输 | `apps/platform-host/src/handlers.ts`（`createHandlerTable` 与 `requests.lookup` 分派）、`compose.ts`、`transports/http/index.ts`（通用工厂）、`transports/worker/index.ts`；`packages/contracts/src/public/operation.ts` 与各模块 `*Http` 映射；`packages/platform-core/src/identity/capabilities.ts` |
| 目录与界面 | `packages/react-app/src/features/workspaces/`、`features/task-create/`、`features/task-detail/`、`state/query-keys.ts`、`state/platform-context.tsx`、`state/command-flow.ts`、`state/role-cache.ts`、`lib/status-presentation.ts`、`lib/command-error.ts`；`packages/client/src/host-files.ts` 与新增 `directory-host.ts`；Desktop 侧 `apps/desktop/src/bridge/public-api.ts`（白名单与 `DesktopOperationCoverage` 覆盖断言）、`preload/index.ts`、`renderer/desktop-client.ts`、`main/window.ts`、`main/trusted-frame.ts` 与新增 `main/*` 原生目录对话框 |
| 副本与调度 | `packages/platform-core/src/execution/`（`scheduler.ts`、`lease.ts`、`reconciliation.ts`、`transition.ts`、`state-machine.ts`、`binding-port.ts`、`execution-repo.ts`）、`packages/storage/src/sqlite/leases-repo.ts` / `executions-repo.ts`、`packages/runtime/src/workspace/staging.ts` 与 `git-worktree.ts`、`packages/runtime/src/adapters/contract.ts`、`adapters/codex/codex-execution.ts`、`adapters/pi-rpc/pi-execution.ts`、`packages/runtime/src/runner/runtime-worker.ts`、`apps/worker/src/compose.ts` |
| 变更集与恢复 | 用例 `packages/platform-core/src/application/workspace-changes*.ts`、端口 `execution/workspace-changes-repo.ts`、实现 `packages/storage/src/sqlite/workspace-changes-repo.ts` 与 `workspace-apply-repo.ts`、封存材料 I/O `packages/storage/src/files/`、回执核对参照 `delivery/result-delivery.ts` 的 `lookupRetryRequest`、前端 `features/task-detail/` |
| 本地 Web | `apps/platform-host/src/transports/http/index.ts`、`apps/platform-host/src/handlers.ts`、`apps/platform-host/src/export-api.ts`、新建 `packages/client/src/http/`（HTTP/SSE 传输与浏览器 `DirectoryHost`）、新建最小入口 `apps/web/` |
| 测试 | `tests/support/host-fixture.mjs`、`tests/support/migration-schema.mjs`、`tests/contracts/`、`tests/integration/`、`tests/unit/`、`apps/desktop/smoke/` 与 `pnpm test:e2e:desktop` |

## 6. 验收与风险

- 以 [R2 分阶段验收](../../architecture/09-Workspace-Directory-and-Execution-Isolation.md#7-分阶段实施与验证) 和各任务测试要求为准。测试替身覆盖故障和重放，真实引擎、已支持仓库与 Web 入口各留验收证据。
- 发布前验证绑定凭据、重绑与撤权竞争、轮次恢复、旧客户端兼容及受支持组合。证据由临时资源产生并脱敏；容量与保留期、git 依赖可见性按试点记录。
- **CI 与跳过规则**：仓库已有 `.github/workflows/ci.yml`（两个 Windows 作业）；任务完成的证据可用流水线运行记录，或本地等价的 `pnpm check` 输出。真实 Codex/Pi、受支持仓库环境缺失时按设计跳过，并在任务 §9 记录原因与未覆盖范围，不得计为通过。
- **T01 遗留口径**：先按 [T01 §9.1](tasks/01-contracts-and-migration.md) 定稿（失败阶段、恢复错误码与事件、目录视图修订与策略枚举、变更集命令形态、仓储拆分），涉及契约与迁移的修订由 T02、T05 在各自任务内落地，T01 记录不重复实施。

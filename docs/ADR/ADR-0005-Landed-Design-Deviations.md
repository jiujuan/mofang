# ADR-0005 已落地的设计偏离：任务重跑、回环 HTTP 与桌面端到端测试位置

- 状态　已采用（记录既有实现与设计的偏离，2026-12-20 核对）
- 日期　2026-12-20

## 背景

[架构审核 §7](../features/arch-refactor/01-Architecture-Audit.md) 发现三处文档说法与仓库现状不一致：文档称首版不做同任务重跑，但 `tasks.retry` 已贯通；文档称本机默认不开 HTTP，技术方案 R2 又规划在 platform-host 上开回环 HTTP；目录文档把桌面端到端测试放在 `tests/e2e/desktop/`，而仓库里没有这个目录。三处的落地程度不同，本 ADR 逐项记录，供架构文档 01–08 对齐时引用。

## 决策

### 1. 同任务重跑：已落地，以 `tasks.retry` 为准

首版不做同任务重跑的早期表述作废。当前实现已贯通全链路：

- 契约：[tasks.ts](../../packages/contracts/src/public/tasks.ts) 的 `retryTaskOperation` 与请求/响应 Schema；
- 领域：[retry-task.ts](../../packages/platform-core/src/application/retry-task.ts) 在已结案轮次上新建执行并复用幂等键与轮次编号；
- 传输：[handlers.ts](../../apps/platform-host/src/handlers.ts) 注册 `retryTaskOperation`，`operationCapabilities` 声明 `tasks.retry`；
- 客户端：[PlatformClient](../../packages/client/src/index.ts) 的 `retryTask`，[API 架构 §3.3](../architecture/06-API-Architecture.md) 的 `POST /tasks/{id}/turns/{turn_id}/retries`。

**边界**：任务重跑与交付重传是两件事。重跑新建执行、重新调用模型；`deliveries.retry` 只重新传输已封存的同一源文件，不新增执行。

### 2. 本地回环 HTTP：设计已决策启用，实现按 v0.2.1.1 P5 推进

本机默认不开 HTTP 监听的早期表述仍然适用于**团队服务入口**，但不再覆盖本地 Web 的宿主目录选择。R2 的决策是：本地 Web 在 P5 通过 platform-host 的回环 HTTP 使用宿主目录选择，只在回环地址监听，校验会话、`Host` 与浏览器来源，写请求实施 CSRF 防护（见[架构文档 09 §2.4、§7](../architecture/09-Workspace-Directory-and-Execution-Isolation.md)）。

实现状态（2026-12-20 核对）：[V211-T08](../features/v0.2.1.1/tasks/08-local-web-directory-host.md) 仍标记「待实施」；[HTTP 工厂](../../apps/platform-host/src/transports/http/index.ts)由集成测试以进程内方式调用，没有 `listen`，正式路由尚未启用，`pnpm api:export` 只导出已启用路径。因此本项记录的是**设计决策**，不是已运行的能力；禁用注释与实现状态分开表述。

[ADR-0001](./ADR-0001-Public-API-Contracts-and-Multi-Transport.md) 的「默认不开监听」保留，但须注明它指团队服务，不否定 R2 的回环方案。

### 3. 桌面端到端测试位置：实际在 `apps/desktop/smoke/`

桌面端到端（冒烟）测试的物理位置是 [apps/desktop/smoke/](../../apps/desktop/smoke/)（入口 `index.ts`，检查 `checks.ts`、`task-smoke.ts`、`workbench-smoke.ts`、`task-smoke-gateway.ts`）与构建启动脚本 [apps/desktop/smoke.mjs](../../apps/desktop/smoke.mjs)。命令是 `pnpm test:e2e:desktop`，即 `pnpm build:desktop && pnpm --filter @mofang/desktop smoke`；冒烟入口与替身 Worker 单独构建到 `dist/smoke/`，正式产物不含冒烟代码（见 [AR-T05 实施记录](../features/arch-refactor/03-Refactor-Plan.md)）。

仓库没有 `tests/e2e/desktop/` 目录。[目录设计 §8.1](../architecture/04-Project-Structure.md) 原先的这一路径已作废，改为指向上述实际位置。

## 取舍与影响

- 三处偏离的共同点是文档停留在早期工作包，代码或 R2 决策已经前进。修复方式是更新文档引用，不改代码行为。
- 区分「已落地」与「设计已决策、实现待实施」：任务重跑与测试位置可直接按现状改写；回环 HTTP 须保留「待实施」限定，避免把规划写成能力。
- 桌面冒烟与 `tests/` 下的单元、契约、集成测试是两套入口：前者验证真实 Electron 窗口与多进程流程，后者验证事务、契约与协议。文档不得混用两者的目录与命令。

## 关联

- [架构审核 §7](../features/arch-refactor/01-Architecture-Audit.md) · [重构计划 AR-T15](../features/arch-refactor/03-Refactor-Plan.md)
- [ADR-0001 公共契约与多传输](./ADR-0001-Public-API-Contracts-and-Multi-Transport.md) · [架构文档 09 R2](../architecture/09-Workspace-Directory-and-Execution-Isolation.md)

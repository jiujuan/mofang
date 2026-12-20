# ADR-0004 当前版本的基础设施评估与领域模块边界

- 状态　V1.0 设计提案，2026-12-20 同步至 [架构文档 09 R2](../architecture/09-Workspace-Directory-and-Execution-Isolation.md)
- 日期　2026-12-18

## 背景

V1.0 规划引入「工作空间绑定本地目录、按目录并发策略选择执行隔离（默认 `parallel`：保留同空间两任务并发，按活跃任务使用 staging 副本或 git worktree；可选 `serial`：与 `parallel` 使用相同的任务副本、独立执行目录与回写流程，只改变同一物理目录的执行准入，目录忙时以 `directory_busy` 排队）、结果回写与同名提示」，并明确后续复用本地 Web 与云上环境。串行语义以 [09 §2.2、§6.4](../architecture/09-Workspace-Directory-and-Execution-Isolation.md) 的 R2 为准，早期「串行直写 + 基线快照」的表述已作废。在动手前需要回答：现有 `contracts`、`platform-core`、`runtime` 中已经存在的状态机、调度、上下文、任务定义等，是否已经算基础设施；是否应该先抽出通用的基础设施库（如 context、状态机、task 定义、调度）；以及本次改动应该落在哪些模块。

## 决策

1. **现有基础设施已经存在，不新建 `infra` 或通用框架包。** 状态机、调度与租约、上下文构建与快照、任务领域与策略、幂等受理、存储仓储、Worker 协议均已按领域放在 `packages/platform-core`、`packages/contracts`、`packages/storage`、`packages/runtime` 内，继续在原处演进。
2. **本次需要新增两个领域模块**：`workspaces/directory`（工作空间目录绑定、信任、设备作用域）与 `execution/workspace`（任务工作区分配与复用、变更集状态机、冲突裁决、回写/撤销与清理），并配套 `application/workspace-directory.ts` 用例。
3. **需要固化成端口的是宿主与执行环境能力**：`DirectoryHost`（选择目录、信任确认）与 `ExecutionWorkspaceProvider`（staging 临时目录 / git worktree / direct 串行基线快照 / 未来托管存储）。Desktop、本地 Web、云端只替换实现，用例、契约和页面不变。
4. **扩展现有三处**：调度器与租约增加 `directory` 作用域；任务/执行快照增加工作目录绑定与隔离模式；上下文构建器增加工作空间说明与目录清单摘要（有上限、脱敏）。目录准备失败在 v1 的 `failure_phase='preparation'` 下用诊断码区分，回写错误写入变更集；**不新增 `workspace` 失败阶段，执行状态机也不新增状态**。早期「`failure_phase` 增加 `workspace`」的表述按 [09 §5.2](../architecture/09-Workspace-Directory-and-Execution-Isolation.md) 的 R2 作废。
5. **不抽取通用调度器、通用状态机框架或独立基础设施包。** 仓库已用 `tooling/boundaries` 强制依赖方向，`contracts` 已是跨端共享的基础设施层；再拆包会与 `contracts`、`platform-core/kernel` 职责重叠，且当前没有第二个消费方。

## 现有能力盘点

| 能力 | 现有位置 | 现状 | 对本需求的缺口 |
|---|---|---|---|
| 公共/内部契约与任务定义 | `packages/contracts/src/public`、`internal/task-snapshots.ts`、`internal/worker.ts` | Zod 单一事实源；`piTaskSpecSchema` 固定引擎/模型绑定；`taskContextSpecV2` 固定消息、输入引用、交付引用与授权快照；`workerCommandSchema` 含 start/interrupt/inspect/tool_decision/close | 快照里没有「工作目录绑定」；`startPlanSchema` 没有工作目录字段 |
| 执行状态机 | `packages/platform-core/src/execution/state-machine.ts`、`contracts/src/public/executions.ts` | 15 个状态、显式合法迁移表、状态分类（终态/未结/占槽等）、`failurePhaseSchema`（preparation/execution/delivery） | 工作目录准备失败复用 `preparation` 阶段并以诊断码区分，进度在 `Preparing` 状态以 `provisioning_workspace` 呈现；不需要新增执行状态或失败阶段 |
| 调度与租约 | `execution/scheduler.ts`、`lease.ts`、`lease-repo.ts`、`storage/.../execution.ts` | FIFO 领取、system/workspace/engine 三类槽位、租约 TTL、过期回收与恢复 | 缺「同一目录/同一仓库」的目录级互斥或串行化；缺目录忙的排队原因 |
| 上下文构建 | `context/context-builder.ts`、`context-snapshot.ts`、`context-repo.ts`、`sensitive-filter.ts` | 不可变快照 + 摘要、消息历史、输入/交付引用、授权依据、脱敏 | 未包含工作空间目录级说明（如 `AGENTS.md` / `.mofang/instructions.md`）与文件清单摘要 |
| 任务领域与策略 | `tasks/task.ts`、`task-policy.ts`、`task-repo.ts`、`task-view.ts` | 任务/会话/轮次/执行投影、可继续/可重试/可取消判定 | 需要把执行环境快照纳入任务视图 |
| 幂等受理与命令 | `application/accept-command.ts`、`requests/` | 幂等键、请求哈希、回执查询、条件修订 | 新命令沿用即可 |
| 存储与迁移 | `packages/storage/src/sqlite/schema/*`、Drizzle 迁移 | 8 个领域 schema、严格 CHECK/外键、事务 | 需新增目录绑定、执行工作区、变更集、目录授权等表 |
| 运行时与隔离 | `packages/runtime/src/adapters/pi-rpc`、`codex`、`runner` | 每次执行 `mkdtemp` 生成独立根目录，作为 `cwd`/`HOME`/`TEMP`，执行结束清理；工具路径事实校验 | 需要把 `cwd` 换成选定目录或任务工作区，同时保留隔离的 `HOME`/配置目录；需要 direct 快照、worktree、staging 提供者 |
| 宿主与客户端 | `apps/desktop/src/main`、`apps/platform-host`、`packages/client`、`packages/react-app` | 受限 IPC 白名单、原生文件对话框（上传/另存）、`PlatformClient` + `HostFiles`、共享 React 应用、HTTP 传输骨架 | 需要目录选择能力 `DirectoryHost`；工作空间弹窗需要加目录展示/选择/信任状态 |
| 校验体系 | `tooling/boundaries`、单元/契约/集成/桌面冒烟 | 依赖方向、契约样本、真实数据库与多进程测试 | 新契约需更新 v1 样本与兼容用例；桌面冒烟需覆盖目录选择与冲突弹窗 |

## 为什么现在不抽「基础设施库」

1. 当前缺的不是「通用调度器 / 通用状态机框架」，而是**工作空间目录**与**执行工作区**这两个具体领域能力。现有状态机和调度器已经能工作，抽成通用库只会增加一层跨包契约和测试成本，且没有第二个消费方。
2. 仓库已用 `tooling/boundaries` 强制依赖方向，`contracts` 已经是跨端共享的「基础设施层」。再拆 `infra` 包会和 `contracts`、`platform-core/kernel` 职责重叠。
3. 真正应该固化成「基础设施接口」的是端口：`DirectoryHost` 与 `ExecutionWorkspaceProvider`。这样 Desktop、本地 Web、未来云端只是换实现，用例和页面不动。
4. 现有模块中值得补强而非重写的：调度器增加目录作用域租约；上下文构建器增加工作空间说明与文件清单摘要；任务快照增加执行环境描述；诊断在 `preparation` 阶段用诊断码区分目录准备失败，不新增失败阶段。

## 本次需要新增/扩展的模块清单

| 模块 | 类型 | 职责 |
|---|---|---|
| `platform-core/src/workspaces/directory.ts`、`directory-repo.ts` | 新增领域 | 目录绑定、信任状态、设备作用域、绑定/重绑规则 |
| `platform-core/src/application/workspace-directory.ts` | 新增用例 | 授予目录、绑定、信任确认、重绑、默认目录初始化 |
| `platform-core/src/execution/workspace.ts`、`workspace-repo.ts` | 新增领域 | 任务工作区分配与复用、变更集状态机、冲突裁决、回写/撤销与清理 |
| `platform-core/src/execution/scheduler.ts`、`lease.ts` | 扩展 | 目录作用域租约、目录忙排队原因、分配前检查目录可用 |
| `platform-core/src/context/context-builder.ts` | 扩展 | 工作空间说明文件与目录清单摘要（有上限、脱敏） |
| `contracts/src/public/workspaces.ts`、`executions.ts`、`events.ts` | 扩展 | 目录 DTO、目录/变更集操作与事件、错误码 |
| `contracts/src/internal/worker.ts`、`task-snapshots.ts` | 扩展 | 执行工作区描述；目录准备失败复用 `failure_phase='preparation'` 与诊断码，不新增阶段 |
| `storage/src/sqlite/schema/workspaces.ts`、`execution.ts` | 扩展 | 新表与迁移 |
| `runtime/src/workspace/` | 新增实现 | `git-worktree`、`staging` 两个提供者与路径安全工具 |
| `apps/desktop/src/main/directory-host.ts` | 新增宿主能力 | 目录选择对话框、目录信任提示、reveal |
| `apps/platform-host/src/transports/http/*` | 扩展 | 本地 Web 的目录选择与信任接口 |
| `packages/client`、`react-app` | 扩展 | `DirectoryHost` 接口、工作空间弹窗目录选择、冲突裁决 UI |

## 取舍与影响

- 好处：改动集中在两个新领域模块与两个端口，既有状态机、调度、上下文、任务和存储结构保持稳定；Desktop、本地 Web、云端可复用同一套用例与契约。
- 代价：目录与执行工作区能力与现有模块存在耦合点（调度器、任务快照、上下文、运行时启动、宿主能力），需要按阶段验证，不能一次性铺开。
- 后续若出现第二个独立消费方（例如新的执行引擎或独立服务），再评估把调度器或状态机工具抽成独立包；当前不预建空包。

## 关联

- 具体技术方案：[09 · 工作空间目录绑定与执行隔离技术方案](../architecture/09-Workspace-Directory-and-Execution-Isolation.md)
- 相关文档：[平台架构](../architecture/02-Platform-Architecture.md) · [技术架构](../architecture/03-Technical-Architecture.md) · [目录架构](../architecture/04-Project-Structure.md) · [Platform Core 结构](../architecture/05-Platform-Core-Structure.md)

# Platform Core 目录架构设计

> 2026-12-15 · 详细设计提案 R2 · 适用 `packages/platform-core` · TypeScript · Desktop MVP 与后续 Web 服务端共用
>
> [平台架构](./02-Platform-Architecture.md) · [技术架构](./03-Technical-Architecture.md) · [工作区目录](./04-Project-Structure.md) · [产品需求](../product/01-Product-Requirements.md) · [业务流程与概念](../product/06-Business-Flows-and-Concepts.md) · [产品模块与页面](../product/07-Product-Modules-and-Features.md)

> **目标态与现状**　§2 的「推荐目录树」是模块归属指南，不是文件清单；实际文件名以代码为准。`kernel/` 已落地（[errors.ts](../../packages/platform-core/src/kernel/errors.ts)），领域层不再导入 `application/`；`application/` 下的 `claim-execution.ts`、`ingest-runtime-fact.ts`、`consume-approval.ts`、`finalize-delivery.ts` 等规划名已按职责重排（领取/租约见 `execution/lease.ts`，证据接入见 `execution/evidence-ingestion.ts`，审批见 `application/approvals.ts`，交付与票据的应用入口见 `application/delivery-operations.ts`、`application/artifact-tickets.ts`，领域规则与仓储端口仍在 `delivery/`），见 [AR-T07、AR-T08、AR-T12](../features/arch-refactor/03-Refactor-Plan.md)。

`platform-core` 采用轻量级领域驱动设计（DDD）。十个业务领域直接放在 `src/` 下，领域维护各自的规则与数据访问接口，`application/` 协调完整业务流程，`kernel/` 提供共享基础类型。仓储文件统一使用 **`-repo.ts`** 后缀，例如 `catalog/catalog-repo.ts`。

本文细化 [03 §4.1](./03-Technical-Architecture.md) 和 [04 §5.1](./04-Project-Structure.md) 的原方案。规划核心包时，内部路径与导出入口按本文执行，工作区划分、进程边界和业务状态仍沿用 02–04。[现有入口](../../packages/platform-core/src/index.ts)已装配启动状态查询。以下业务目录与示例按工作包逐步接入。

## 1. 设计选择

| 设计问题 | 本方案 | 对开发的影响 |
|---|---|---|
| 如何定位业务规则 | 去掉 `modules/`，按业务领域平铺 | 查 Agent 发布条件直接进入 `agents/`，查取消条件进入 `execution/` |
| 如何组织跨领域操作 | 原 `use-cases/` 调整为 `application/`，按动作命名文件 | 提交任务、取消任务各有一个入口，便于核对鉴权、事务和失败路径 |
| 如何隔离数据库与文件实现 | 各领域就近声明 Repo 接口，`dependencies.ts` 汇总对外类型并定义跨领域依赖 | 原 `ports/` 的职责有明确归属，SQLite 和后续 PostgreSQL 通过同一接口接入 |
| 哪些代码可以共享 | 恢复 `kernel/`，只放多个领域语义一致的基础规则 | 可共享版本判断和错误结构，任务状态、审批规则留在所属领域 |
| 何时增加层级 | 先用文件表达职责，出现独立变化的子领域再分目录 | 简单领域无需预建 `domain/`、`commands/`、`queries/` 和空服务类 |

采用这种组织方式后，仓储接口随业务规则一起维护。跨领域协调集中到应用层，核心包对外只有根入口和 `/dependencies` 两个入口。具体存储、进程通信和引擎调用继续由外部包实现。

### 1.1 数据契约与领域模型的边界

[公共契约](../../packages/contracts/src/public/index.ts)定义传输数据。[当前状态查询](../../packages/platform-core/src/application/get-status.ts)通过 `import type` 复用 `PlatformStatus`，无须在领域包重复定义返回类型。对含授权和状态裁决的业务，按以下顺序组织。

1. Host 解析 IPC 或 HTTP 结构，取得经校验的输入和独立的可信主体。禁止从表单或 DTO 认定权限。
2. `application/` 接收业务输入，复核当前范围、幂等和并发前置条件。领域根据可信事实裁决状态。解析成功只证明输入结构可用。
3. 各领域声明 `*-repo.ts` 接口。`storage` 实现将物理列映射为业务值，应用层按角色选取公开字段。例如 `credential_ref` 不能进入成员资料。
4. Host 校验可见输出，再编码为公共响应。领域失败由适配层映射到 `ApiError`，公共 DTO 不携带 SQL、原始异常或进程句柄。

`kernel/` 放稳定的领域概念。跨边界复用的字段约束放在契约包内。协议版本与数据映射示例见 [08 §10–11](./08-Schema-and-Contracts-Architecture.md)。

## 2. 推荐目录树

下图列出 MVP 的领域边界和代表文件。首期按完整业务路径逐步建文件，测试与对应实现放在一起。除特别标注外，后文的相对路径均从 `packages/platform-core/src/` 开始。

```text
packages/platform-core/
├── package.json                         @mofang/platform-core
├── tsconfig.json
├── README.md                            包职责、调用方式与测试入口
└── src/
    ├── index.ts                         对外提供 createPlatform 和公共类型
    ├── dependencies.ts                  共享依赖接口、事务上下文与 Repo 类型导出
    ├── kernel/                          共享内核
    │   ├── errors.ts                    业务错误结构与安全提示
    │   ├── revision.ts                  预期版本检查与并发冲突
    │   ├── pagination.ts                共用的分页参数与结果类型
    │   └── index.ts
    ├── application/                     应用服务与跨领域流程
    │   ├── publish-agent.ts
    │   ├── submit-task.ts
    │   ├── submit-task.test.ts
    │   ├── get-task-detail.ts
    │   ├── cancel-task.ts
    │   ├── claim-execution.ts
    │   ├── ingest-runtime-fact.ts
    │   ├── decide-approval.ts
    │   ├── consume-approval.ts
    │   ├── finalize-delivery.ts
    │   ├── retry-delivery.ts
    │   ├── review-execution.ts
    │   └── index.ts                     装配应用操作
    ├── identity/                        身份与资源授权
    │   ├── user.ts
    │   ├── role.ts
    │   ├── permission-policy.ts
    │   ├── identity-service.ts
    │   ├── identity-repo.ts
    │   └── index.ts
    ├── workspaces/                      空间与输入引用
    │   ├── workspace.ts
    │   ├── input-ref.ts
    │   ├── workspace-service.ts
    │   ├── workspace-repo.ts
    │   └── index.ts
    ├── agents/                          Agent、发布版本和平台会话
    │   ├── agent.ts
    │   ├── agent-version.ts
    │   ├── agent-policy.ts
    │   ├── agent-service.ts
    │   ├── agent-repo.ts
    │   ├── session.ts
    │   ├── session-repo.ts
    │   └── index.ts
    ├── catalog/                         配置与能力目录
    │   ├── runtime-profile.ts
    │   ├── model-ref.ts
    │   ├── capability.ts
    │   ├── tool.ts
    │   ├── skill.ts
    │   ├── catalog-service.ts
    │   ├── catalog-repo.ts
    │   └── index.ts
    ├── tasks/                           任务目标、受理与结果
    │   ├── task.ts
    │   ├── task-policy.ts
    │   ├── task-service.ts
    │   ├── task-repo.ts
    │   └── index.ts
    ├── execution/                       执行、调度与状态裁决
    │   ├── execution.ts
    │   ├── execution-spec.ts
    │   ├── execution-service.ts
    │   ├── execution-repo.ts
    │   ├── state-machine.ts
    │   ├── state-machine.test.ts
    │   ├── scheduler.ts
    │   ├── lease.ts
    │   ├── cancellation-policy.ts
    │   ├── recovery-policy.ts
    │   └── index.ts
    ├── governance/                      策略、审批与操作效果
    │   ├── approval.ts
    │   ├── approval-service.ts
    │   ├── approval-repo.ts
    │   ├── policy-engine.ts
    │   ├── policy-snapshot.ts
    │   └── index.ts
    ├── events/                          会话事件与时间线
    │   ├── event.ts
    │   ├── event-cursor.ts
    │   ├── event-service.ts
    │   ├── event-repo.ts
    │   └── index.ts
    ├── delivery/                        交付清单、成果和重传
    │   ├── artifact.ts
    │   ├── delivery-spec.ts
    │   ├── delivery-validator.ts
    │   ├── delivery-service.ts
    │   ├── delivery-repo.ts
    │   └── index.ts
    └── operations/                      核查、审计与保留策略
        ├── audit.ts
        ├── review.ts
        ├── retention-policy.ts
        ├── operations-service.ts
        ├── operations-repo.ts
        └── index.ts
```

## 3. 领域职责与文件命名

### 3.1 按业务问题定位领域

每类业务记录由一个领域维护。领域负责判断合法变化，应用层协调同一事务内的多项变化。产品页面与领域是多对多关系，页面编号沿用产品文档 07。

| 业务问题 | 负责目录 | 关键边界 | 主要页面 |
|---|---|---|---|
| 当前用户可以访问什么 | `identity/` | 账号、角色、资源范围、撤权版本。实际操作还需策略判断 | P01、P14 |
| 此次提交可以引用哪些文件 | `workspaces/` | 管理空间归属、输入引用、摘要和有效期。执行目录由 Worker 隔离 | P02–P04 |
| 哪个发布版本和会话属于本次任务 | `agents/` | 维护草稿、不可变版本、平台会话及原生绑定历史 | P09–P11、P05 |
| 哪些能力可以绑定 | `catalog/` | 维护运行配置、模型引用、能力与包版本。实际探测由 Runtime 执行 | P12、P13 |
| 用户提交了什么，最后拿到了什么 | `tasks/` | 请求去重、目标、用户结果及任务投影。结果依据执行与交付事实更新 | P03–P05 |
| 一次执行能否启动、取消或确认终止 | `execution/` | 状态机、名额、命令、租约、超时与恢复判断 | P05、P16 |
| 具体操作是否需要确认，批准能否消费 | `governance/` | 策略快照、指定审批人、单次消费与效果核查 | P07 |
| 断线后从何处恢复时间线 | `events/` | 来源去重、会话内顺序和回放缺口。SSE 与 IPC 由宿主实现 | P06 |
| 必交文件是否合格，能否重传 | `delivery/` | 逐项验收、交付尝试、来源和可用性。物理读写由存储包实现 | P08 |
| 谁进行了核查，哪些数据允许清理 | `operations/` | 保留审计、核查依据与清理策略。执行终态由 `execution/` 裁决 | P15、P16 |

### 3.2 仓储文件统一用 `repo`

文件使用小写连字符命名。仓储接口文件采用 `<对象>-repo.ts`。建议接口名同步使用 `<对象>Repo`，变量名使用 `<对象>Repo` 的小驼峰写法。具体驱动的实现文件在名称前加驱动标识。

| 核心包接口文件 | TypeScript 接口 | 注入变量 | 存储包实现文件示例 |
|---|---|---|---|
| `catalog/catalog-repo.ts` | `CatalogRepo` | `catalogRepo` | `sqlite-catalog-repo.ts` |
| `agents/agent-repo.ts` | `AgentRepo` | `agentRepo` | `sqlite-agent-repo.ts` |
| `agents/session-repo.ts` | `SessionRepo` | `sessionRepo` | `sqlite-session-repo.ts` |
| `tasks/task-repo.ts` | `TaskRepo` | `taskRepo` | `sqlite-task-repo.ts` |
| `execution/execution-repo.ts` | `ExecutionRepo` | `executionRepo` | `sqlite-execution-repo.ts` |
| `delivery/delivery-repo.ts` | `DeliveryRepo` | `deliveryRepo` | `sqlite-delivery-repo.ts` |

Repo 接口声明领域需要的读写能力。存储包负责 SQL、行映射、事务实现和迁移。新增驱动沿用相同的命名规则及行为测试。测试文件与目标文件同名并加 `.test`，例如 `sqlite-catalog-repo.test.ts`。

### 3.3 其他文件的职责

| 文件形式 | 何时使用 | 示例 |
|---|---|---|
| `<对象>.ts` | 定义对象、状态和自身行为 | `tasks/task.ts` |
| `<对象>-service.ts` | 协调同一个领域内的操作 | `agents/agent-service.ts` |
| `<主题>-policy.ts` | 判断当前条件是否允许某项业务动作 | `execution/cancellation-policy.ts` |
| `<主题>-validator.ts` | 按约定校验输入或成果并列出原因 | `delivery/delivery-validator.ts` |
| `<主题>-spec.ts`、`<主题>-snapshot.ts` | 固定执行条件、交付要求或历史决策依据 | `execution/execution-spec.ts`、`governance/policy-snapshot.ts` |
| `application/<动词>-<对象>.ts` | 表达一次完整操作，包括涉及多个领域的查询 | `application/get-task-detail.ts` |
| `index.ts` | 选择性导出调用方需要的公开能力 | `agents/index.ts` |

同一领域内部直接导入实现文件，跨领域由应用层通过各领域的 `index.ts` 协调。领域的 `index.ts` 只服务包内调用者。简单规则可以直接写在对象文件中，出现独立职责后再拆出策略或服务文件。

状态与规则相关的纯领域模块（不打开数据库，由应用层编排调用并把结果交给仓储持久化）：

| 模块 | 职责 |
|---|---|
| `execution/command-phase.ts` | Command 阶段取值、解析校验与 Execution → start 命令阶段映射 |
| `execution/evidence-transition.ts` | Worker 运行报告到 Execution 迁移、结果通知与证据载荷的纯映射 |
| `execution/lease-policy.ts` | 租约续期与释放资格纯谓词 |
| `governance/approval-policy.ts` | 审批预检授权与判定、提交守卫及终态迁移计划纯函数 |
| `delivery/delivery-policy.ts` | 文件名与媒体类型、重试资格、交付核验计划、来源选择与交付摘要投影纯规则 |
| `tasks/turn-transition.ts` | Turn / Retry 受理计划工厂、`planInitialTaskPlan` / `initialUserMessageContent` 初始 Task 聚合计划与助手消息写入规则 |

## 4. 依赖方向与公共入口

```mermaid
flowchart TB
    H[apps/platform-host] -->|创建平台| Root[根入口 index.ts]
    H -->|装配具体实现| S[packages/storage]
    Root --> App[application 应用流程]
    App --> D[十个业务领域的公开入口]
    App -->|使用注入的依赖| Dep[dependencies.ts]
    S -.->|仅导入接口类型| Dep
    Dep -.->|汇总类型| Repo[各领域的 Repo 接口]
    D --> Repo
    D --> K[kernel 共享内核]
    App --> K
```

实线表示调用或使用，虚线表示类型依赖。`apps/platform-host` 负责创建平台实例，给业务核心注入存储、时钟和文件能力。Renderer、React 页面和 Worker 通过各自的通信契约访问平台。

### 4.1 `kernel/` 的共享范围

一个概念在多个领域具有相同含义、遵守相同规则且不依赖具体领域时，才提取到 `kernel/`。例如，Agent 发布和审批决定都需要检测预期修订号，可共享 `revision.ts`。两者对冲突的业务处理仍由各自领域负责。

`kernel/` 不反向依赖应用层、具体领域或存储实现。API 消息结构放在 `packages/contracts`，数据库驱动放在 `packages/storage`，引擎适配和执行目录操作放在 `packages/runtime`。只在一个领域出现的校验函数就近维护。

### 4.2 `dependencies.ts` 的职责

`dependencies.ts` 汇总各领域允许外部实现的接口类型，并声明 `UnitOfWork`、`FileStore`、`Clock`、`IdGenerator` 等跨领域依赖。领域内部直接引用本领域的 Repo 类型，不经过汇总入口反向导入，也不反向再导出 `application/` 的类型；`dependencies.ts` 不引用应用层文件。应用操作与领域服务函数只接收实际需要的能力：领域函数里的 `tx` 参数按实际用到的 `tx.<repo>` 声明窄结构类型（引用具体 Repo 接口而非 `Pick<LocalTransaction, ...>`），由调用方把完整事务上下文传进来。跨领域运行时依赖保持单向（例如 `execution → tasks`，`tasks/` 由 `platform-core/tasks-no-execution-import` 禁止导入 `execution/`）；包内文件级依赖（含类型导入）不得成环，由 `platform-core/no-file-cycle` 强制检查。

以读取固定版本的运行配置为例，`catalog/catalog-repo.ts` 定义查询接口。

```ts
import type { RuntimeProfile } from './runtime-profile'

export interface CatalogRepo {
  findProfileByVersion(
    profileId: string,
    version: number,
  ): Promise<RuntimeProfile | null>
}
```

`dependencies.ts` 选择性导出接口及实现所需的关联类型。以下只展示部分导出。

```ts
export type { CatalogRepo } from './catalog/catalog-repo'
export type { RuntimeProfile } from './catalog/runtime-profile'
export type { TaskRepo } from './tasks/task-repo'
export type { ExecutionRepo } from './execution/execution-repo'
export type { DeliveryRepo } from './delivery/delivery-repo'
```

存储包的 `sqlite-catalog-repo.ts` 通过 `import type` 获取 `CatalogRepo`，在驱动内部完成参数绑定、记录读取和领域类型映射。应用层通过注入的 `catalogRepo` 查找固定版本，配置缺失时返回可诊断的错误，禁止自动切换到最新版本。

### 4.3 两个对外入口

| 包入口 | 调用方 | 职责 |
|---|---|---|
| `@mofang/platform-core` | `apps/platform-host` | 通过 `createPlatform` 创建业务 API，调用已装配的应用操作 |
| `@mofang/platform-core/dependencies` | `apps/platform-host`、`packages/storage` | 引入依赖接口和实现所需类型，支持替换存储及测试替身 |

以下为宿主调用示意。`actor` 来自已经认证的会话。`unitOfWork` 负责为同一受理事务提供一致的仓储上下文。

```ts
import { createPlatform } from '@mofang/platform-core'
import type { PlatformDependencies } from '@mofang/platform-core/dependencies'

const dependencies: PlatformDependencies = {
  unitOfWork: storage.unitOfWork,
  fileStore,
  clock,
  idGenerator,
}

const platform = createPlatform(dependencies)
const receipt = await platform.tasks.submit(actor, input, idempotencyKey)
```

通过 `package.json` 的 `exports` 限定 `.` 和 `./dependencies`。`application/`、`kernel/` 和领域目录保持包内可见。若依赖接口增长到需要单独维护事务、文件和环境能力，可将 `dependencies.ts` 拆为 `dependencies/index.ts` 及相应文件，保留已有导入路径。

## 5. 用业务流程验证目录划分

下表对应[平台架构 §5–10](./02-Platform-Architecture.md)和[业务流程 §3–9](../product/06-Business-Flows-and-Concepts.md)。查问题时先找应用入口，再按业务事实定位负责领域。

| 应用入口 | 参与领域与关键动作 | 验证条件 |
|---|---|---|
| `application/publish-agent.ts` | `identity` 核对发布权，`catalog` 解析可用配置，`agents` 固定版本，`delivery` 校验清单 | 草稿允许缺项，发布时必须通过校验。并发发布不得覆盖新版本 |
| `application/submit-task.ts` | 同一事务写入 Task、Session、首轮、消息、Execution、快照、首事件及启动意图 | 同键同内容返回原记录，部分写入失败时无可领取命令 |
| 原任务续聊应用服务 | 按权限、预期上一轮和是否结案校验，原子追加消息、轮次、执行快照和命令 | 重复意图查回原轮。当前轮绑定停止、隔离和调度。按原执行更新历史交付 |
| `application/claim-execution.ts` | `execution` 联合检查系统、空间、引擎名额以及取消标记，取得租约与代际 | 两个 Worker 竞争最后名额时只允许一次领取 |
| `application/cancel-task.ts` | `execution/cancellation-policy.ts` 判断作废或中断，`governance` 使未消费授权失效，`tasks` 更新用户视图 | 已受理中断仍需等待实际停止证据，结果未知时进入核查 |
| `application/decide-approval.ts`、`application/consume-approval.ts` | 分别记录决定和消费。`identity` 核对真实主体，`governance` 在执行前复核当前授权、参数、目标和期限 | 高风险操作禁止自批，批准后撤权阻止消费，重复回调不产生第二次效果 |
| `application/ingest-runtime-fact.ts` | `events` 去重和分配会话序号，`execution/state-machine.ts` 裁决执行状态，`tasks` 更新投影 | 连接断开不等于执行结束，引擎正常结束后仍需核验交付 |
| `application/finalize-delivery.ts`、`application/retry-delivery.ts` | `delivery` 逐项匹配清单，核对源文件及存储结果，`tasks` 汇总交付结果 | 必交缺失不可重传。仅传输失败且源文件可核验时允许重传，不新增执行 |
| `application/review-execution.ts` | `operations` 留存核查人、依据与结论，`execution` 依据可信事实迁移 | 证据不足时保留待确认，人工核查不能跳过交付校验 |

**两份 CSV 合并后上传失败。** `execution/` 保留引擎正常结束以及交付阶段失败的事实。`delivery/` 记录 `summary.csv` 的封存来源、摘要与失败尝试。用户重试时，`application/retry-delivery.ts` 核对权限并创建独立交付尝试，在数据库短事务之外传输文件。核验通过后再提交正式文件记录、任务结果和事件。`tasks/` 显示已交付，原执行的历史结果仍可追踪。

## 6. 扩展与实现检查

| 变化 | 建议做法 | 保持稳定的部分 |
|---|---|---|
| 单个领域出现多个独立职责 | 例如把 `execution/` 中的调度与恢复分别收进 `scheduling/` 和 `recovery/` | 领域 `index.ts` 提供的业务操作 |
| 应用流程数量增长 | 先给变化频繁的主题增加 `application/<主题>/`，其余操作维持平铺 | `createPlatform` 对宿主暴露的方法 |
| Desktop 扩展到 Web | 宿主接入 HTTP 与 SSE，复用同一应用流程。具体存储可替换为团队服务的实现 | 业务规则、权限、仓储接口和交付判断 |
| 新增 Runtime | 在 `packages/runtime` 增加适配器及样本，由 Worker 注册工厂 | 平台接收的规范事实和核心执行状态机 |
| V1.1 多 Agent 协作 | 按立项范围增加 `orchestration/` 等领域。编排通过既有受理和治理能力创建子任务 | 任务幂等、授权、名额和成果来源 |

建仓时先用一个文件任务验证包边界，再扩展其他操作。建议将以下检查加入[程序目录架构 §8](./04-Project-Structure.md)的工作区验证流程。

- **路径与导出**　领域就近平铺，仓储接口及实现统一用 `-repo.ts`，跨包调用只走两个公开入口。
- **依赖方向**　禁止核心引入 Electron、React、具体数据库驱动和引擎 SDK。检查领域反向依赖应用层、跨领域私有路径和循环导入。
- **单元与事务**　领域规则使用可控时间和输入测试。应用流程用真实存储验证事务回滚、并发领取、重复提交与授权消费。
- **联合验收**　按[架构评审 J01–J08](./01-Architecture-Review.md)及[产品测试方案](../product/05-Test-and-Acceptance.md)核对跨账号、撤权、并发取消、回执未知与文件重传。上述检查为计划，执行结果另行记录。

# 架构重构计划

> 2026-12-19 · 计划稿 R1 · 基线 `45f9552` 加当日工作区 · [总览](./README.md) · [架构审核](./01-Architecture-Audit.md) · [代码批注](./02-Code-Annotations.md)

本计划把[架构审核](./01-Architecture-Audit.md)得出的优化点拆成 AR-T01 至 AR-T15 共 15 个任务，分三个阶段。问题与证据见审核文档，这里只写改什么、怎么验收、有什么风险。

## 1. 范围与原则

- **范围**：只做结构与工具的重整，不新增产品功能。唯一的例外是 AR-T04，它修复四处已经确证的行为不一致。
- **不新增包**：遵守 [ADR-0004](../../ADR/ADR-0004-Infrastructure-Assessment-and-Application-Modules.md) 的决策，不新建通用基础设施包，不抽取通用调度器或状态机框架。所有新模块都落在现有包内，其中 `kernel/`、`compose.ts`、`storage/files/`、`adapters/contract.ts` 都是[目录设计](../../architecture/04-Project-Structure.md)早已规划的位置。
- **不自建 RPC 框架**：遵守 [ADR-0001](../../ADR/ADR-0001-Public-API-Contracts-and-Multi-Transport.md)。传输统一只是在宿主内用一张静态的处理器表同时驱动桌面分发与 HTTP 路由，契约包本身仍然不注册路由，也不扩大页面权限：桥接白名单 `desktopOperations` 保持显式声明。
- **行为不变**：除 AR-T04 外，每个任务都以现有集成测试全部通过为前提；需要改测试时，先证明改前改后断言等价。
- **与版本计划错开**：AR-T08 与 v0.2.1.1 的执行工作区、串行调度（其 T04、T07）改同一批文件，必须一先一后。
- **完成纪律**：每个任务完成后在 §2 更新状态，并在本文末尾的实施记录里写下实际运行的检查与结果。

## 2. 任务索引

| 编号 | 阶段 | 任务 | 直接前置 | 状态 |
|---|---|---|---|---|
| AR-T01 | 0 | CI 与检查门禁 | 无 | 已实施，流水线运行记录见合并请求 #1 |
| AR-T02 | 0 | 扩展边界检查 | 无 | 已实施 |
| AR-T03 | 0 | ESLint 与编译选项补齐 | 无 | 已实施 |
| AR-T04 | 0 | 修复四处已确证的不一致 | 无 | 已实施，分支 `build/arch-refactor-t04` |
| AR-T05 | 0 | 冒烟代码移出生产入口 | 无 | 已实施，分支 `build/arch-refactor-t05` |
| AR-T06 | 0 | 迁移命名与构建残留 | 无 | 已实施，分支 `build/arch-refactor-t06` |
| AR-T07 | 1 | 抽出 kernel，消除领域层对应用层的反向依赖 | AR-T02 | 已实施，分支 `build/arch-refactor-t07` |
| AR-T08 | 1 | 拆分 TasksRepo，状态迁移推导回到 platform-core | AR-T02、AR-T07 | 已实施，分支 `build/arch-refactor-t08` |
| AR-T09 | 1 | 统一传输注册 | AR-T02 | 已实施，分支 `build/arch-refactor-t09` |
| AR-T10 | 1 | 组合根与文件存储 | AR-T05 | 已实施，分支 `build/arch-refactor-t10` |
| AR-T11 | 2 | 测试基础设施 | AR-T05、AR-T10 | 已实施，分支 `build/arch-refactor-t11` |
| AR-T12 | 2 | 拆分 execution-control | AR-T07、AR-T08 | 已实施，分支 `build/arch-refactor-t12` |
| AR-T13 | 2 | runtime：适配器公共基类与类型化 | AR-T04、AR-T02 | 已实施，分支 `build/arch-refactor-t13` |
| AR-T14 | 2 | 前端状态与重复逻辑 | AR-T02、AR-T04 | 已实施，分支 `build/arch-refactor-t14` |
| AR-T15 | 2 | 文档对齐 | AR-T05、AR-T06 | 已实施，分支 `build/arch-refactor-t15` |

腐化信号与任务的对应关系：

| 信号 | 任务 |
|---|---|
| S1 分层倒置 | AR-T07、AR-T08 |
| S2 装配与传输层 | AR-T09、AR-T10 |
| S3 巨型模块 | AR-T12、AR-T13 |
| S4 约束工具 | AR-T01、AR-T02、AR-T03 |
| S5 测试侵入生产 | AR-T05、AR-T11 |
| S6 真相源漂移 | AR-T04、AR-T09、AR-T14 |
| S7 文档脱节 | AR-T15 |

## 3. 依赖关系与执行顺序

```mermaid
flowchart LR
    T01[AR-T01 CI] --> T15[AR-T15 文档对齐]
    T02[AR-T02 边界检查] --> T07[AR-T07 kernel]
    T02 --> T08[AR-T08 拆仓储]
    T02 --> T09[AR-T09 传输注册]
    T02 --> T13[AR-T13 runtime]
    T02 --> T14[AR-T14 前端]
    T03[AR-T03 ESLint] --> T14
    T04[AR-T04 四处不一致] --> T13
    T04 --> T14
    T05[AR-T05 冒烟移出] --> T10[AR-T10 组合根]
    T05 --> T11[AR-T11 测试基础设施]
    T05 --> T15
    T06[AR-T06 迁移命名] --> T15
    T07 --> T08
    T07 --> T12[AR-T12 execution-control]
    T08 --> T12
    T10 --> T11
```

1. **第 1 波（可并行）**：AR-T01、AR-T02、AR-T03、AR-T04、AR-T05、AR-T06。它们互不依赖，都是小改动。
2. **第 2 波**：AR-T07、AR-T09、AR-T10、AR-T15。AR-T09 应在 v0.2.1.1 的 P5（本地 Web 目录路由）之前完成。
3. **第 3 波**：AR-T08、AR-T11。AR-T08 应在 v0.2.1.1 的 T04、T07 之前完成。
4. **第 4 波**：AR-T12、AR-T13、AR-T14。

阶段 0 与第 2 波的规模估计是几天到一周；第 3、4 波各在一到两周，其中 AR-T08 与 AR-T13 最大。

## 4. 阶段 0：止血与护栏

### AR-T01 CI 与检查门禁

- **问题**：仓库内没有 CI，`pnpm check` 全靠人工执行（审核 §4.1）。
- **改动**：
  1. 按仓库的托管平台增加流水线：Node 24.15、pnpm 10.14、`pnpm install --frozen-lockfile`，依次执行 `pnpm engines:check`、`pnpm lint`、`pnpm check:boundaries`、`pnpm typecheck`、`pnpm test`。
  2. `pnpm test:e2e:desktop` 单独作为一个作业，使用带桌面的运行环境。
  3. 把 `.workbuddy/`、`.workbuddy-ai/`、`.github/modernize/` 加入 `.gitignore`，它们目前都是未跟踪的本地残留。

实施中补充的三项，缺一则端到端作业或类型检查作业从第一天起就是红的：

  4. 新增 `.gitattributes`（`* text=auto eol=lf`）。Windows 构建机的 Git 默认把文本文件检成 CRLF，而 `engines:check` 按字节比较生成文件，会直接失败。仓库索引本来就是 LF，`.editorconfig` 也要求 LF，只是缺一条让检出遵循 LF 的规则。
  5. 更新桌面冒烟里过期的期望。`pnpm test:e2e:desktop` 在 `main` 上自 2026-12-17 起一直是红的，因为没有 CI 而无人发现。本次修到 CI 会执行的部分全部通过（共三处）；只在装有 Pi 的机器上执行的任务工作台冒烟仍有一处过期（`task-smoke.ts` 里的纯文本预览），它涉及的预览交互正是 v0.2.2 待实施工作要改的区域，留给该项工作或 AR-T05 一并处理。详见 §7 的实施记录。
  6. 布局冒烟不再假定屏幕放得下设计尺寸。GitHub 的 Windows 构建机屏幕只有 1024×768，系统把窗口限制到 1008×681，默认布局里两类断言随之失效：设计尺寸 1152×760 本身，以及依赖主画布最小宽度预算的栏宽上限（侧栏最多拉到 242，而不是 360）。现在按显示器可用区域决定是否核对设计尺寸；拖动与钳制的期望值取自分隔条 `aria-valuemax` 公开的实际上限，设计宽度下的期望值不变。
- **验收**：合并请求必须通过全部作业；在 CI 里故意引入一处边界违例，流水线应失败。
- **风险**：`better-sqlite3` 依赖预编译产物，CI 环境需与 `.npmrc` 的配置一致。

### AR-T02 扩展边界检查

- **问题**：检查器只看包级方向，只扫描 ts 与 tsx，不检查包内结构（审核 §4.3）。
- **改动**：在 `tooling/boundaries/check.mjs` 增加规则，并引入“基线豁免清单”：现有违例写进一个显式清单，只允许减少，不允许新增。
  1. `platform-core`：领域目录不得导入 `application/`；`kernel/` 不得导入领域或应用层。现有 14 处进入基线，由 AR-T07 清零。
  2. `storage`：对 `@mofang/platform-core/dependencies` 只允许类型导入。现有 1 处进入基线，由 AR-T08 清零。
  3. `react-app`：feature 之间只能经对方的 `index.ts` 导入；`ui/` 不得导入 `features/`。现有 14 处进入基线，由 AR-T14 清零。
  4. 扫描范围扩大到 `mjs` 与 `js`；`require()` 与 `createRequire` 纳入检查。
  5. 新增 `tests/unit/boundaries.test.mjs`，用临时目录里的最小样例覆盖每条规则的违规与合规两种情况。
- **验收**：`pnpm check:boundaries` 通过；新增违例失败且报错信息指明文件与规则；检查器单测通过。
- **风险**：规则 3 依赖 feature 入口的建立，可先只报错不入基线，等 AR-T14 建好入口后再启用。

### AR-T03 ESLint 与编译选项补齐

- **问题**：React 应用没有 hooks 规则（审核 §4.2）。
- **改动**：
  1. 安装 `eslint-plugin-react-hooks`，对 `packages/react-app/src` 与 `apps/desktop/src/renderer` 启用推荐配置。
  2. 把 `.js` 与 `.cjs` 纳入 lint 范围。
  3. 修复启用后暴露的问题。
  4. 可选：各 `tsconfig` 启用 `noUnusedLocals`、`noUnusedParameters`、`erasableSyntaxOnly`。最后一项能防止测试用类型剥离加载源码时遇到不可擦除的语法（审核 §5.3）。
- **验收**：`pnpm lint` 通过；故意写一处违反 hooks 规则的代码，lint 应失败。

### AR-T04 修复四处已确证的不一致

- **问题**：附件上限、审批截止时间、执行超时、Markdown 判定各有两个互相矛盾的来源（审核 §6.1）。
- **改动**：
  1. **附件上限进契约。** 把数量、单文件大小、总大小的上限定义为契约常量，platform-core 的默认值引用它，界面也引用它；或者经状态类操作把当前生效的上限下发给界面。同步更新 [v1 样本](../../../tests/fixtures/contracts/v1.json)。
  2. **执行超时进协议。** `start` 命令的计划带上超时时长（调度器里已经能取到 `profile.execution_timeout_ms`），两个适配器以协议值为准，删除固定的 `300_000`。
  3. **Markdown 判定与契约对齐。** `markdown-artifact.ts` 复用契约的判定函数，改为扩展名与媒体类型同时满足。
  4. **审批截止时间单一时钟。** 这一项涉及协议设计，需要评审后实施：宿主是唯一的权威时钟，截止时间随启动计划携带或由宿主下发；Worker 只保留一个明显更长的保底计时；Worker 侧的超时与拒绝要回报给宿主，进入时间线与审计；`resolveApproval` 的返回值不再被忽略，未送达时审计要如实记录。
- **验收**：四项各有回归测试，其中超时一项用假引擎验证“超时大于 5 分钟的发布版以 `TimedOut` 结束”；`pnpm check` 通过。
- **风险**：第 4 项改动 Worker 协议，两端需要一起发布；现有的两处 120 秒常量与对应测试要同步更新。

### AR-T05 冒烟代码移出生产入口

- **问题**：851 行冒烟代码随正式包发布，大部分开关没有按打包隔离（审核 §5.1）。
- **改动**：
  1. 把 `task-smoke.ts`、`workbench-smoke.ts`、`task-smoke-gateway.ts` 与 `main/index.ts` 内的四个检查函数迁到独立入口（例如 `apps/desktop/smoke/`），由 `apps/desktop/smoke.mjs` 单独构建与启动。
  2. 打包配置排除冒烟入口与替身 Worker；构建脚本不再把 `smoke-worker.ts` 作为生产产物。
  3. 所有 `--mofang-smoke*` 判定以 `!app.isPackaged` 为前置，放在读取用户数据目录之前。
  4. `processes.ts` 去掉 `fixtureOrigin`、`--smoke-no-dispatch` 与 `terminateHostForSmoke`，改为可注入的选项；`embedded.ts` 去掉对应的参数分支。
- **验收**：`dist/main/index.cjs` 与打包产物中检索不到 `mofang-smoke` 字符串；`pnpm test:e2e:desktop` 通过；打包版带冒烟参数启动时按普通启动处理。
- **风险**：冒烟覆盖了桌面主流程的很大一部分，迁移过程中不能丢用例；`main/index.ts:359-363` 那份硬编码的操作清单顺手改为从白名单推导。

### AR-T06 迁移命名与构建残留

- **问题**：`0012` 至 `0014` 使用 drizzle 随机名；构建产物里有孤儿迁移文件（审核 §6.1、§5.5）。
- **改动**：
  1. `0014_faulty_mandroid.sql` 已随 `45f9552` 提交。若尚未随安装包发布，可在发布前改成含责任模块的名字，同时修改迁移日志里的标签：drizzle 按日志条目的时间戳判断是否已执行，摘要取自 SQL 正文，与文件名无关。改名后必须在临时库验证首次建库与升级路径。若已发布则保留。
  2. `0012`、`0013` 已发布，按“已发布迁移不改”的约定保留。
  3. `db:generate` 的使用约定写进 [开发指南](../../../DEVELOPMENT.md)：生成时必须指定名字。
  4. 构建脚本复制迁移与资源前先清空目标目录，或按清单复制。
- **验收**：`dist` 与 `.resources` 下的迁移目录与源码目录一一对应；临时库上首次建库与逐级升级都通过。

## 5. 阶段 1：结构性重整

### AR-T07 抽出 kernel，消除领域层对应用层的反向依赖

- **问题**：14 处领域层导入应用层，错误类型被放在应用层充当内核（审核 §1.2 至 §1.5）。
- **改动**：
  1. 新建 `packages/platform-core/src/kernel/`，把 `PlatformError` 与 `PlatformFieldError` 移入 `errors.ts`；`application/platform-error.ts` 删除，调用方改从 kernel 导入。
  2. 在 `dependencies.ts` 定义一个唯一的基础依赖类型（事务、时钟、标识、摘要），`WorkspaceDependencies` 及各用例的依赖类型都从它派生，不再层层继承应用层的类型。
  3. 调度器改为依赖端口：在领域层声明一个绑定期望的探针接口，由应用层实现并注入；冷却判定基于端口返回的结果，不再对 `ModelAccessError` 做 `instanceof`。
  4. `forMember`、`ownedSpace`、`ownedTask` 等共享助手抽成一个模块，在组合根创建一次后注入各用例，删除 6 处重复实例化。
  5. `acceptStagedCommand` 的类型断言随之消失或收窄。
- **验收**：边界检查里“领域不得导入 application/”的基线清零；`pnpm check` 通过，行为不变。
- **风险**：改动面广但都是机械替换；与 v0.2.1.1 的领域模块新增错开即可。

### AR-T08 拆分 TasksRepo，状态迁移推导回到 platform-core

- **问题**：`TasksRepo` 33 个方法跨约 20 张表，`change()` 等方法在存储适配器里做领域推导（审核 §1.6 至 §1.9）。
- **改动**，按风险从低到高分步：
  1. 把 `createContextRepo` 移到独立文件。零风险，先做。
  2. 新建 `execution/transition.ts`：输入当前记录与迁移意图，输出“各表要写的字段、事件类型与载荷”。`canTransitionExecution` 的校验留在这里。
  3. 仓储的 `change()` 改为只执行上面算好的结果；`commandPhase` 映射、失败阶段默认值、任务结果与运行结局的推导一并移出。`markDeliveryDelivered`、`acceptTurn`、`acceptRetry`、`nextQueued` 里的规则同样移出。
  4. 按表归属拆仓储接口：执行（执行、命令、回执、租约、名额）、轮次（轮次、消息、会话）、事件、交付项、核查各自成接口，并入 `LocalTransaction`。
  5. 读侧的 DTO 拼装（`events()`、`deliveries()`、`sessionMessages()`、`timelineTurns()`）移回 platform-core 的视图模块，仓储只返回原始行。
  6. storage 对 `/dependencies` 的值导入清零。
- **验收**：边界检查里“storage 只允许类型导入”的基线清零；集成测试全部通过且断言不变；`TasksRepo` 只剩任务投影相关的方法。
- **风险**：这是本计划里最大的一个任务。24 个集成测试文件与几乎全部应用层代码都经 `tx.tasks` 读写，必须分步提交，每一步跑完整集成测试。务必在 v0.2.1.1 的 T04、T07 之前完成，否则两边会同时改同一批仓储接口。

### AR-T09 统一传输注册

- **问题**：新增一个操作要改 12 处以上；HTTP 样板有 6 份；位置参数充当特性开关；能力注册表无人消费（审核 §2.2 至 §2.7）。
- **改动**：
  1. 在 platform-host 新建一张静态的处理器表：每项声明操作、所需能力与处理函数，由组合根一次给出。桌面分发与 HTTP 路由都从这张表生成，HTTP 用一个通用工厂代替 6 个手写路由文件；各操作的 method、path、请求头映射仍留在契约里。
  2. 错误码到 HTTP 状态的映射改为 contracts 里的单张表，类型上要求穷举所有错误码；6 张局部表与各文件的 `sendError`、`requestIdOf`、`errorResponse` 删除。
  3. 分发器在调用处理函数之前检查表里声明的能力，用例内的事务复核保留。`operationCapabilities` 成为唯一来源，各用例里的字面量改为引用它或删除。
  4. `createDesktopDispatch` 与 `createHttpApp` 改为具名选项对象，去掉 `executionEnabled` 布尔。
  5. `PlatformClient`、`desktopOperations`、preload、渲染端适配器四份机械列表：保持桥接白名单显式声明，其余三份用类型约束与白名单保持一致。
  6. 两份错误兜底合并为一处；是否彻底删除取决于 AR-T11 的结论。
- **验收**：新增一个操作只需改契约、用例、处理器表三处；契约测试对桌面与 HTTP 跑同一组断言；`pnpm api:export` 的导出与启用的路由一致。
- **风险**：HTTP 路由目前只被测试使用，改动不会影响桌面；但要保证 OpenAPI 导出不回退。

### AR-T10 组合根与文件存储

- **问题**：组合根是一个无法测试的闭包；文件对象存储长在宿主应用里（审核 §2.1、§2.8、§2.9）。
- **改动**：
  1. 新建 `apps/platform-host/src/compose.ts`：接收数据根、迁移目录、Worker 连接与时钟等显式依赖，返回全部服务；不读 `process.argv`，不用 `__dirname`，不碰进程端口。`embedded.ts` 只负责子进程的接线与生命周期；启动顺序、定时器与优雅关停放进 `lifecycle/`。
  2. 文件对象存储（输入对象、暂存候选、成果文件、票据）迁到 `packages/storage/src/files/`，经 `@mofang/storage/files` 导出；端口接口定义在 platform-core。
  3. 宿主服务增加主动监督：Worker 异常退出后重建连接，不再等下一次调用。
  4. 构建脚本改为显式传入模式，不再按目录名判断。
- **验收**：`embedded.ts` 不含业务装配；测试不再导入 `apps/platform-host/src/` 下的库代码；`pnpm test:e2e:desktop` 通过。
- **风险**：迁移目录目前依赖打包时的相对位置，改成显式传入后要同步更新打包配置。

## 6. 阶段 2：随功能推进

### AR-T11 测试基础设施

- **问题**：15 份夹具复制、模块双载、测试直接导入应用源码（审核 §5.2 至 §5.4）。
- **改动**：
  1. 新建共享夹具 `tests/support/host-fixture.mjs`，内部复用 AR-T10 的 `compose.ts`；各集成测试改用它，删除各自的装配代码，修正 `approvals.test.mjs:50` 的恒真式。
  2. 统一测试的导入方式，一律经包入口导入构建产物，消除相对路径这条解析路线；删除两份 `registerHooks` 复制。完成后重新评估生产代码里的形状兜底。
  3. 迁移数量与表数量的硬编码改为从迁移日志与 schema 推导。
  4. 在[开发指南](../../../DEVELOPMENT.md)写明测试放置准则：单元、契约、集成的判定标准，工具类测试放哪里。
  5. `tests/fixtures/runtime/**` 在文档里更正为“可执行的引擎替身”，并让它与生产模块解耦。
- **验收**：在路径大小写与磁盘不一致的目录下运行 `pnpm test`，结果与规范路径下一致；集成测试里不再有重复的装配代码。
- **风险**：夹具的接口设计要覆盖现有 15 种用法，先收集各测试的差异点再动手。

### AR-T12 拆分 execution-control

- **问题**：703 行的闭包承担六类职责，待处理状态只在内存（审核 §3.2）。
- **改动**：
  1. 拆成三个模块：证据接入（接收、状态应用、进度记录）、工具审批（请求裁决、审批生命周期）、对账（tick、调度、检查、断连、关停）。
  2. 证据接入按消息的种类字段分派，不再对每条消息依次尝试最多 5 个 Schema。
  3. 待处理审批与已裁决的工具结果落库，宿主重启后重传的请求能取回原裁决，已放行请求的生命周期事件不再丢失。
  4. 审计里的角色改为真实活动角色，或明确标注为系统发起。
  5. 流式进度按时间窗口合并写入，并实测开启 WAL 与 `synchronous=NORMAL` 的效果；结论回写技术架构文档。
  6. 状态名字面量改用契约导出的分类函数；三处策略快照解析合并为一个加载函数。
- **验收**：现有集成测试全部通过；新增“宿主重启后重传工具请求取回原裁决”的测试；流式场景的写事务次数有可度量的下降。
- **风险**：这是执行语义的核心，任何一步都要有恢复类测试（`execution-recovery.test.mjs`）兜底。

### AR-T13 runtime：适配器公共基类与类型化

- **问题**：引擎中立逻辑在两个适配器里各一份，Pi 协议有三个 RPC 客户端；839 行 `.mjs` 零类型检查（审核 §3.3、§4.4、§6.3）。
- **改动**：
  1. 新建 `adapters/contract.ts`（目录设计 §5.3 已规划）：把运行生命周期、退出分类、进度缓冲上限、标准错误上限抽为共享实现，适配器只保留协议词汇、答案抽取与工具拦截。
  2. 4 个 `.mjs` 迁为 TypeScript，迁移期间开启 `checkJs`；RPC 客户端、环境变量清洗、可信路径检查各只保留一份。
  3. 适配器注册改由 Worker 的组合根注入（规划中的 `compose.ts`）；`runs` 与 `receipts` 增加淘汰；Worker 的依赖类型不再以 Pi 的类型为基底。
  4. 协议清理：起始计划不再携带 Worker 不读取的身份与授权元数据；删除没有读者的字段或补上读者；通道版本号要么有真实的协商，要么在文档里写明两端必须同版本发布。
  5. 把“新增第三个引擎要改哪些文件”写进[开发指南](../../../DEVELOPMENT.md)，目前至少涉及 15 个文件，含存储层的检查约束。
  6. 模型失败分类：要么让适配器产出分类所需的证据并接通冷却路径，要么删除这条不可达的管线。
- **验收**：`pnpm check` 通过；边界检查覆盖到原 `.mjs` 的位置；假引擎集成测试通过。
- **风险**：引擎协议代码只有替身可测，迁移时必须保持与替身的逐字段兼容。

### AR-T14 前端状态与重复逻辑

- **问题**：`state/` 缺失、缓存重置是白名单式的、命令流程手写 5 遍、界面重复推导服务端结论（审核 §6.2）。
- **改动**：
  1. 新建 `react-app/src/state/`：唯一的查询键工厂；带默认选项的查询客户端（写操作不重试）；通过上下文注入客户端与文件能力，替换 21 个文件里的手工透传。
  2. 缓存重置改为默认清空、按角色保留的封闭策略；切换角色时以身份版本为键重挂载工作台子树，同时停止订阅并清掉组件内状态。
  3. 新建统一的命令流程 Hook（幂等键、丢失响应先核对、结果未知状态），替换 5 份手写；为交付重传补上请求查询的支持。
  4. 失败阶段、执行状态、交付状态、错误码文案的标签各只保留一份，来自 contracts；界面的状态数组改用契约导出的分类函数。
  5. 为每个 feature 建立 `index.ts` 入口，解开任务详情与交付之间的环；`app.tsx` 拆出路由与角色切换编排；补全局错误边界。
  6. 角色矩阵改为从能力表派生，或经身份操作下发；测试断言两者一致。
- **验收**：边界检查里 feature 规则的基线清零；hooks 规则通过；单元测试覆盖缓存重置与命令流程。
- **风险与结论（2026-12-22 回写）**：切换角色时的重挂载会清空工作台子树内的组件状态，但账户级 `SessionProvider` 位于重挂载子树之外，输入草稿与未决意图得以保留；缓存封闭清理与能力矩阵一致性由 `tests/unit/admin-navigation.test.mjs` 覆盖，未决意图的恢复与按原幂等键核对由 `tests/unit/command-flow.test.mjs` 覆盖；重挂载后输入草稿的实际保留效果仅经类型检查，桌面端真实交互仍待 V22-T12 核对。

### AR-T15 文档对齐

- **问题**：架构文档多处仍以最初的工作包为现状，若干结论已被实现推翻（审核 §7）。
- **改动**：
  1. 架构文档 01 至 08 逐节标注“目标态”与“现状”，过时的现状描述按实际改写。
  2. 补一份 ADR 记录已经落地的偏离：同任务重跑、本地回环 HTTP、桌面端到端测试的实际位置。
  3. ADR-0004 同步到架构文档 09 的 R2。
  4. 修正与实现不符的说法：迁移命名、`tests/e2e/desktop/`、操作数量。技术架构与技术选型里列为“待验证”的 WAL、忙等待与检查点，按 AR-T12 的实测结论回写。
  5. 桌面目录结构与实际对齐（`forge.config.mjs`、`processes.ts`、`host-rpc.ts` 等文件名）。
- **验收**：所有相对链接可达；文中列出的命令可以执行；不再有“文档称已存在但代码里没有”的组件。

## 7. 实施记录

每个任务完成后在此追加：完成日期、实际改动的范围、实际运行的检查及结果、未验证项与剩余风险。

| 日期 | 任务 | 改动范围 | 运行的检查与结果 | 未验证项与风险 |
|---|---|---|---|---|
| 2026-12-19 | AR-T01 | 新增 [ci.yml](../../../.github/workflows/ci.yml)（检查与测试、桌面端到端两个作业，均用 Windows 构建机）与 [`.gitattributes`](../../../.gitattributes)；`.gitignore` 追加三项本地残留；[开发指南](../../../DEVELOPMENT.md)增加“持续集成”小节；更新 `apps/desktop/smoke.mjs` 与 `apps/desktop/src/main/workbench-smoke.ts` 里三处过期的冒烟期望（内置预置 Agent 的数量、抽屉内的 Tab 顺序、重启后的离线成果与预览）；布局冒烟改为按显示器可用区域决定是否核对设计尺寸，栏宽拖动与钳制的期望值取自分隔条的 `aria-valuemax`。 | 工作流文件经 PyYAML 与 yaml 两个解析器校验。本机按流水线顺序执行：`pnpm engines:check`、`pnpm lint`、`pnpm check:boundaries`、`pnpm typecheck` 通过；`pnpm test` 构建 9 个任务成功，单元 95、契约 64、集成 243 个用例全部通过。两项反向验证：放入越界导入后 `pnpm check:boundaries` 以 `Invalid dependency` 失败；改动生成文件后 `pnpm engines:check` 报生成文件已过期；两处复原后均恢复通过。`pnpm test:e2e:desktop` 在无 Pi 的环境下（与构建机一致）退出码为 0。首跑暴露屏幕尺寸问题后，本机模拟构建机的受限窗口（强制按 1008×681 创建）再跑一遍，退出码为 0；恢复正常尺寸后同样通过，设计尺寸 1152×760 与栏宽上限 360 仍被核对。 | 首次运行（合并请求 #1，运行 50378697712）：检查与测试作业约 4.5 分钟通过；桌面端到端作业的依赖安装、Electron 二进制下载、SQLite 预编译文件、隐藏窗口冒烟与系统凭据保护都正常，但失败于默认布局的尺寸断言（构建机屏幕只有 1024×768，见上文第 6 项），修复后重跑（运行 50381522199）两个作业均通过：检查与测试约 4.5 分钟，桌面端到端约 2 分钟，均在超时之内。构建机上没有 Pi，集成测试里需要真实 Pi 的 4 个用例按设计跳过（233 个中 229 个通过），任务工作台冒烟同样跳过。仓库为私有时，Windows 构建机按双倍计费。私有仓库在免费计划上没有分支保护，验收里的“合并请求必须通过全部作业”无法在平台上强制，只能靠流程约定。装有 Pi 的机器上 `pnpm test:e2e:desktop` 仍失败于 `task-smoke.ts:187`：它期待纯文本预览弹窗，而 Markdown 预览已改为渲染后的内容；这一段冒烟在 CI 上不会执行。合并后推送到 `main` 触发的运行（50382980279）因一处此前就存在的偶发误报失败：`tests/integration/codex-worker.test.mjs` 用裸的 `429` 断言没有泄漏原生错误，会误中随机十六进制 ID 或毫秒时间戳里的数字，观察到的十来次运行里出现过一次；已要求状态码两侧不是字母、数字或小数点。 |
| 2026-12-19 | AR-T02 | 重写 [check.mjs](../../../tooling/boundaries/check.mjs)：既有规则各自命名，报错带文件、行号、目标与规则编号；新增领域不导入应用层、`kernel/` 边界、存储对依赖入口只做类型导入三条包内规则，以及 feature 之间只经 `index.ts`、`ui/` 不导入 `features/` 两条前端规则；扫描范围扩到 JS 与 MJS，`export … from`、`import x = require()`、`require()`、`require.resolve()` 与 `createRequire` 纳入检查。新增 [baseline.json](../../../tooling/boundaries/baseline.json)（29 项：14、14、1）与 [tests/unit/boundaries.test.mjs](../../../tests/unit/boundaries.test.mjs)（42 个用例）。同步风格指南、目录设计与开发指南里的命令说明。 | `pnpm check:boundaries` 通过：扫描 223 个源文件（原 219），豁免 29 项基线。`pnpm check` 顺序的五步全部通过，其中单元测试 137 个（新增 42 个），契约 64、集成 243。单测覆盖每条规则的违规与合规、基线豁免与过期、类型导入单独成键、清单格式校验。反向验证四种情况均以退出码 1 失败并指明文件与规则：新增领域导入应用层、在 `.mjs` 里导入越界依赖、基线多出过期项、基线格式错误。 | 基线里的违例仍在代码中，由 AR-T07、AR-T08、AR-T14 清零。规则 3 采用基线方案：新的跨 feature 导入必须经 `index.ts`，目标 feature 还没有入口时要先建一个。`kernel/` 目前是空目录，对应规则只有单测覆盖。检查仍不覆盖 `src/` 之外的脚本与测试、路径别名和依赖环。 |
| 2026-12-19 | AR-T03 | 根 `package.json` 与锁文件加入 `eslint-plugin-react-hooks` 7.1.1；[eslint.config.mjs](../../../eslint.config.mjs) 对 `packages/react-app/src` 与 `apps/desktop/src/renderer` 启用推荐配置（16 条规则），并把 JS、JSX、CJS 纳入 lint 范围。修掉启用后暴露的六处问题：`use-workspaces` 不再把派生的选择写回 state；`admin-layout` 在渲染期间对照上一次的布局收起抽屉；`workbench-layout` 去掉计数器属性和对应的 Effect，改用 `useImperativeHandle` 暴露 `revealContext`，由 `app.tsx` 在事件处理函数里调用；`use-attachment-field` 改在 Effect 里更新 ref；`model-picker` 与 `use-tasks` 补齐依赖，后者用 `useCallback` 让 `setStream` 保持稳定以免重复订阅。[tsconfig.base.json](../../../tsconfig.base.json) 启用 `erasableSyntaxOnly`、`noUnusedLocals`、`noUnusedParameters`，`platform-core` 里 5 处参数属性改成显式字段。同步风格指南（编译选项、Hooks 写法、lint 覆盖）、技术选型与开发指南。 | `pnpm check` 顺序的五步全部通过，其中单元 137、契约 64、集成 243。`pnpm test:e2e:desktop` 在无 Pi 的环境下退出码为 0，重启后的离线预览走的正是新的 `revealContext` 路径。反向验证：条件调用 hook 的文件让 `pnpm lint` 以 `react-hooks/rules-of-hooks` 失败；加回一处参数属性让 `pnpm typecheck` 以 TS1294 失败。改写后的 `PlatformError` 源码可被 Node 按类型擦除直接加载，字段顺序不变；原文件会报 `ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX`。 | 启用前试跑 68 个文件只有这 6 处问题。管理页抽屉、模型选择器与附件上传不在无 Pi 的桌面冒烟覆盖范围内，这三处改动只经过 lint、类型检查和单元测试，建议在 Electron 里手动过一遍。hooks 规则只覆盖渲染进程的两个目录；JSX 可访问性、浮动 Promise 等专项规则仍未启用。 |
| 2026-12-19 | AR-T04 | 在分支 `build/arch-refactor-t04`（基于 `c8d08c9`，保留 `main` 上未提交的工作区改动）修复四处不一致。① 附件上限：在契约新增 `attachmentLimits`/`attachmentLimitsSchema` 并导出，platform-core 的 `defaultInputUploadLimits`、桌面 Main 的文件读取、平台宿主的输入对象存储、前端 `mergeInputRefs` 与 `prepareSubmission` 全部引用该常量；v1 样本新增 `attachmentLimits`。② 执行超时：`startPlanSchema` 增加 `execution_timeout_ms`，调度器从 `profile.execution_timeout_ms` 填入，Pi 与 Codex 适配器删去固定 `300_000` 改用协议值，测试注入的 `executionMs` 仍可覆盖。③ Markdown 判定：`markdown-artifact.ts` 复用契约的 `artifactPreviewKindFor`，扩展名与媒体类型必须同时满足。④ 审批时钟：宿主为唯一权威时钟，契约新增 `defaultApprovalDeadlineMs`、`approvalFallbackGraceMs` 与 start plan 的 `approval_deadline_ms`，Worker 的兜底计时改为计划截止时间加明显更长的宽限；Worker 侧超时/拒绝经新增的 `worker.tool_result` 回报，宿主写入时间线与审计；`resolveApproval` 返回值不再忽略，未送达时审计记为 `Undelivered`；两处 120 秒常量统一引用契约常量。同步更新契约样本、Worker 测试构建器与回归测试。 | `pnpm check` 顺序的五步（engines:check、lint、check:boundaries、typecheck、test）全部通过：构建 9 个任务成功，单元 140、契约 66、集成 246 个用例全部通过。四处均有回归测试：附件上限由 [tests/unit/attachment-limits.test.mjs](../../../tests/unit/attachment-limits.test.mjs) 验证常量单一来源与宿主拒绝；协议超时由契约测试与 Codex 平台测试（360 秒发布版进入 start plan）以及 Pi 假引擎测试（220 毫秒计划预算触发 `timeout`）覆盖；Markdown 判定由 `task-status.test.mjs` 覆盖同名异类与异名同类文件；Worker 侧拒绝回报由 `tool-execution.test.mjs` 验证时间线、审计且不再回送决策。过程中曾把上传 wire schema 上限从 32 收紧到 4，导致超限请求以 `MALFORMED_REQUEST` 失败而非结构化的 `INPUT_TOO_MANY`，已回退为宽松的传输上限并保留契约常量作为策略唯一来源。 | 第 4 项改动 Worker 协议，start plan 新增两个必填字段、新增 `worker.tool_result` 消息，两端必须一起发布。现有测试未覆盖真实 Pi/Codex 引擎下的长超时与审批跨时钟边界；假引擎的 360 秒断言只验证计划携带值并用 220 毫秒验证适配器消费计划值，未真实等待五分钟。桌面端到端测试 `pnpm test:e2e:desktop` 未在本任务重跑（无界面行为改动，且环境未安装 Pi）。附录中的 v0.1 样本已同步新增两个计划字段，保持可被当前内部 schema 解析。 |
| 2026-12-19 | AR-T05 | 在分支 `build/arch-refactor-t05`（基于 `40bc197`，保留 `main` 上未提交的工作区改动）把冒烟代码移出生产入口。① `task-smoke.ts`、`workbench-smoke.ts`、`task-smoke-gateway.ts` 与 `main/index.ts` 里的四个检查函数迁到 `apps/desktop/smoke/`（`index.ts` 冒烟入口、`checks.ts`、`task-smoke.ts`、`workbench-smoke.ts`、`task-smoke-gateway.ts`）；窗口创建与 IPC 注册抽到 `src/main/window.ts` 供正式入口与冒烟入口共用；`src/main/index.ts` 只保留本地档案、服务生命周期与错误对话框。② `smoke.mjs` 用 esbuild 单独构建 `dist/smoke/index.cjs` 与替身 Worker `dist/smoke/smoke-worker.cjs`；`tooling/build/embedded.mjs` 不再把 `smoke-worker.ts` 编进 `apps/worker/dist`；`forge.config.mjs` 的 `ignore` 排除 `/dist/smoke`；`smoke.mjs` 增加打包版核对（资源齐全、`app.asar`/Host/Worker 无 `mofang-smoke` 字符串、带冒烟参数启动按普通启动处理）。③ 所有 `--mofang-smoke*` 判定以 `!app.isPackaged` 为前置，冒烟档案在设置 `userData` 之前解析，打包版不识别任何冒烟开关。④ `processes.ts` 去掉 `fixtureOrigin`、`--smoke-no-dispatch` 与 `terminateHostForSmoke`，改为 `ServiceOptions`（`hostEnv`、`worker`、`onHostControl`）；`apps/platform-host/src/embedded.ts` 的 `--smoke-no-dispatch` 参数分支改为 `MOFANG_PLATFORM_DISPATCH=disabled` 环境选项；`checks.ts` 的越权窗口调用清单改为从 `desktopOperations`/`desktopFileOperations` 白名单推导。⑤ 恢复冒烟覆盖时同步更新过期期望：首轮与重启后的预览改为渲染后的 Markdown 弹窗；运行中续聊输入区的主按钮是「停止生成」而非禁用的提交按钮，提示文案为「AI 正在回答」；`StatusLabel` 的 `cn` 参数顺序调整，让成功/失败语义色不再被调用方的 `text-muted-foreground` 覆盖。 | `pnpm check` 顺序的五步全部通过：构建 9 个任务成功，单元 140、契约 66、集成 246 个用例全部通过。`pnpm test:e2e:desktop` 对应的构建与 `node apps/desktop/smoke.mjs`（本机装有 Pi，任务工作台流程实际执行）退出码 0，覆盖工作区、目录、任务受理与取消、Host 重启重连、重启保留、离线预览、工作台布局与恢复、任务工作台提交/排队/停止/续聊/附件/逐轮交付/紧凑抽屉及重启恢复。打包核对：`pnpm --filter @mofang/desktop package` 成功，`node apps/desktop/smoke.mjs apps/desktop/out/Mofang-win32-x64/Mofang.exe` 输出打包资源与无冒烟字符串核对通过、带冒烟参数启动按普通启动处理，退出码 0。产物核对：`apps/desktop/dist/main/index.cjs`、`apps/platform-host/dist/embedded.js`、`apps/worker/dist/embedded.js` 检索 `mofang-smoke`、`smoke-no-dispatch`、`terminateHostForSmoke`、`fixtureOrigin` 均为 0 处；`apps/worker/dist` 只剩 `embedded.js` 与 `package.json`。 | 本机环境带有 `ELECTRON_RUN_AS_NODE=1` 与 `NODE_OPTIONS`，冒烟需先清除这两个变量再运行；CI 的桌面作业不受影响。打包版核对只验证窗口在 2 秒内不退出，没有在打包版里走完整界面流程；打包版收到 `--mofang-smoke-profile` 时忽略该参数并使用普通 `userData`。无 Pi 的构建机上任务工作台冒烟仍按原设计跳过。`StatusLabel` 的颜色顺序修正会改变交付列表里状态文字的实际颜色（成功为绿色、失败为红色），只经冒烟断言与构建验证，未做人工视觉核对。 |
| 2026-12-20 | AR-T06 | 在分支 `build/arch-refactor-t06`（基于 `7c0e279`，保留 `main` 上未提交的工作区改动）处理迁移命名与构建残留。① `0014` 尚未随安装包发布（包版本仍为 `0.1.0`，仓库没有发布标签，v0.2.1.1 的发布门禁尚未实施），按计划改为含责任模块的名字：`0014_faulty_mandroid.sql` → `0014_workspace_directory.sql`，同步 `meta/_journal.json` 的 `tag`，快照与 SQL 正文不变；`0012`、`0013` 按“已发布迁移不改”保留随机名。② 在 [migration-workspace-directory.test.mjs](../../../tests/integration/migration-workspace-directory.test.mjs) 增加用例：用旧标签构造已应用全部 15 个迁移的临时库，再用新迁移目录打开，确认不会重复执行、迁移数仍为 15、既有数据与 `integrity_check` 正常；原有的首次建库与从 `0013` 升级用例保持不变。③ [tooling/build/embedded.mjs](../../../tooling/build/embedded.mjs) 复制 `vendor` 与 `migrations` 前先删除 `dist/vendor`、`dist/migrations`；[forge.config.mjs](../../../apps/desktop/forge.config.mjs) 的 `prePackage` 在复制前清空 `.resources/<name>`，避免改名或删除的迁移残留为孤儿文件。④ [开发指南](../../../DEVELOPMENT.md) 的命令表与“数据与资源”一节写明 `pnpm db:generate --name <模块>_<变更>` 必须指定含责任模块的名字；同步更新 [V211-T01 任务卡](../v0.2.1.1/tasks/01-contracts-and-migration.md) 中的迁移文件名说明。 | `pnpm db:generate --name workspace_directory` 退出码 0，输出 `No schema changes, nothing to migrate`。`pnpm build` 后 `apps/platform-host/dist/migrations` 与源码目录逐文件一致，原有孤儿 `0011_pink_rictor.sql` 已消失。`pnpm --filter @mofang/desktop package` 成功后，`apps/desktop/.resources/platform-host/migrations` 与 `apps/desktop/out/Mofang-win32-x64/resources/platform-host/migrations` 均与源码目录逐文件一致，原有孤儿 `0002_nervous_jack_murdock.sql` 已消失（三处 `diff -rq` 均返回 0）。定向运行 `node --test tests/integration/migration-workspace-directory.test.mjs tests/integration/local-storage.test.mjs tests/integration/bootstrap.test.mjs tests/integration/pi-catalog.test.mjs`：21 项通过。`pnpm check` 五步全部通过：构建 9 个任务成功，单元 140、契约 66、集成 247 个用例全部通过。 | 改名依据是“尚未随安装包发布”的判断（无发布标签、包版本 `0.1.0`、发布门禁未实施）；若仓库外已有用旧标签建库的测试安装，已由新增用例验证仍可正常打开。`0012`、`0013` 仍为随机名，按已发布迁移不改的约定保留。构建清理只覆盖迁移与 `vendor`、`.resources` 两处复制目标，其他 `dist` 产物仍由构建工具覆盖写入。 |
| 2026-12-20 | AR-T07 | 在分支 `build/arch-refactor-t07`（基于 `8672726`，保留 `main` 上未提交的工作区改动）抽出 kernel 并消除领域层对应用层的反向依赖。① 新建 [kernel/errors.ts](../../../packages/platform-core/src/kernel/errors.ts) 与 `kernel/index.ts`，把 `PlatformError` 与 `PlatformFieldError` 从 `application/platform-error.ts` 移入并删除旧文件，全部调用方改从 kernel 导入。② [dependencies.ts](../../../packages/platform-core/src/dependencies.ts) 新增唯一基础依赖类型 `ServiceDependencies`（事务、时钟、标识、摘要）；`WorkspaceDependencies`、各应用用例依赖、`createPiCatalog`、`createLocalIdentity`、`createResultDelivery`、内置预设与调度器/执行控制依赖均从它派生，领域不再继承应用层类型；`embedded.ts` 的本地身份装配补齐 `hash`。③ 调度器改为依赖领域端口 [execution/binding-port.ts](../../../packages/platform-core/src/execution/binding-port.ts) 的 `PinnedBindingProbe`：`pi-catalog.ts` 的绑定期望探针返回结构化结果（`ok` / `error` / 冷却 `wait`），冷却判定由应用层计算，调度器不再对 `ModelAccessError` 做 `instanceof`。④ 新增 [application/member-access.ts](../../../packages/platform-core/src/application/member-access.ts)，集中 `forMember`、`ownedSpace`、`ownedTask`、`ownedWorkspace`；`createTaskOperations` 创建一次并注入 5 个子用例，`createTaskAcceptance` 只实例化 1 次（原 6 次），工作空间、输入上传、模型目录与运行时诊断复用同一助手。⑤ `acceptStagedCommand` 改用 `MemberAccess['forMember']` 并内联两次事务调用，删除类型断言与条件类型桥接。⑥ [baseline.json](../../../tooling/boundaries/baseline.json) 删除 `platform-core/domain-to-application` 全部 14 项。 | `pnpm check` 五步全部通过：`engines:check`、`lint`、`check:boundaries`、`typecheck`、`test`；边界检查扫描 224 个源文件、豁免 15 项（原 29 项，`platform-core/domain-to-application` 已清零）；构建 9 个任务成功，单元 140、契约 66、集成 247 个用例全部通过。 | 仅做结构与类型重整，行为不变；`PiCatalog` 的绑定期望探针返回值由 `Promise<verify>` 改为结构化结果，`resolveBinding` / `recheckPinnedBinding` 仍抛出原错误类型以保持现有断言；未重跑桌面冒烟与打包核对（无界面与构建产物变化）。 |
| 2026-12-20 | AR-T08 | 在分支 `build/arch-refactor-t08`（基于 AR-T07 合并后的 `main`，保留 `main` 上未提交的工作区改动）拆分 TasksRepo 并把状态迁移推导移回 platform-core。① `createContextRepo` 从 `tasks-repo.ts` 移到独立 [context-repo.ts](../../../packages/storage/src/sqlite/context-repo.ts)，并新增 `policyContent`（原 `tasks.policyContent`）。② 新建 [execution/transition.ts](../../../packages/platform-core/src/execution/transition.ts)：`planExecutionTransition` 输入当前记录与 `TaskTransition`，输出各表写入字段、命令阶段、任务结果与运行结局、环境快照及事件，`canTransitionExecution` 校验保留在此；`transitionExecution(tx, row, change)` 把算好的计划交给 `tx.executions.change(plan)`。③ `markDeliveryDelivered`、`acceptTurn`、`acceptRetry`、`recordAssistantMessage` 的规则分别移到 [delivery/delivery-transition.ts](../../../packages/platform-core/src/delivery/delivery-transition.ts)、[tasks/turn-transition.ts](../../../packages/platform-core/src/tasks/turn-transition.ts)；`nextQueued` 去掉冷却 SQL，改为调度器用 [tasks/task-view.ts](../../../packages/platform-core/src/tasks/task-view.ts) 的 `activeQueueWait` 跳过冷却中的执行。④ `LocalTransaction` 按表归属拆为 `tasks`、`executions`（执行、命令、回执、租约、名额）、`turns`（轮次、消息、会话）、`events`、`deliveries`、`reviews`、`context`、`leases`，对应新增 storage 文件 `executions-repo.ts`、`turns-repo.ts`、`events-repo.ts`、`reviews-repo.ts` 与共享 `task-sql.ts`；`TasksRepo` 只保留任务投影与任务受理写入，`occupied()` 改为接收状态列表（`occupiedExecutionStates` 由 `state-machine.ts` 导出）。⑤ 读侧 DTO 拼装移回 platform-core：[events/event-service.ts](../../../packages/platform-core/src/events/event-service.ts) 增加 `sessionMessageRecord`、`timelineTurnRecord`、`sessionEventFrames`、`executionAnswerContent`、`listSessionMessages`、`taskTimeline`，`taskDeliveries` 放到 `task-view.ts`，仓储只返回原始行（`latestItems`、`sessionMessages`、`timelineTurns`、`answerPayloads`）。⑥ `dependencies.ts` 删除 `runtimeOutcomeForExecution` 等值导出，storage 各仓储只做 `import type`，[baseline.json](../../../tooling/boundaries/baseline.json) 删除 `storage/dependencies-type-only` 项。⑦ 更新 `execution-recovery.test.mjs`（改用 `transitionExecution`）与 `local-storage.test.mjs`（改用 `tx.turns.*`）的调用方式，断言不变。 | `pnpm check` 五步全部通过：`engines:check`、`lint`、`check:boundaries`、`typecheck`、`test`；边界检查扫描 236 个源文件、豁免 14 项（`storage/dependencies-type-only` 已清零，仅剩 14 项 `react-app/feature-entry`）；构建 9 个任务成功，单元 140、契约 66、集成 247 个用例全部通过。 | 仅做结构与职责重整，断言与行为不变；测试对 `tx.tasks.change` 的调用改为 `transitionExecution`，其余测试未改。`TasksRepo.add`（任务受理写入）仍留在任务仓储，因为跨表写入与任务行同属一个受理图。`deliveries-repo.ts` 仍保留既有 `items`/`itemsForExecution` DTO 方法供 `listDeliveries` 使用，仅新增的 `latestItems` 返回原始行；未重跑桌面冒烟与打包核对（无界面与构建产物变化）。 |
| 2026-12-20 | AR-T09 | 在分支 `build/arch-refactor-t09`（基于 AR-T08 合并后的 `main`，保留 `main` 上未提交的工作区改动）统一传输注册。① 新建 [handlers.ts](../../../apps/platform-host/src/handlers.ts)：组合根一次给出静态处理器表，每项声明操作、能力、处理函数与可选 HTTP 映射；桌面分发与 HTTP 路由都从这张表生成。② 契约新增穷举式 `operationHttpStatus`（`Record<OperationErrorCode, number>`）、`retryTaskParamsSchema`、`taskContextParamsSchema`、`approvalParamsSchema`/`approvalDecideHeadersSchema` 前置，并给四个无路径参数的 GET 路由补上 `query` 映射；六份手写 HTTP 路由文件与 `platform-error.ts` 删除，改为 [transports/http/index.ts](../../../apps/platform-host/src/transports/http/index.ts) 里的通用工厂。③ `asPlatformError` 合并进 platform-core 的 `kernel/errors.ts`，桌面与 HTTP 共用；`operationCapabilities` 扩到全部操作并对状态查询声明 `null`，八处用例字面量改为引用它。④ `createDesktopDispatch` / `createHttpApp` 改为具名选项对象，`executionEnabled` 布尔删除，`getCapabilities` 的 `event_versions` 由是否注入任务服务推导；分发器在调用处理函数前按键声明的能力复核，用例内事务复核保留。⑤ `PlatformClient` 与桥接白名单之间加编译期覆盖断言，preload 与渲染端适配器继续由 `DesktopBridge`/`DesktopClient` 的映射类型约束。⑥ 测试调用点改具名选项；因 Node 类型擦除无法解析源码间的相对 `.js` 导入，构建脚本新增 `dist/desktop-dispatch.mjs` 供集成测试导入。⑦ 契约测试新增错误码到 HTTP 状态的穷举断言，集成测试新增桌面与 HTTP 共用同一张表跑相同断言的用例。 | `pnpm check` 五步全部通过：`engines:check`、`lint`、`check:boundaries`（扫描 230 个源文件、豁免 14 项，删除 7 个路由文件后从 236 降为 230）、`typecheck`、`test`；构建 9 个任务成功，单元 140、契约 67、集成 248 个用例全部通过（原 66/247，各新增 1 个）。`pnpm api:export` 成功，导出的 11 条路径与处理器表启用的 HTTP 路由逐一相等，且与 `createHttpApp().swagger()` 深度相等；`git diff --check` 通过（除保留的 `docs/design/workbench-ui.html` 既有换行警告外）。 | 未重跑桌面冒烟与打包核对：HTTP 路由目前仅由测试使用，桌面只改了装配形态与能力前置检查；新增的 `dist/desktop-dispatch.mjs` 由既有 esbuild 步骤产出，尚未在打包版中核对。各 HTTP 路由的错误响应 schema 统一为 400/401/403/404/409/422/500 的超集，路径与操作 ID 不变。通用工厂对路径参数与请求体重复标识不一致时返回 `path_mismatch`（原审批决定路由会静默以路径覆盖请求体），现有断言只检查错误码；`operationHttpStatus` 的穷举由类型系统加契约测试双重约束。未提交、未推送、未合并，等待用户确认。 |
| 2026-12-20 | AR-T10 | 在分支 `build/arch-refactor-t10`（基于 AR-T09 合并后的 `main`，保留 `main` 上未提交的工作区改动）拆分组合根并把文件对象存储迁入 storage。① 新建 `apps/platform-host/src/compose.ts`，显式接收数据根、迁移目录、分发开关以及时钟、标识、摘要、证明校验、会话变更回调，返回存储、服务、身份、Worker 链路与全部领域服务；不读 `argv`、环境变量、`__dirname` 或进程端口。`embedded.ts` 缩减为 56 行子进程接线，启动顺序、本地挑战与证明握手、预置初始化、250ms 定时器与 8.5 秒宽限关停移入 `lifecycle/index.ts`。② 新建 `transports/worker/index.ts` 端口无关 Worker 链路（状态、attach 握手、probe 与 request 关联、证据与断连回调），替换 `worker-probe.ts`。③ 文件对象存储迁到 `packages/storage/src/files/`（`inputs.ts`、`staging.ts`、`artifacts.ts`、`tickets.ts`、`index.ts`），经 `@mofang/storage/files` 导出；platform-core 新增 `result-file-store.ts` 与 `artifact-ticket-store.ts` 端口，storage 只做类型导入；删除 `ResultFileError`，`publish` 改为返回结构化成败；票据策略迁入 `platform-core/delivery/artifact-tickets.ts`，storage 只保存有界过期 Map；删除宿主旧文件 `input-objects.ts`、`stage-candidate.ts`、`result-files.ts`、`artifact-tickets.ts`、`worker-probe.ts`，`handlers.ts` 改用 core 的 `ArtifactTickets` 类型。④ `processes.ts` 在 Host 异常退出或出错、Worker 非关停退出时触发单飞重连（关闭旧连接、启动新 Host、重新认证与新 Worker 后替换 `current`），进行中的 `invoke` 等待重连；`close()` 置停止标记避免关停或冒烟 `terminateHost` 后重连；`ServiceOptions` 新增 `host` 入口覆写，`HostControl` 增加 `terminateWorker()`。⑤ `tooling/build/embedded.mjs` 改为必填 `--target host` 或 `worker`，无参数以用法错误退出；宿主附加 ESM 入口加入 `src/compose.ts` 产出 `dist/compose.mjs`；两个包的 `build` 脚本显式传模式，`forge.config.mjs` 资源清单不变；边界检查把 `storage/files` 加入 `platform-host` 允许清单。⑥ 8 个集成测试与 `smoke.mjs` 改从 `packages/storage/dist/files/index.js` 与 `packages/platform-core/dist/index.js` 导入，删除只服务宿主源码解析的 `registerHooks` 分支（保留 `artifact-access.ts` 的桥接映射）；新增 `tests/integration/host-compose.test.mjs` 在构建产物上验证 `composeHost` 装配、Worker 握手与关闭；桌面冒烟在 Host 重启检查后增加 Worker 单独崩溃的自动重连检查（`terminateWorker()` + `checkWorkerReconnect`）。 | `pnpm check` 五步全部通过：`engines:check`、`lint`、`check:boundaries`（扫描 236 个源文件、豁免 14 项）、`typecheck`、`test`；构建 9 个任务成功，单元 140、契约 67、集成 249 个用例全部通过（原 248，新增 1 个）。`pnpm test:e2e:desktop`（清除 `ELECTRON_RUN_AS_NODE` 与 `NODE_OPTIONS` 后）退出码 0，桌面冒烟、Host 重启与 Worker 单独崩溃自动重连通过（本次补充改动后另跑 `pnpm lint`、`pnpm typecheck` 均通过）。`pnpm --filter @mofang/desktop package` 成功，打包版冒烟核对资源与普通启动通过。反向核对：不传 `--target` 运行 `embedded.mjs` 以用法错误退出（退出码 1）；tests 下对 `platform-host/src` 的导入为 0 处；`dist/compose.mjs` 存在且可被测试加载。 | 仅拆分装配与端口，不改域行为；`publish` 的同步抛出路径（非法对象引用、目录写入失败等）仍归 `transfer_failed`，结构化成败只替换原有 `ResultFileError` 的分类。主动监督在桌面冒烟里覆盖 Host 与 Worker 两条路径：`HostControl.terminateHost()` 与 `HostControl.terminateWorker()` 分别终止当前 Host 或 Worker 进程；Worker 崩溃后冒烟经 `getStatus()` 轮询至新连接的 Worker 回到 `ready`，并复验任务数据不变。重连期间调用会等待新 Host 认证完成，认证持续失败时由下一次调用重试。`ServiceOptions.host` 尚无调用方。打包版冒烟只验证启动与无冒烟字符串，未在打包版走完整交互流程。未提交、未推送、未合并，等待用户确认。 |
| 2026-12-20 | AR-T11 | 在分支 build/arch-refactor-t11（基于 AR-T10 合并后的 main，保留 main 上未提交的工作区改动）搭建测试基础设施。① 新建 tests/support/host-fixture.mjs：createHostFixture(t) 复用 @mofang/platform-host/compose，提供临时数据根、可控时钟与 ID、可编程内存 Worker（probe、inspect 记录、断连重连）、预设初始化、角色切换、SQLite 句柄与 beforeCleanup 钩子；16 份集成测试（approvals、agent-release、codex-platform、codex-preset、context、execution-recovery、identity-authorization、pi-catalog、result-delivery、runtime-diagnostics、task-acceptance、task-context、task-search、tool-execution、tools-catalog、workspaces）删除各自的装配代码改用它，approvals 原来的恒真式 isCurrent: () => peer === peer 随旧替身删除；不经过宿主装配的 bootstrap、contracts、host-compose、local-storage、migration-workspace-directory、codex-probe、codex-worker、pi-probe、pi-worker 保持直接调用对应包入口。② 测试统一经 @mofang/* 包入口导入构建产物：contracts、unit、integration 全部消除 ../../packages|apps/dist 相对路径；补齐 platform-core 子路径、runtime（engines.generated、adapters/context、adapters/pi-rpc/rpc-client）、desktop（main/*、renderer/desktop-client、bridge/public-api 独立 ESM 产物 dist/lib）的 exports，根目录补充 workspace devDependencies；result-delivery 删除 registerHooks 复制，改从 @mofang/desktop/main/artifact-access 导入。③ 新建 tests/support/migration-schema.mjs，从 _journal.json 与迁移 SQL 推导迁移数（15）和表数（37，排除 __new_* 重建临时表）；bootstrap、local-storage、migration-workspace-directory 去掉硬编码并改用源码迁移目录，local-storage 的 worker 线程改用 import.meta.resolve 加载包入口。④ asPlatformError 收敛为仅 instanceof PlatformError，删除按 code 字段重建异常的形状兜底，desktop-dispatch 注释同步。⑤ DEVELOPMENT.md 新增“测试放置准则”；docs/architecture/04 §8.1 把 tests/fixtures/runtime/** 更正为可执行的引擎替身并注明不导入生产模块。 | pnpm check 五步全部通过：engines:check、lint、check:boundaries、typecheck、test；构建 9 个任务成功，单元 140、契约 67、集成 249 个用例全部通过，无跳过。在大小写不一致的工作目录（D:\CODEPROJECT\JS\MOFANG）下分别运行 test:unit、test:contracts、test:integration，结果与规范路径一致（140/67/249 全部通过）。pnpm test:e2e:desktop（清除 ELECTRON_RUN_AS_NODE 与 NODE_OPTIONS 后）退出码 0，桌面冒烟各项检查输出通过。反向核对：tests 下对 packages/*/dist 与 apps/*/src 的直接相对导入为 0 处；registerHooks 在 tests 下为 0 处；硬编码 37/15 表与迁移数已全部改为推导。 | 迁移验收改在大小写不一致的路径下通过 pnpm test 脚本验证；Windows 文件系统对盘符与目录大小写不敏感，未构造 Linux 式大小写敏感目录。不经过宿主装配的 9 份集成测试仍直接打开存储、HTTP 工厂或 Worker 协议，未强行套用完整宿主夹具。asPlatformError 收紧依赖“测试与生产同经包入口加载平台核心”，以后若引入源码直导或内联打包需要重新评估。桌面端到端只验证既有冒烟路径，未新增针对夹具的界面断言。未提交、未推送、未合并，等待用户确认。 |
| 2026-12-20 | AR-T12 | 在分支 `build/arch-refactor-t12`（基于 AR-T11 合并后的 `main`，保留 `main` 上未提交的工作区改动）拆分 execution-control 并补齐写入与恢复语义。① 状态分类与策略快照：契约 `executions.ts` 增加 `live` 分类、`liveExecutionStates`、`isLiveExecutionState` 并导出，[state-machine.ts](../../../packages/platform-core/src/execution/state-machine.ts) 转出；`application/approvals.ts` 与 `scheduler.ts` 中的状态字面量与三处策略快照解析改用新谓词和 [tool-policy-snapshot.ts](../../../packages/platform-core/src/governance/tool-policy-snapshot.ts)。② 模块拆分：[execution-control.ts](../../../packages/platform-core/src/execution/execution-control.ts) 缩为 47 行装配门面，拆出 [evidence-ingestion.ts](../../../packages/platform-core/src/execution/evidence-ingestion.ts)（按消息 `kind` 分派并只校验对应协议 schema、进度缓冲、状态应用）、[tool-approval.ts](../../../packages/platform-core/src/execution/tool-approval.ts)（工具请求裁决、审批生命周期、持久化）、[reconciliation.ts](../../../packages/platform-core/src/execution/reconciliation.ts)（tick、调度、检查、断连、关停）和 [control-support.ts](../../../packages/platform-core/src/execution/control-support.ts)。③ 工具裁决落库：新增 `tool_decisions` 表（主键 `execution_id + request_id`，外键与检查约束，`STRICT`）及端口、[tool-decisions-repo.ts](../../../packages/storage/src/sqlite/tool-decisions-repo.ts)、迁移 `0015_execution_tool_decisions.sql`；删除内存待审批与结果表，审批记录仍以 `approvals` 为准，重传请求查已存裁决后重发原决定且不重复写时间线；无 `tool_decisions` 的旧审批记录由 `approvals` 推导；工具生命周期事件仅对已放行请求写入时间线。④ 审计角色：契约 `auditEntrySchema.role`、storage 表定义、CHECK、迁移与 [v1 样本](../../../tests/fixtures/contracts/v1.json) 增加 `System`；过期、取消、失效、Worker 侧拒绝等系统发起审计写 `System`，用户主动决定保持真实活动角色。⑤ 进度合并：证据接入按注入时钟的 100 ms 窗口（上限 64 条）缓冲增量，其他消息、tick、审批、断连、关停前刷新；单事务按到达顺序写入并保留去重与校验。⑥ 连接配置：[storage/sqlite/index.ts](../../../packages/storage/src/sqlite/index.ts) 打开后核实 `journal_mode=WAL`、`synchronous=NORMAL`、`busy_timeout=5000`，并用一次空 `BEGIN IMMEDIATE`/`COMMIT` 预热 WAL 伴生文件，遇并发打开导致的 `SQLITE_READONLY` 最多重试 4 次；实测结论回写[技术架构 §5.1](../../architecture/03-Technical-Architecture.md) 与[技术选型 §5.2](../../architecture/07-Technology-Stack.md)。测试：新增工具裁决重启恢复、窗口合并单次提交、WAL/忙等待三个集成用例，既有进度观测点在读取前显式 `flushProgress()`，工具执行审计断言补 `role: 'System'`，v1 契约样本补系统审计正例。 | `pnpm check` 五步全部通过：`engines:check`、`lint`、`check:boundaries`、`typecheck`、`test`；构建 9 个任务成功，单元 140、契约 67、集成 252 个用例全部通过（原 249，新增 3 个）。`pnpm --filter @mofang/storage build` 与 `pnpm db:generate --name verify_noop` 均成功，后者输出 `No schema changes, nothing to migrate`。定向重跑 `local-storage.test.mjs` 5 次与 `execution-recovery.test.mjs` 均全绿。微基准（临时脚本，600 条进度写入）：回滚加 FULL 逐条 600 事务 / 4441.5 ms；WAL 加 NORMAL 逐条 600 事务 / 72.7 ms；WAL 加 NORMAL 每 10 条合并 60 事务 / 9.6 ms。 | 未提交、未推送、未合并。`synchronous=NORMAL` 在异常掉电或系统崩溃时可能丢失最近提交的事务（应用崩溃仍一致）；WAL 打开期间存在 `-wal`/`-shm` 伴生文件，需要正常关库或使用一致性备份。并发打开争抢创建 WAL 伴生文件在 Windows 多线程下会出现连接级只读，现由空写锁预热加至多 4 次换连接重试处理；真实单宿主单连接路径不需要该重试。进度增量最多延迟一个 100 ms 窗口（或 64 条上限）才落库和推送提示，达到上限时提前刷新；窗口按到达时间而非事务完成时间滚动。审计角色枚举新增 `System`，旧版严格校验该字段的消费方会拒绝该值，宿主与界面需同版本发布。`pnpm test:e2e:desktop` 已尝试运行但未得到有效结果：构建成功，桌面冒烟进程输出 Pi 目录后被安全策略拦截（退出码为 `null`，日志提示禁止访问本地认证信息与 `wsl.exe`），需在正常本机环境重跑确认。 |
| 2026-12-20 | AR-T13 | 在分支 `build/arch-refactor-t13`（基于 AR-T12 合并后的 `main`，保留 `main` 上未提交的工作区改动）抽出适配器公共基类并把引擎适配器全部迁到 TypeScript。① 新建 [adapters/contract.ts](../../../packages/runtime/src/adapters/contract.ts)：`takeUtf8`、`asRecord`、`unknownEvidence`、`notStarted`、`settledFailure`、`abortable`、进度缓冲（`maxProgressDeltaBytes=2048`、`maxThinkingBytes=64 KB`、`maxStreamedAnswerBytes=512 KB`、`progressFlushMs=120`）、退出分类与证据脱敏、`createExecutionLifecycle` 与 `openRuntimeAdapter` 及默认超时常量（启动 15 秒、停止 5 秒、退出宽限 1500 毫秒）成为 Pi 与 Codex 共用的唯一实现；两处 `*-execution.ts` 只保留协议词汇、答案抽取与工具拦截，`observe(event)` 按协议联合类型（`PiRpcRecord` / `CodexRpcRecord`）分派。② 新建 [adapters/engine-process.ts](../../../packages/runtime/src/adapters/engine-process.ts)：JSONL 解码与 `createJsonlRpc`（`onResponse`、`readResponse`、`failureFor`、连接丢失与子进程错误、`stderrDiagnostic`、先关 stdin 再 SIGKILL 的 `close`）、`probeError`/`errorCode`、`trustedPath`/`absoluteSearchDirectories`、`safeEnvironment` 各只保留一份；三个 `.mjs` 迁为 TypeScript：`pi-probe-rpc.mjs` → [pi-probe-rpc.ts](../../../packages/runtime/src/adapters/pi-rpc/pi-probe-rpc.ts)、`codex-app-server.mjs` → [codex-app-server.ts](../../../packages/runtime/src/adapters/codex/codex-app-server.ts)、`magpie-discovery.mjs` → [magpie-discovery.ts](../../../packages/runtime/src/adapters/pi-rpc/magpie-discovery.ts)，`rpc-client.ts` 委托共享 RPC 并透出 `abortable`；`engines.generated.mjs` → [engines.generated.ts](../../../packages/runtime/src/engines.generated.ts)，生成器删除 `renderEnginesMjs` 与旧 `.mjs` 分支，`packages/runtime` 去掉 `allowJs`，`tooling/probes/` 三个转发层改为从 `@mofang/runtime/adapters/...` 导入构建产物。③ 新建 [apps/worker/src/compose.ts](../../../apps/worker/src/compose.ts)：`composeWorker` 只接受显式选项（`parent`、`probe`、`pi`、`codex`），返回 `{ probe, adapters: Record<RuntimeKind, RuntimeAdapter> }`，不碰 `process.argv` 与 `parentPort`；[start-worker.ts](../../../apps/worker/src/start-worker.ts) 在其上补充 `clock`、`toolDecisionTimeoutMs`、`retention` 再调用 `createRuntimeWorker`；`embedded.mjs` 的 worker 目标额外产出 `dist/compose.mjs`，`@mofang/worker` 新增 `./compose` 导出与根 `devDependencies` 条目，三份 Worker 集成测试改用 `composeWorker` 注入替身。④ `runtime-worker.ts` 删除 `started` 集合（去重改查 `runs.has(execution_id)`），新增有界保留：默认保留 64 个已结束运行与 1024 条回执，超限时只淘汰最早的已结束记录且不移动活跃标识；导出 `RuntimeWorkerOptions` 与 `RuntimeWorkerRetention`，`smoke-worker.ts` 改走 `startWorker`。⑤ 起始计划清理：`startPlanSchema` 只保留 `runtime`、`route`、`goal`、`instructions`、`context`、`execution_timeout_ms`、`approval_deadline_ms`，删除 `runtime_profile_id`、`model_binding_id`、`tool_policy`、`workspace` 与无读者的 `startWorkspacePlanSchema`；`context` 裁剪为 `turnStartContextSchema`（`{ messages, current_message_id }`，消息上限 512 条），`scheduler.ts` 只传这两项，`translateTurnContext` 改收 `TurnStartContext`；同步 `v1.json`（新增 `workerStart`，删除 `toolPolicySnapshot` 与 `workerStartWithToolPolicy`）、`mvp-v0.1.json` 与 10 份测试断言。⑥ 模型失败分类按方案 B 删除不可达管线：`pi-catalog.ts` 删除 `recordAccessFailure`、`recordVerifiedAccess`、`verifiedRoutes` 与失败分类辅助函数，`routeAccess` 固定返回 `verification: 'catalog_only'`；[model-access.ts](../../../packages/platform-core/src/catalog/model-access.ts) 只保留 `ModelRestriction`、`ModelRestrictionsRepo { active(now) }` 与 `restrictionForRoute`，[model-restrictions-repo.ts](../../../packages/storage/src/sqlite/model-restrictions-repo.ts) 只保留 `active(now)`（先清到期行再读）；`model_restrictions` 表、CHECK 约束与已发布迁移保留；`pi-catalog.test.mjs` 改为直接写表验证历史行仍可读且到期自动失效，`task-acceptance.test.mjs` 改为 SQL 写入限流行。⑦ [DEVELOPMENT.md](../../../DEVELOPMENT.md) 新增“新增一个引擎”小节（14 项：配置与生成、契约与状态、适配器、`compose.ts`、存储检查约束与新迁移、探针与冒烟、夹具与测试、文档），并将测试片段同步到新协议。 | `pnpm check` 五步全部通过：`engines:check`、`lint`、`check:boundaries`（扫描 245 个源文件、14 项基线豁免）、`typecheck`、`test`；构建 9 个任务成功，单元 140、契约 67、集成 255 个用例全部通过（AR-T12 时 252，新增 3 个：Worker 运行与回执淘汰 2 个、模型限制历史行 1 个）。`pnpm api:export` 退出码 0，`apps/platform-host/openapi.v1.json` 无差异。源码、测试与 `tooling/` 检索旧 `.mjs` 文件名与已删分类函数无残留。 | 真实 Pi / Codex 引擎未实测，只经过替身与探针夹具；`turbo` 构建产物未核对打包版（本任务未改 Electron 与资源清单）。通道版本仍固定为 1、无协商，Main、Host、Worker 必须同版本发布。模型失败分类改为方案 B 后，适配器不再产生限流/额度证据，冷却只能由宿主直接写入 `model_restrictions`（或后续重新实现真实采集）触发；`model_restrictions` 表因此暂时只有写入方为测试或运维。未提交、未推送、未合并，等待用户确认。 |
| 2026-12-20 | AR-T14 | 在分支 `build/arch-refactor-t14`（基于 AR-T13 与 single-user-approval 合并后的 `main` `0335d8e`）落地前端状态底座、壳层拆分与统一命令流程。① 契约与宿主补齐：[errors.ts](../../../packages/contracts/src/public/errors.ts) 导出 `operationErrorMessage`；[executions.ts](../../../packages/contracts/src/public/executions.ts) 增加 `taskResultProfiles`、失败/取消/未完成结果分类谓词与执行状态 `preStart`/`problem` 分类；[identity.ts](../../../packages/contracts/src/public/identity.ts) 上移 `roleCapabilities` 供 `platform-core/identity/capabilities.ts` 与页面能力矩阵共用；[requests.ts](../../../packages/contracts/src/public/requests.ts) 的 `lookupRequest` 增加 `deliveries.retry` 资源分支，[result-delivery.ts](../../../packages/platform-core/src/delivery/result-delivery.ts) 新增 `lookupRetryRequest` 并由 [handlers.ts](../../../apps/platform-host/src/handlers.ts) 分派。② 新建 `react-app/src/state/`：[query-keys.ts](../../../packages/react-app/src/state/query-keys.ts) 唯一查询键工厂；[query-client.ts](../../../packages/react-app/src/state/query-client.ts) 默认关闭查询与写操作自动重试；[platform-context.tsx](../../../packages/react-app/src/state/platform-context.tsx) 经上下文注入客户端与宿主文件能力，替换各钩子的手工透传；[role-cache.ts](../../../packages/react-app/src/state/role-cache.ts) 改为默认清空、仅保留 `identity`/`platform` 并清理 mutation 缓存；[session-store.tsx](../../../packages/react-app/src/state/session-store.tsx) 提供账户级会话状态以保留草稿与未决意图。③ 壳层拆分：[app.tsx](../../../packages/react-app/src/app/app.tsx) 仅装配 QueryClient/Platform/错误边界；新增 [app-error-boundary.tsx](../../../packages/react-app/src/app/app-error-boundary.tsx)、[workbench-shell.tsx](../../../packages/react-app/src/app/workbench-shell.tsx)（按账号挂载会话 store）与 [workbench.tsx](../../../packages/react-app/src/app/workbench.tsx)（以 `account:revision` 重挂载）；admin 能力矩阵改从 `roleCapabilities` 派生。④ 标签单一来源：[status-presentation.ts](../../../packages/react-app/src/lib/status-presentation.ts)、[status-label.tsx](../../../packages/react-app/src/components/status-label.tsx)、[delivery-attempts.ts](../../../packages/react-app/src/features/deliveries/delivery-attempts.ts)。⑤ 每个 feature 建 `index.ts`，[baseline.json](../../../tooling/boundaries/baseline.json) 的 feature 规则豁免清零，[package.json](../../../packages/react-app/package.json) 补齐 state 等导出。⑥ 新建 [command-flow.ts](../../../packages/react-app/src/state/command-flow.ts) 与 [use-command-flow.ts](../../../packages/react-app/src/hooks/use-command-flow.ts)，以同一状态机替换新建任务提交、续聊、重试、停止/核查、工作空间创建/重命名、交付重传六处手写流程（幂等键复用、先核对后换 `request_id`、结果未知保留未决意图、在途锁、交付重传 lookup 核对），新增 [command-flow.test.mjs](../../../tests/unit/command-flow.test.mjs)。同步风格指南 §9.2/§9.3 的查询键工厂、`createQueryClient` 与命令流程说明。 | `pnpm check` 五步全部通过：`engines:check`、`lint`（0 错误 0 警告）、`check:boundaries`（扫描 262 个源文件，0 项基线豁免）、`typecheck`、`test`；构建 9 个任务成功，单元 148（新增 7 个命令流用例）、契约 69、集成 257 个用例全部通过。`pnpm api:export` 退出码 0，`openapi.v1.json` 无差异。`pnpm test:e2e:desktop` 未完成：首次因环境 `ELECTRON_RUN_AS_NODE` 导致 Electron 入口异常，清除变量后冒烟仍异常退出并被沙箱拦截，未得到有效界面验证结果。 | 桌面端冒烟与手工界面核对未完成；角色切换重挂载后的草稿/未决意图恢复、工作空间编辑器待确认恢复与交付重传按钮状态只经过单元测试和类型检查，需要在真实 Electron 中走一遍。`useCommandFlow` 的内部适配器通过 `bind` 在渲染后更新，重挂载时未决意图以恢复态（`uncertain`）重新核对原幂等键。本地分契约/宿主、前端重构、文档三个提交，未推送、未合并，等待确认。 |
| 2026-12-20 | AR-T15 | 在分支 `build/arch-refactor-t15`（基于当前 `main`，保留 `main` 上未提交的工作区改动）做文档对齐。① 新增 [ADR-0005](../../../docs/ADR/ADR-0005-Landed-Design-Deviations.md)（实际路径 `docs/ADR/`），记录三处已落地/已决策的偏离：同任务重跑 `tasks.retry` 已贯通、本地回环 HTTP 是 R2 设计且实现按 V211-T08 推进、桌面端到端测试实际在 `apps/desktop/smoke/`。② 架构文档 01–08 与 ADR-0001 加「目标态与现状」/「记录时效」说明，改写过时的现状描述：03 的 `PlatformClient` 不再只有 `getStatus`、传输统一说明；04 重写桌面目录树为实际的扁平 `main/*.ts` + `smoke/`、Platform Host/Worker 目录树、`main/ipc` 与 `main/files` 引用、§7 业务流程表路径、契约与客户端现状、e2e 路径；06 的 57→61 操作、重跑现状、`GET /health` 说明；07 的 61 操作与 API 导出现状；08 的 §1 现状表与 57→61；05 标注推荐目录树为目标态。③ [ADR-0004](../../../docs/ADR/ADR-0004-Infrastructure-Assessment-and-Application-Modules.md) 同步到架构文档 09 的 R2：串行语义从「串行直写 + 基线快照」改为「与 parallel 共用副本与回写、只改变目录准入」，失败阶段从新增 `workspace` 改为复用 `preparation` + 诊断码，共 5 处；09 §8 的待同步项改为已同步。④ WAL、忙等待、检查点按 AR-T12 实测结论回写 07 §5.2（03 §5.1 已于 AR-T12 回写），迁移命名约定补进 07 §5.2。⑤ 修复 6 处文档断链：3 处 v0.2.2 的 `single-user-approval` 路径、`mvp-v0.1/README.md` 的 `AGENDS.md`、本计划 AR-T06 行的 V211-T01 任务卡路径、02-Code-Annotations 已删除的 `task-retry.ts` 链接。 | 用脚本扫描 `docs/` 下 103 个 md（排除 archive）的 969 条相对链接（URL 解码后解析），断链 0 处（改动前 6 处）。核对文中引用的 15 个 pnpm 脚本名均在根 `package.json` 存在（`exec`/`install`/`workspace` 为 pnpm 内建）；`pnpm db:generate --name <模块>_<变更>` 与开发指南一致。操作数量经脚本逐行核对：[06 §3](../../../docs/architecture/06-API-Architecture.md) 表格实列 61 项（早期正文的 57 与审核 §7 一致），契约定义 44 个 operation、`handlers.ts` 注册 38 个，均已写入文档。核对桌面各层真实文件名（`main/index.ts`、`window.ts`、`processes.ts`、`host-rpc.ts`、`artifact-access.ts`、`input-upload.ts`、`local-credential.ts`、`trusted-frame.ts`、`smoke/`、`smoke.mjs`、`forge.config.mjs`）与 platform-host/worker 目录。 | `pnpm check` 五步全部通过（`engines:check`、`lint`、`check:boundaries`、`typecheck`、`test`）：构建 9 个任务成功，单元 148、契约 69、集成 257 个用例全部通过，无失败；本次未改任何源码、契约或构建配置。架构文档 01、02、05 与 ADR-0001 属历史评审/设计稿，保留原判断并在开头加时效说明，未逐字重写；「逐节标注目标态与现状」按文首统一说明 + 过时段落定点改写落实，未给每一节加标签。回环 HTTP 的实现状态以 V211-T08「待实施」为准，未写成已运行能力。未提交、未推送、未合并，等待确认。 |

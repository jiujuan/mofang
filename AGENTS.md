# Mofang 开发与协作指南

适用于开发者和 AI 编码助手。首期交付 Electron 桌面端，React 页面与公共契约供后续 Web 复用。以下命令均在仓库根目录运行。

## 1. 开始开发

- 先看 `git status --short`，保留已有改动。根据[产品需求](docs/product/01-Product-Requirements.md)和[验收方案](docs/product/05-Test-and-Acceptance.md)明确本次行为与验收条件。
- 按[开发指南](DEVELOPMENT.md)准备 Node.js 和 pnpm。首次运行 `pnpm install --frozen-lockfile`，再用 `pnpm dev` 启动桌面端。
- 修改 Main、Preload、共享契约、Platform Host 或 Worker 后，关闭窗口并重新执行 `pnpm dev`。

## 2. 代码放在哪里

| 变更 | 位置与职责 |
|---|---|
| 页面与组件 | `packages/react-app` 按 [DESIGN.md](DESIGN.md) 复用控件，通过注入的 `PlatformClient` 访问平台 |
| 桌面与进程 | `apps/desktop` 管理窗口和受限 IPC，`apps/platform-host` 装配服务，`apps/worker` 调用 `packages/runtime` |
| 数据契约 | `packages/contracts` 用 Zod 定义结构并推导 DTO。`packages/client` 和页面只引用公共入口，内部协议限可信进程 |
| 业务与存储 | `packages/platform-core` 按领域维护规则，`application/` 编排流程。Drizzle 表、迁移和仓储实现放在 `packages/storage` |

## 3. 编码与安全

- 遵循 [React 与 TypeScript 编码规范](docs/ai/react-typescript-style-guide.md)：保留严格类型检查，文件用 `kebab-case`，组件用 `PascalCase`，跨包使用公开导出；只收代码写法规则。依赖方向与目录职责见[目录设计](docs/architecture/04-Project-Structure.md)，操作、幂等与错误语义见 [API 架构](docs/architecture/06-API-Architecture.md)，契约见[契约设计](docs/architecture/08-Schema-and-Contracts-Architecture.md)。
- 按[契约设计](docs/architecture/08-Schema-and-Contracts-Architecture.md)校验跨边界数据。平台复核权限，页面不直接访问 Node、Electron 或数据库。日志和样本不得包含凭证、宿主路径或用户正文。
- 提交任务、审批、取消和重传关闭自动重试。响应丢失先核对原结果，同一意图重送时保留幂等键并更新请求 ID。`202` 仅表示已受理。
- TS 代码文件在开头加文件功能注释，说明该文件的职责；对不直观的逻辑补必要代码注释，并用必要空行分隔逻辑块，让代码更容易阅读。注释只解释「为什么」和意图，不复述代码本身。

## 4. 设计原则

新增或修改模块前逐条对照。这里的「模块」指一个源文件、一个领域目录或一个包；判断依据是「变化原因」，不是代码行数。

- **单一职责：不往混合职责模块继续加东西。** 一个模块只承担一个变化原因。若模块同时含业务规则 + IO/传输/第三方客户端，视为已混合；新逻辑应新建模块或先拆分，不要继续往该模块堆功能。验证：PR 说明中能指出本次改动所属模块的唯一变化原因。
- **开闭：用新增扩展，不修改旧分支。** 新行为优先新增类/函数/策略并注册，不在现有核心逻辑中增加 `if`/`switch` 分支。例外：修 bug，或任务明确要求修改现有行为。
- **模块化：高内聚、低耦合。** 模块内功能相关；跨模块只依赖公开接口。不要为了「复用」把无关逻辑放进共享模块；共享代码必须能说清归属和边界。
- **KISS / YAGNI：不为未来造抽象。** 除非任务明确要求，不添加通用基类、插件架构、可配置策略、预留扩展点。优先用最直接实现；复杂方案需在回复中说明当前需求依据。
- **冲突时的取舍**：开闭要求「少改旧分支」，KISS 要求「少造抽象」。两者冲突时以 KISS 优先——同一类分支第二次出现前不抽策略；抽取时按变化原因说明归属。

这些原则靠人工判断：`pnpm check` 只覆盖其中可机械检查的部分（依赖方向、契约分层、包内边界）。原则与现有代码冲突时，先说明冲突和取舍，不要默默绕过。

## 5. 按改动验证

| 改动 | 验证方式 |
|---|---|
| 源码 | 为新增行为和缺陷修复补测试。运行 `pnpm check`，覆盖 ESLint、依赖边界、类型检查、构建及单元、契约、集成测试 |
| 桌面、IPC 或启动流程 | 加跑 `pnpm test:e2e:desktop`。界面改动在 Electron 中检查关键操作、键盘焦点和异常状态 |
| 公共契约或 HTTP | 更新 [v1 样本](tests/fixtures/contracts/v1.json)及正反例，保留兼容性用例。HTTP 变更加跑 `pnpm api:export`，核对已启用的路由和响应 |
| 数据库结构 | 运行 `pnpm db:generate`，审阅 SQL，在临时库验证首次建库和升级。已发布迁移通过新增迁移修正 |
| 仅文档 | 核对相对链接、示例、命令和实际实现，区分规划、测试替身与可用功能 |

## 6. 提交与交付

- 用 `git diff` 审阅修改，逐项暂存本次涉及的文件，再用 `git diff --cached` 核对提交内容。排除构建产物、本地数据库和敏感信息。
- 每次提交聚焦一个目的。标题建议写明范围和行为，例如 `fix(contracts): 拒绝缺少幂等键的任务请求`。
- 交付时说明改动范围、实际运行的检查及结果。列出未验证项和剩余风险，接口或行为变化同步更新相关文档。

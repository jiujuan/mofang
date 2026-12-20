# Mofang 开发指南

桌面启动页通过 Electron IPC 显示平台、SQLite 和 Worker 的连接状态。空库首次启动时验证并绑定本机管理员和默认空间。后续启动会重新验证同一本机身份。实现进度见 [Desktop MVP v0.1](docs/features/mvp-v0.1/README.md)。

## 启动桌面应用

在仓库根目录使用 Node.js 24.15.0 和 pnpm 10.14.0。已安装依赖时直接执行 `pnpm dev`。

```powershell
pnpm install --frozen-lockfile
pnpm dev
```

首次运行需要下载 Electron 二进制文件。开发模式以 `127.0.0.1:5173` 提供 Vite 页面，React 组件支持热更新。请在 Electron 窗口中操作，受限的 `window.desktop` 由预加载脚本提供。修改主进程、预加载脚本、契约、Platform Host 或 Worker 后关闭窗口并重新执行 `pnpm dev`。

使用本地构建产物启动时执行以下命令。启动过程不需要 Vite 或本机 HTTP 服务。

```powershell
pnpm build:desktop
pnpm start
```

## 检查、迁移与发布

| 根目录命令 | 用途 |
|---|---|
| `pnpm typecheck` | 从根 TypeScript 项目引用检查各个入口 |
| `pnpm lint` | 运行 ESLint；渲染进程的组件代码另启用 React 与 hooks 规则 |
| `pnpm check:boundaries` | 检查工作区导入、契约分层与包内结构；已有违例登记在只减不增的基线里 |
| `pnpm check` | 运行上述检查、构建、单元测试、契约测试和集成测试 |
| `pnpm test:e2e:desktop` | 在临时配置验证本机身份、工作空间 IPC、窗口权限、Host 重连和应用重启，结束后清理临时数据 |
| `pnpm api:export` | 生成 `apps/platform-host/openapi.v1.json`，当前包含 `GET /health` |
| `pnpm db:generate --name <模块>_<变更>` | 根据表定义生成待审阅的 Drizzle 迁移，必须用 `--name` 指定含责任模块的文件名，不直接写入用户库 |
| `pnpm package:desktop` | 生成当前平台的 Electron 应用目录 |
| `pnpm make:desktop` | 将应用打包为 ZIP，输出到 `apps/desktop/out/make/zip/` |

首个桌面包在 Windows x64 上验证，采用未签名 ZIP。解压后运行 `Mofang.exe`，保留同目录下的所有资源。已构建的应用可按下列方式执行启动检查。

```powershell
pnpm --filter @mofang/desktop exec node smoke.mjs ./out/Mofang-win32-x64/Mofang.exe
```

### 持续集成

[`.github/workflows/ci.yml`](.github/workflows/ci.yml) 在推送到 `main`、提交合并请求和手动触发时运行，使用 Windows 构建机，依次执行两个作业：

| 作业 | 内容 |
|---|---|
| 检查与测试 | `pnpm install --frozen-lockfile` 之后依次执行 `pnpm engines:check`、`pnpm lint`、`pnpm check:boundaries`、`pnpm typecheck` 和 `pnpm test` |
| 桌面端到端 | 上一个作业通过后执行 `pnpm test:e2e:desktop`；构建机上没有 Pi，任务工作台一段的冒烟自行跳过并输出提示；屏幕只有 1024×768，窗口被限制在屏幕内时布局冒烟输出 `default window limited to`，并按显示器可用区域核对 |

`engines:check` 单独排在最前面，因为 `typecheck` 与 `test` 开头都会重新生成引擎配置，过期的生成文件要先暴露为失败。Node 与 pnpm 的版本分别取自 `.node-version` 和 `package.json` 的 `packageManager`。仓库用 [`.gitattributes`](.gitattributes) 固定按 LF 检出，避免构建机把生成文件转成 CRLF 后让这项检查失败。

### Windows 发布包验收

Windows 包内置 Electron 的 Node 运行时。执行需要 PATH 可发现 Pi 1.10.0 的 npm 包和 Magpie `magpie.com`（版本须不低于 `engineConfig.pi.minimumMagpieVersion` 且不在黑名单；身份、目录与命令格式契约通过即放行，升级通常无需改配置）。Node.js 和 pnpm 用于从源码构建以及运行仓库的验收脚本。请从普通终端检查 `pi --version`、`magpie --version` 和 `magpie status`，再从解包目录启动应用。

界面显示未检测到 Pi 时，检查安装版本和 Windows 用户 PATH。显示 Magpie 不可用时，启动本机网关并复查 `magpie status`，然后在工作台刷新模型目录。若刚修改了 PATH，请从能看到新 PATH 的进程重新启动应用。运行环境不可用时仍可访问本机历史成果。

真实发布验收使用临时配置。以下命令从仓库根目录启动正式包。

```powershell
$releaseProfile = [IO.Directory]::CreateTempSubdirectory('mofang-release-').FullName
& .\apps\desktop\out\Mofang-win32-x64\Mofang.exe "--user-data-dir=$releaseProfile"
```

在工作台明确选择已授权的 Provider 和模型，提交一次固定短问题。交付后记录执行 ID，预览并将 `result.md` 另存到配置目录之外，再读取 Trace 和核对导出摘要。

```powershell
node tooling/probes/pi-magpie.mjs --desktop-trace --route agnes-cn/agnes-2.5-flash --execution '<执行ID>'
Get-FileHash -LiteralPath '<另存文件路径>' -Algorithm SHA256
```

用右栏 SHA-256 核对另存文件。尽快读取 Trace，以免近期记录轮转。Trace 查询和发布冒烟均消耗零次真实推理。逐路线结论见[发布验收报告](docs/features/mvp-v0.1/evidence/release-acceptance.md)。

## 共享契约联调

[Schema 与数据契约架构设计](docs/architecture/08-Schema-and-Contracts-Architecture.md)记录了各边界的职责及接入顺序。修改 [公共契约](packages/contracts/src/public/index.ts)后，使用 [v1 样本](tests/fixtures/contracts/v1.json)检查兼容性。`pnpm test` 先构建再执行测试。单跑 `pnpm test:contracts` 或 `pnpm test:integration` 前需要更新构建产物。

桌面使用 `getStatus()` 查询启动状态，并通过同一 IPC 请求链路列出、新建和改名工作空间。工作空间写入结果丢失时，调用 `requests.lookup` 查询原受理键。任务提交路由在[隔离集成测试](tests/integration/contracts.test.mjs)注册，默认 HTTP 工厂提供 `/health`。新增正式操作时同时更新已启用的操作清单，检查 `pnpm api:export` 结果。

## 测试放置准则

- **单元测试**（`tests/unit/`）：单个纯函数、领域策略、状态机或解析器，不打开数据库、不启动子进程；`tooling/` 下脚本的测试也放这里。
- **契约测试**（`tests/contracts/`）：公共 Zod 与内部协议、路由表、引擎能力矩阵，只读 `tests/fixtures/contracts/` 的固定样本，不装配平台服务。
- **集成测试**（`tests/integration/`）：验证 SQLite、宿主组合根、HTTP/桌面 IPC 分发或 Worker 进程之间的真实协作。统一经 `@mofang/*` 包入口导入构建产物（先执行 `pnpm build`），不写 `packages/*/dist` 或 `apps/*/src` 相对路径。
- 需要完整宿主时使用 [共享夹具](tests/support/host-fixture.mjs) 的 `createHostFixture(t)`：它复用 `@mofang/platform-host/compose`，提供临时数据根、可控时钟、内存 Worker 替身与自动清理；测试只写场景差异，不再各自装配服务。只测存储迁移、HTTP 工厂或 Worker 协议的用例保持直接调用对应包入口。
- 迁移数量与表数量从迁移日志和 SQL 推导（[迁移预期](tests/support/migration-schema.mjs)），不写死数字。
- `tests/fixtures/runtime/**` 是**可执行的引擎替身**：以独立子进程或本机回环服务模拟 Pi、Codex 的协议行为，只依赖 Node 内建模块与 `tooling/probes` 辅助函数，不导入生产模块，用来验证 Worker 与适配器的真实进程边界。

## 工程入口

| 位置 | 责任 |
|---|---|
| [工作区](pnpm-workspace.yaml) · [构建任务](turbo.json) · [共享 TS 选项](tsconfig.base.json) | 一个工作区，三个应用和六个共享包，内部依赖使用 `workspace:*` |
| [Desktop](apps/desktop/src/main/index.ts) · [Vite](apps/desktop/vite.config.ts) · [Forge](apps/desktop/forge.config.mjs) | 窗口、安全设置、IPC 和发布资源。Main、Preload、Renderer 使用独立 TS 配置 |
| [Platform Host](apps/platform-host/src/embedded.ts) · [HTTP 工厂](apps/platform-host/src/transports/http/index.ts) | 组装本机平台。Fastify 插件及 OpenAPI 通过独立工厂验证，本机启动不打开 HTTP 监听 |
| [Worker](apps/worker/src/embedded.ts) · [运行时](packages/runtime/src/runner/index.ts) | 独立进程与私有端口，校验启动代际和协议版本。握手成功表示进程已连接 |
| [业务核心](packages/platform-core/src/index.ts) · [依赖接口](packages/platform-core/src/dependencies.ts) | 按 [05 目录设计](docs/architecture/05-Platform-Core-Structure.md) 保留十个领域目录、`kernel` 和 `application`，仓储实现采用 `-repo.ts` 后缀 |
| [契约](packages/contracts/src/public/index.ts) · [客户端](packages/client/src/index.ts) | Zod 公共与内部消息隔离，React 使用类型化客户端 |
| [共享 React 应用](packages/react-app/src/app/app.tsx) · [组件配置](packages/react-app/components.json) | TanStack Query、Tailwind CSS、Base UI、Lucide，shadcn/ui 组件目录位于 `src/ui` |
| [存储](packages/storage/src/sqlite/index.ts) · [Drizzle Kit](packages/storage/drizzle.config.ts) | SQLite 连接、约束和迁移，由 Platform Host 统一持有 |

## 新增一个引擎

Worker 的适配器注册由 [组合根](apps/worker/src/compose.ts)注入；当前只打包 Pi 与 Codex。接入第三个引擎时至少改动以下位置，缺一项就会出现类型、探针、存储约束或契约样本不一致：

1. [引擎配置](tooling/config/engines.toml) 与 [生成器](tooling/config/generate-engines.mjs)：新增 `[<engine>]` 段（`engine`、`minimum_version`、`excluded_versions`、`adapter_version`、`protocol_version`、`capabilities`），并把新引擎加入生成器的合法引擎白名单与 `engine` 名映射，最后执行 `pnpm engines:generate`。
2. [运行时契约](packages/contracts/src/internal/runtime.ts)：扩展 `runtimeKindSchema`、`runtimeEngineSchema`、`runtimeMatrixByKind` 与 `runtimeCompatibilityMatrix`。
3. [模型策略契约](packages/contracts/src/internal/model-policy.ts)：新增该引擎的 `*ProfileSchema` 并加入 `runtimeProfileSchema` 判别联合，在 [契约入口](packages/contracts/src/internal/index.ts) 同步导出类型。
4. [Worker 契约](packages/contracts/src/internal/worker.ts)：`runtimeEnginesProbeSchema` 增加新引擎的探测结果字段。
5. [上下文契约](packages/contracts/src/public/context.ts) 与 [运行诊断契约](packages/contracts/src/public/runtime-diagnostics.ts)：补齐公共 DTO 的 `runtime` 枚举。
6. [Agent 发布](packages/platform-core/src/agents/agent-release.ts)：接受新的 `profile.runtime`；在 `packages/platform-core/src/agents/` 新增内置预设，从 [platform-core 入口](packages/platform-core/src/index.ts) 导出，并在 [Host 生命周期](apps/platform-host/src/lifecycle/index.ts) 初始化。
7. [运行诊断](packages/platform-core/src/application/runtime-diagnostics.ts)、[上下文仓储适配](packages/platform-core/src/context/context-repo.ts)、[控制支持](packages/platform-core/src/execution/control-support.ts)：替换写死的 `'pi' | 'codex'` 联合与默认回退。
8. [目录服务](packages/platform-core/src/application/pi-catalog.ts) 与引擎探测聚合（当前在 [magpie-probe.ts](packages/runtime/src/adapters/pi-rpc/magpie-probe.ts)）：返回新引擎的探测结果与能力矩阵。
9. `packages/runtime/src/adapters/<engine>/`：新建适配器实现 `RuntimeAdapter`，复用 [公共基类](packages/runtime/src/adapters/contract.ts) 与 [引擎进程层](packages/runtime/src/adapters/engine-process.ts)；在 [runtime 入口](packages/runtime/src/runner/index.ts) 导出工厂与依赖类型，并按需在 [包导出](packages/runtime/package.json) 增加子路径。
10. [Worker 组合根](apps/worker/src/compose.ts)：把新适配器工厂加入 `adapters` 注册表并挂到探针；`start-worker.ts` 只做转发，无需改动。
11. [存储表定义](packages/storage/src/sqlite/schema/execution.ts)：`runtime_session_bindings` 的 `binding_runtime` CHECK 加入新值。已发布迁移不能修改，须用 `pnpm db:generate --name <engine>_runtime_binding` 生成重建表的新迁移，并在临时库核对首次建库与升级。
12. `tooling/probes/`：新增引擎探针转发（参照现有 `pi-rpc.mjs` / `codex-rpc.mjs`）；同步更新 [桌面冒烟](apps/desktop/smoke.mjs) 与 [桥接检查](apps/desktop/smoke/checks.ts) 里写死的 Agent 数量与引擎列表断言。
13. `tests/fixtures/runtime/<engine>/`：新增可执行的协议替身；补充契约能力矩阵与版本策略断言、`tests/unit/engines-config.test.mjs` 配置校验、以及适配器与 Worker 的集成回归。
14. 文档：同步 [技术架构](docs/architecture/03-Technical-Architecture.md)、[目录设计](docs/architecture/04-Project-Structure.md) 与 [Schema 架构](docs/architecture/08-Schema-and-Contracts-Architecture.md) 的引擎清单、能力矩阵与通道版本约束。

## 数据与资源

正式启动继续使用 Electron 默认 `userData`。开发模式使用应用数据目录下的 `Mofang-dev`，冒烟测试使用临时配置。各自保存 `db/mofang.sqlite`、`artifacts/` 和系统加密的 `local-credential.bin`。手动调用 `openStorage()` 只会迁移和打开数据库。修改表定义后先执行 `pnpm db:generate --name <模块>_<变更>`（例如 `pnpm db:generate --name workspace_directory`），审阅生成的 SQL 并保留 `STRICT`、外键和索引。生成时必须指定名字，文件名包含责任模块，不使用 Drizzle 的随机名。已经交付的迁移保持原内容，通过新迁移修正。

本机身份依赖当前系统账号及原数据目录中的数据库与凭据。Windows 的系统保护限制了其他账号访问。同一 Windows 账号运行的程序仍处于该账号的信任边界内。凭据丢失、损坏或与数据库不匹配时，Desktop 会拒绝启动并保留数据库内容。

`better-sqlite3` 13 使用随包提供的预编译文件。项目的 pnpm 配置跳过该包隐式触发的 `node-gyp rebuild`，因此已验证的 Windows x64 路径无需安装 Visual Studio C++ 工具链。切换系统、CPU 架构或驱动版本后，应重新验证原生模块与打包后的应用。

Forge 将两个子进程、SQLite 驱动与迁移资源复制到安装资源目录。`.npmrc` 只为 `@electron-forge/*` 配置依赖提升。工作区中的 `node_modules`、`dist`、`.turbo`、`.resources`、`out` 和本地数据库均由 Git 忽略。

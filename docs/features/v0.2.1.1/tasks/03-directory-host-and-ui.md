# V211-T03 宿主目录选择能力与工作空间界面

> 计划日期 2026-12-19 · 2026-12-21 重构后校准 · P1 · 状态 已实施（2026-12-21） · [v0.2.1.1 实现任务计划](../00-Implementation-Plan.md) · [任务索引](../README.md)
>
> 前置 V211-T02。方案依据：[R2 §2.1、§2.3、§4.1、§6.5](../../../architecture/09-Workspace-Directory-and-Execution-Isolation.md)。

## 1. 任务目标

通过 Desktop 原生选择器和共享工作空间界面完成默认目录、授权绑定、信任确认及状态反馈。

## 2. 背景与当前问题

- 当前 `WorkspaceEditor` 只有名称输入。Desktop 已有上传和另存对话框（`main/input-upload.ts`、`main/artifact-access.ts`），尚未提供目录选择接口。
- 架构重构后：React 状态集中在 `packages/react-app/src/state/`（`platform-context.tsx` 已注入 `HostFiles`、`query-keys.ts` 查询键工厂、`command-flow.ts` 统一命令流程、`role-cache.ts` 角色缓存）；Desktop 目录为扁平 `apps/desktop/src/main/*.ts` + `bridge/public-api.ts` + `preload/index.ts` + `renderer/desktop-client.ts`；端到端冒烟在 `apps/desktop/smoke/` 与 `smoke.mjs`。
- 原生界面可帮助用户区分同名目录，共享 React 界面使用显示名和服务端状态。

## 3. 要实现的功能

- **IPC**。实现 `DirectoryHost.chooseDirectory`，显式接收创建/绑定用途和适用空间。Main 校验窗口、主框架与来源，通过可信 Host 通道提交原生选中目录，由平台签发短期凭据。Preload 只暴露固定方法，返回 `grant_id`、显示名和过期时间。
- **界面**。创建时提供默认目录及原生选择。选定目录后按绑定、查看当前修订、确认信任的顺序处理。展示可见的占用提示和覆盖/删除可能性。设置可重绑或撤权，状态包括待绑定、待确认、缺失和不可用。收到目录事件后重新查询。
- **状态层接入**。`DirectoryHost` 与 `HostFiles` 并列注入 `platform-context.tsx`；目录查询与命令在 `state/query-keys.ts`、`state/command-flow.ts`、`state/role-cache.ts` 登记，复用幂等键复用与先核对后换 `request_id` 的既有流程；状态与错误文案只进 `lib/status-presentation.ts`、`lib/command-error.ts`。
- **异常**。取消选择保留原状态。过期需重新选择；结果未知先查询原受理回执。未启用目录能力时保留原空间流程。策略 UI 由 T07 开放 `serial`。

## 4. 功能边界

Desktop 只在原生界面显示宿主路径。共享界面和公共 DTO 使用显示名、状态及 ID。本地 Web 路由由 T08 实施。

## 5. 实现步骤

1. 客户端与契约：在 `packages/client/src/` 公共入口补充目录宿主接口（与 `host-files.ts` 的 `HostFiles` 并列，如 `directory-host.ts`），确认 `packages/contracts` 目录操作响应 schema 可直接校验。
2. 桌面桥接：在 `apps/desktop/src/bridge/public-api.ts` 将目录操作加入白名单，并满足 `DesktopOperationCoverage` 编译期覆盖断言（宿主能力仿照 `desktopFileOperations`、`desktopUploadOperation` 单独导出）；同步 `preload/index.ts`、`renderer/desktop-client.ts`。在 `main/window.ts` 注册正式入口与冒烟入口共用的 IPC；新增 `main/` 下目录宿主文件实现原生目录对话框与目录身份读取，复用 `main/trusted-frame.ts` 校验来源。
3. 前端界面与状态：改造 `packages/react-app/src/features/workspaces/`（`workspace-editor.tsx`、`use-workspaces.ts`）与 `features/task-create/` 的任务输入提示；按 §3 接入 `state/` 各模块，feature 导出只经 `features/workspaces/index.ts`。
4. 冒烟与单测：Electron 场景加入 `apps/desktop/smoke/`（`workbench-smoke.ts`、`smoke.mjs`），检查原生选择取消、重新选择、键盘焦点及异常状态；查询键与命令流用例放 `tests/unit/`。

## 6. 测试要求

- 测试默认创建、选择后确认、重绑与撤权、未信任/不可用阻断、占用信息可见范围。
- 测试桥接拒绝非可信来源和裸路径，选择取消不产生副作用，状态同步不泄露宿主路径；白名单与 `DesktopOperationCoverage` 保持编译期通过。
- 命令流覆盖结果未知先核对原回执、幂等键复用与取消不产生变更。

## 7. 完成标准（DoD）

- [x] 固定 IPC、共享界面及能力降级通过验证。
- [x] Electron 场景覆盖正常选择、取消、键盘焦点与异常。

## 8. 验收方式

```bash
pnpm check
pnpm test:e2e:desktop
```

## 9. 实现记录

| 记录项 | 实施结果 |
|---|---|
| 实施日期、分支和提交 | 2026-12-21，分支 `feat/workspace-directory`，实现提交 `b3f6ebe`（基线 `6540dbb`）。 |
| 实际修改与关键决策 | ① 契约与客户端：`packages/contracts/src/public/workspaces.ts` 增加 `chooseDirectoryInputSchema` 及 `DirectoryChooseInput`，`internal/directory-grant.ts` 新增仅 Desktop Main 调用的 `directories.issueGrant`（校验用途与空间配对），`DirectoryGrantView` 仍只含 `grant_id`/`display_name`/`expires_at`；`packages/client/src/directory-host.ts` 定义与 `HostFiles` 并列的 `DirectoryHost.chooseDirectory`（成功返回授权视图，取消返回 `null`），`PlatformClient` 补齐 `bindDirectory`/`trustDirectory`/`setIsolationPolicy`/`directoryStatus`。② 真实宿主端口：`packages/storage/src/files/directory-host.ts` 实现 `createNodeDirectoryHost`，用 `realpath` + `stat(bigint)` 的 `dev`/`ino` 生成目录身份（拒绝无 inode 的文件系统与非目录），默认根为 `~/.mofang-ai/workspaces/<workspace_id>/`，创建时写入 `.mofang-workspace.json` 归属标记，POSIX 收紧为 `0700/0600`，Windows 通过系统 `whoami.exe`/`icacls.exe` 仅保留当前用户、SYSTEM 与 Administrators；已有无标记目录或不同所有者目录拒绝接管；`embedded.ts` 在平台 Host 装配该实现，测试/冒烟可用 `MOFANG_DIRECTORY_ROOT` 覆盖默认根。③ 状态层：`DirectoryHost` 与 `HostFiles` 并列可选注入 `platform-context.tsx`（未注入时保留旧空间流程），`queryKeys.workspaceDirectory` 归入 `workspaces` 根并在角色切换时清除，`state/command-flow.ts` 登记目录命令集合，状态文案集中在 `lib/status-presentation.ts`，目录错误文案集中在 `lib/command-error.ts`，授权过期/格式化集中在 `features/workspaces/directory-grant.ts`。 |
| 界面与交互 | `workspace-editor.tsx`：创建时提供“使用默认目录”（默认）与“选择本机目录”，名称为空或仍是上次自动填充值时自动用所选目录显示名填充（与现有空间重名时追加 ` (2)` 等后缀，截断至 64 字符，用户手动输入的名称不覆盖），原生选择取消保持原状态，授权过期提示重新选择；选定目录创建后进入“确认目录信任”阶段，展示目录名、修订 1、待确认状态、占用空间、读取/新增/覆盖/删除提示，再调用 `trustDirectory`。`workspace-directory-settings.tsx`：展示待绑定/待确认信任/已信任/目录缺失/目录不可用五种状态、目录类型/隔离策略/修订、可见占用空间列表与覆盖删除警告；支持选择/重绑（绑定后核对修订再确认信任）、撤销信任、取消选择、重新检测、核对并重试；重绑时提示将撤销旧目录写入授权。`task-composer.tsx`：显示目录信任提示，目录未信任/缺失/不可用时禁用提交。`WorkspaceEditor` 在确认阶段以独立 `Modal` key 重新挂载，保证初始焦点落在确认提示上。 |
| 前端状态与命令流程 | 目录状态查询复用 React Query，目录命令复用 `useCommandFlow` 与 `createCommandFlow`：绑定/信任命令使用幂等键，响应丢失进入待核对状态，先经 `requests.lookup` 核对原受理回执，确认已受理后读取 `directoryStatus` 重建结果，确认未受理才沿用原幂等键、更换 `request_id` 重送；绑定成功后清除待绑定凭据并刷新列表与状态；撤销信任、缺失与替换状态在界面与提交阻断中即时生效；未信任/过期/冲突等错误统一经 `formatDirectoryError`/`describeDirectoryCommandFailure` 输出并保留诊断编号。当前契约没有全局工作区事件流，目录变更在命令受理后失效查询，窗口重新聚焦或重新打开设置时自动重新查询；任务会话内的 `workspace.directory_*` 事件仍按现有时间线展示。 |
| 桌面 IPC 与安全 | `apps/desktop/src/main/directory-host.ts` 严格校验输入（拒绝裸路径、用途与空间不匹配），在 `window.ts` 注册固定通道 `mofang:directories.choose` 并复用 `isTrustedFrame` 校验窗口、主框架与来源；原生目录对话框只在 Main 打开，Main 读取真实路径与目录身份预检后通过可信 Host 通道调用 `directories.issueGrant`，返回值经 `directoryGrantViewSchema` 校验，任何宿主路径都不进入 Preload、渲染进程、错误响应或日志。`preload/index.ts` 只暴露固定 `chooseDirectory` 与目录命令方法；`bridge/public-api.ts` 白名单加入 4 个目录操作与宿主能力，`DesktopOperationCoverage` 编译期覆盖断言保持通过；非可信窗口对所有目录方法返回 `ACCESS_DENIED`，带 `path` 等额外字段返回 `MALFORMED_REQUEST`。 |
| 验证命令、结果与证据 | `pnpm check` 全绿：engines、lint、boundaries（278 源文件、0 豁免）、typecheck、构建通过，单元/契约/集成共 270 项全部通过。新增/补充用例：`tests/integration/workspace-directory-host.test.mjs` 覆盖真实 Node 目录宿主（身份稳定、同路径替换、缺失/非目录、默认目录标记与幂等、无标记/跨所有者/越界拒绝、Windows ACL 路径）、Host 内部签发与默认绑定、Desktop `chooseDirectory` 适配器（输入校验、取消无副作用、过期/失效调用、裸路径拒绝、路径脱敏、凭据消费与回执重查）；`tests/unit/workspace-directory-ui.test.mjs` 覆盖查询键、角色缓存清理、命令登记、状态/错误文案、授权过期与命令流核对/重送；`tests/contracts/workspaces-directory.test.mjs` 补充 `chooseDirectoryInputSchema` 与内部签发契约正反例。Electron 冒烟：本机环境含 `ELECTRON_RUN_AS_NODE=1` 与 Node 预加载及 PATH 中会触发沙箱策略的 Pi 包装，直接执行 `pnpm test:e2e:desktop` 受环境限制；在清理该环境变量并隔离 PATH 后执行 `apps/desktop/smoke.mjs` 全量冒烟通过，覆盖默认/重开/产物预览/工作台目录流程（创建默认与原生选择、取消、Tab 焦点与确认阶段焦点、过期授权、信任、撤销、缺失恢复、同路径替换、重绑回执丢失核对、占用提示、键盘/抽屉/布局）及重启恢复；循环任务工作台因隔离 PATH 无 Pi 1.10+ 按设计跳过，未计为通过。 |
| 偏差、未验证项及后续处理 | ① 本机未能运行真实 Pi 循环任务工作台与真实 `pnpm test:e2e:desktop` 完整路径（受环境变量与沙箱策略影响），需在具备 Pi 1.10+ 的干净环境或 CI 复跑；Windows ACL 分支已在本机验证，POSIX `0700/0600` 分支需在 POSIX 环境复核。② 当前无全局工作区目录事件推送，界面采用命令后失效与聚焦/重开重查；后续若在 T05/T09 接入工作区事件推送，应在 `state` 层统一订阅并失效目录查询。③ `setIsolationPolicy` 已进入客户端与桌面白名单，但策略切换 UI 按计划留给 T07。④ 为消除桌面冒烟中 Host 重连后立即终止新 Worker 的退出事件竞态，`apps/desktop/smoke/index.ts` 增加等待新 Worker 就绪的测试前置步骤（仅测试代码，不影响生产行为）。⑤ `MOFANG_DIRECTORY_ROOT` 仅作为测试/冒烟隔离默认目录根的显式环境覆盖，生产默认使用用户主目录。 |

> T09 复验（2026-12-22）：`env -u ELECTRON_RUN_AS_NODE pnpm test:e2e:desktop` 退出码 0，桌面冒烟全量通过（含默认目录、原生选择取消、信任/撤权/缺失/替换/重绑、键盘焦点与重启恢复），真实 Pi 1.10.0 驱动的任务工作台与网关失败/撤权/续聊/附件检查均通过，详见 [版本验收证据](../evidence/release-acceptance.md)。

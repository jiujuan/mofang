# V211-T03 宿主目录选择能力与工作空间界面

> 计划日期 2026-12-19 · 2026-12-21 重构后校准 · P1 · 状态 待实施 · [v0.2.1.1 实现任务计划](../00-Implementation-Plan.md) · [任务索引](../README.md)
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

- [ ] 固定 IPC、共享界面及能力降级通过验证。
- [ ] Electron 场景覆盖正常选择、取消、键盘焦点与异常。

## 8. 验收方式

```bash
pnpm check
pnpm test:e2e:desktop
```

## 9. 实现记录

| 记录项 | 实施结果 |
|---|---|
| 实施日期、分支和提交 | 待实施。 |
| 实际修改与关键决策 | 待实施。 |
| 界面与交互 | 待实施。 |
| 前端状态与命令流程 | 待实施。 |
| 桌面 IPC 与安全 | 待实施。 |
| 验证命令、结果与证据 | 待实施。 |
| 偏差、未验证项及后续处理 | 待实施。 |

# V01-T04 接通 Desktop IPC 与工作空间管理

> 计划日期 2026-12-14 · 状态 已实现并验证 · [MVP v0.1 实现方案](../00-Implementation-Plan.md) · [任务索引](../README.md)
>
> 前置任务为 [V01-T03](03-local-identity-and-storage.md)。
> 追踪需求 WB-001、WS-001～003、IAM-002。对应 A01、A02、A07。

## 1. 任务目标

让共享 UI 通过同一个 `PlatformClient` 列出、新建和改名当前主体的私有工作空间，重启后可查询原数据。为后续提交和事件接入提供受限传输通道。

## 2. 背景与当前问题

现有 `getStatus()` 贯穿 Main、Host 和页面。增加业务能力需要对每次调用关联窗口、会话、请求和响应，处理超时及 Host 重启，并把空间归属检查放在可信端。

## 3. 要实现的功能

- 实现 `getCapabilities()`、`workspaces.list/create/rename` 和受限的 `requests.lookup`。列表包含默认空间、修订号和稳定 ID。
- 同一创建意图只建一次，两个独立意图可创建同名空间。改名校验预期修订号。所有读取与写入按授权主体限定范围。
- 连接中断时清理待处理请求并报告可核对的错误，禁止在重新连接时自动重放写操作。

涉及 `workspaces`、`requests` 与本机会话。此任务提供共享受理键查询和写入接口，供 T06 复用。

## 4. 不在本任务范围与功能边界约束

不支持归档、删除、共享或映射用户文件夹。Preload 只暴露显式方法，禁止透传任意 IPC 通道、操作名和反序列化异常。业务方法未接通前不能宣告对应能力可用。

## 5. 实现步骤

主要落点为 `packages/platform-core/src/workspaces/`、`packages/platform-core/src/application/`、`packages/storage/src/sqlite/`、`apps/platform-host/src/embedded.ts`、`apps/desktop/src/{main,bridge,preload}/`、`apps/desktop/src/renderer/desktop-client.ts` 和 `tests/integration/workspaces.test.mjs`。

1. 编写 `workspaces-repo.ts` 与 SQLite 实现。列表按默认标记、创建时间和 ID 稳定排序。空间名去首尾空白，拒绝空值、控制字符和超长内容。
2. 在 `createPlatform()` 装配创建、查询、改名服务。创建事务绑定当前主体和受理键。更新带 owner 和 revision 条件，失败后按权限区分不可访问和修订冲突。
3. 在 Host 建立基于已注册操作的分发器，逐项校验输入和输出。主体从 T03 会话获取，诊断 ID 与请求关联。核对接口只允许查自己的受理键并复核目标资源权限。
4. Main 校验来源窗口、主框架和允许页面。把受限方法映射到 Host。对请求 ID、操作名、当前连接代际和超时进行核对，窗口销毁时清理监听器。
5. Preload 提供类型受限的桥接入口，Renderer 创建平台客户端并注入 React。保持启动状态与既有冒烟路径可用。

## 6. 测试要求

- 创建中文名空间，改名并重启，确认同一 ID 的名称和修订号正确。旧修订号改名不覆盖新值。
- 模拟响应丢失后核对原键、相同请求并发创建和同键改名内容冲突。断线时 pending 表最终为空。
- 测试伪造 owner、跨用户访问、未知方法、错误窗口、旧 Host 响应、返回值校验失败和超时。错误中不出现数据库路径、堆栈或正文。

## 7. 完成标准(DoD)

- [x] 临时库与真实 Desktop IPC 均能创建和查询空间，默认空间无重复。
- [x] 身份和修订冲突测试通过，旧连接不会污染新窗口。
- [x] 共享 UI 可只依赖客户端类型，后续业务方法能够复用同一请求关联逻辑。

## 8. 验收方式

```powershell
pnpm build
node --test tests/integration/workspaces.test.mjs
pnpm check:boundaries
pnpm test:e2e:desktop
```

为桌面冒烟加入通过桥接创建和查询临时空间的断言，核对唯一 ID 和返回值。保留调用结果与越权反例，不要求 T10 界面提前就绪。

## 9. 实现记录

| 记录项 | 实施结果 |
|---|---|
| 实施日期、分支和提交 | 2026-12-14，`main`，基于 `3d17a1e`。提交标题为 `feat(desktop): connect workspace IPC for V01-T04`。 |
| 实际修改与关键决策 | 实现当前主体的工作空间分页、新建、改名、能力查询和工作空间受理键查询。空间写入和受理记录使用同一事务。分页按默认标记、创建时间和 ID 排序。重复意图返回当前有权读取的同一空间，改名使用条件修订。 |
| Desktop IPC | Main 验证窗口、主框架和页面 URL。Host 复核本机会话并按白名单分发操作。请求按代际、操作及关联 ID 核对。Host 退出后由下一次可信调用重新连接，已发出的写入给出原键核对提示。 |
| 验证命令、结果与证据 | `pnpm check` 的构建及 56 项测试通过，其中 6 项工作空间集成测试覆盖去重、修订冲突、权限、回包丢失、过期回包、超时和窗口销毁。`pnpm test:e2e:desktop` 在 Windows Electron 验证中文空间新建、改名、受理查询、错误窗口拒绝、Host 退出重连及应用重启后的持久化。`pnpm db:generate` 无待生成变更。 |
| 偏差、未验证项及后续处理 | 回包丢失、超时和错代际通过集成测试注入复现。三栏工作台界面由 T10 落地。打包产物和非 Windows 环境待实测。 |

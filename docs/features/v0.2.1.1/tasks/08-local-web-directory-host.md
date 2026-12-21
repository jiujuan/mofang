# V211-T08 本地 Web 目录选择与信任接口

> 计划日期 2026-12-19 · 2026-12-21 重构后校准 · P5 · 状态 已实施（2026-12-22） · [v0.2.1.1 实现任务计划](../00-Implementation-Plan.md) · [任务索引](../README.md)
>
> 前置 V211-T02、V211-T03。方案依据：[R2 §2.4、§4.1、§6.5](../../../architecture/09-Workspace-Directory-and-Execution-Isolation.md)。

## 1. 任务目标

通过真实回环 Web 入口提供宿主目录选择和信任，用与 Desktop 相同的目录领域规则。

## 2. 背景与当前问题

- Desktop 通过原生对话框获取目录。Web 需要受限浏览入口、调用者会话与服务端目录句柄。
- AR-T09 已完成统一传输：`apps/platform-host/src/transports/http/index.ts` 是由 `handlers.ts` 的 `createHandlerTable`、契约 `*Http` 映射与 `operationHttpStatus` 生成路由的通用工厂；`packages/client/src/` 目前只有 `index.ts`、`host-files.ts` 与 SSE 订阅，没有 HTTP 传输或浏览器宿主；仓库也没有 Web 入口应用。

## 3. 要实现的功能

- **浏览和选择**。HTTP 仅从允许的根目录浏览，返回显示名及短期不透明目录句柄。句柄绑定会话、设备、根及目录对象身份。选择时复核并转为限定用途且适用目标的一次性凭据，由 T02 负责消费。浏览响应也仅包含获准显示信息与句柄。
- **来源和权限**。只监听回环地址。校验会话、允许的 `Host` 与浏览器来源；使用 Cookie 的写入请求实施 CSRF 防护。浏览、签发、绑定、信任及适用的变更操作均独立鉴权，服务端在 I/O 时复核目录根和物理身份。
- **客户端与启用**。新建 `packages/client/src/http/` 提供浏览器 HTTP/SSE 传输与 `DirectoryHost` 实现，复用 React 目录界面及已支持的公共操作。新建最小 Web 入口 `apps/web/`（静态页复用 `packages/react-app` 与浏览器传输）作为真实入口验证落点；真实入口验证通过才在处理器表打开正式路由并导出 OpenAPI。如果同时启用变更集 API，沿用 Desktop 的预览、幂等和权限规则。

## 4. 功能边界

限定本机 Web。云上目录和托管存储另立计划。Desktop 的 P1 继续使用原生目录选择。不按模块另建 HTTP 路由文件，所有操作继续经 `handlers.ts` 处理器表与契约映射启用。

## 5. 实现步骤

1. 在 `apps/platform-host/src/transports/http/index.ts` 通用工厂内落实目录句柄、回环地址绑定、`Host`/来源校验与 CSRF；目录操作按 `handlers.ts` 处理器表与契约 `*Http` 映射启用。
2. 新建 `packages/client/src/http/`（HTTP/SSE 传输、会话、`DirectoryHost` 浏览器实现）与最小入口 `apps/web/`，验证与 `platform-core` 领域行为一致。
3. 通过真实网页完成正常与拒绝场景，再核对 `pnpm api:export`（`apps/platform-host/src/export-api.ts`）导出的已启用路由与 `openapi.v1.json`。

## 6. 测试要求

- 覆盖未认证、错误 Host/来源、跨会话句柄、过期和重放、CSRF、越权目录与同路径替换。
- 验证浏览、选择、绑定、信任和取消的真实入口，以及响应、日志和事件脱敏。
- 核对已启用路由清单与 `operationHttpStatus` 穷举映射一致，未启用的目录/变更集路由不出现在导出中。

## 7. 完成标准（DoD）

- [x] 真实 Web 入口和 HTTP 集成证据齐备，启用清单与 OpenAPI 一致。
- [x] 未通过门禁的入口继续关闭，并记录原因。

## 8. 验收方式

```bash
pnpm check
pnpm api:export
```

记录真实回环入口的来源、会话及目录授权验收结果。

## 9. 实现记录

| 记录项 | 实施结果 |
|---|---|
| 实施日期、分支和提交 | 2026-12-22，分支 `feat/workspace-directory`；实现提交 `03c3dce`，文档随下一提交归档。 |
| 实际修改与关键决策 | 新增 `directories.browse` / `directories.select` 公共契约与 HTTP 映射；Platform Core 在内存保存 5 分钟短期不透明句柄，绑定 Cookie 会话、设备、批准根、目录规范路径及 `dev/ino` 指纹，跨会话尝试不撤销合法持有者句柄，选择先同步删除句柄再签发 T02 一次性凭据。Node 目录宿主仅遍历批准根内的真实目录，拒绝符号链接/junction、文件与越界路径，单次最多 256 项。HTTP 工厂仅在回环监听，精确校验 `Host` / `Origin` / `Sec-Fetch-Site`，写请求校验 SameSite=Strict Cookie 与 `x-csrf-token`；SSE 只作会话变更提示，权威事件仍轮询。`packages/client/src/http/` 提供浏览器传输、`DirectoryHost` 与上传适配；`apps/web/` 复用共享 React 界面与离线 Worker。 |
| 路由与契约 | `handlers.ts` 静态表启用 `GET /api/v1/directories`、`POST /api/v1/directories/select` 及工作空间、输入、任务、会话、交付、身份、工具、审批、审计等公共映射；`pnpm api:export` 生成 37 个路径，包含目录两项且不包含变更集 API（`/executions/:execution_id/changes*` 未启用）。v1 样本补充目录浏览、选择、授权与 HTTP 映射正反例，路由断言改为从静态处理器表推导并去重。查询字符串按契约数值/布尔类型解码，路径参数与命令体重复时仍执行冲突校验。 |
| 验证命令、结果与证据 | `pnpm check` 通过：eslint、依赖边界（310 源文件）、类型检查、构建；单元 164/164、契约 71/71、集成 313/313。`node --test tests/integration/local-web-directory.test.mjs` 覆盖未认证、错误 Host/Origin、跨站、CSRF、跨 Cookie 会话句柄、过期、重放、同路径替换、越权/符号链接、绑定与信任、响应与数据库/审计/事件脱敏及启用路由。`pnpm api:export` 成功。`node apps/web/smoke.mjs` 在真实 Electron Chromium 中完成取消、批准根逐级进入、选择、新建空间、绑定和确认信任，并核对数据库为 `trusted`；页面未出现宿主根路径。`pnpm smoke:web` 为可复跑入口。 |
| 偏差、未验证项及后续处理 | 当前机器 Node 为 `v22.23.4`，低于仓库要求 `>=24.15.0 <25`，pnpm 给出引擎警告但全部命令退出码为 0；发布前需在 Node 24 复跑。Web 入口使用离线 Worker，不承担真实任务执行；浏览器仅实现文件上传，产物预览/另存/复制保持 `CAPABILITY_REQUIRED`，变更集 API 按任务边界保持关闭。 |

> T09 复核（2026-12-22）：`local-web-directory.test.mjs` 5/5、`workspaces-directory.test.mjs` 契约 8/8 通过；`pnpm smoke:web` 输出 `WEB_SMOKE_OK`；`pnpm api:export` 导出稳定为 37 路径 / 39 操作，目录两项在列、变更集路由不在列，详见 [版本验收证据](../evidence/release-acceptance.md)。

# Mofang Desktop v0.1 Windows 发布验收

2026-12-15（北京时间），Windows x64，Mofang 0.1.0、Electron 45.7.0、Pi 1.10.0 和 Magpie 0.1.6378。工程检查使用 Node 24.15.0 和 pnpm 10.14.0。按[实现方案 §10](../00-Implementation-Plan.md#10-验收风险与结论)，结论为**离线通过，真实模型受限演示**。两个目标模型均有真实打包交付，已验证的 Provider 为 `agnes-cn`。

## A01–A08

| 编号 | 结果 | 验收证据 |
|---|---|---|
| A01 启动和离线历史 | 通过 | Windows ZIP 解包启动，临时 SQLite 只建立一个默认空间。用空 PATH 重启，界面显示 Pi 和 Magpie 缺失。两条真实任务均按原任务 ID 找回并通过纯文本预览和摘要核验。保持本机 Magpie 运行，重启进程通过隔离 PATH 模拟网关不可发现。 |
| A02 空间与排队 | 通过 | Windows 回环测试分别在默认和自建空间提交，验证 A 运行时同空间 B 排队与取消，工作空间、草稿、时间线和任务详情随选择隔离。文件交付集成测试核对两个同名成果在存储和重启后相互独立。 |
| A03 模型选择 | 通过 | Windows 回环测试验证 Provider 联动、绑定选择、权限限制和冷却状态。历史执行快照保持原请求路由。打包应用使用含 Pi 和 Magpie 的精简 PATH 运行，Pi 通过 Electron 内置 Node 启动。 |
| A04 幂等与取消 | 通过 | 回环测试重复提交和丢回执后核对原意图。SQLite 中 7 条受理意图对应 7 条任务。排队取消的任务未访问网关。受理集成测试核对同键异义冲突。 |
| A05 异常与停止 | 通过，错误分类有版本限制 | 注入 403、429、网关断开、进度断线和 Host 终止。执行恢复测试核对丢失停止证据、崩溃恢复、迟到回执和无重复投递。Pi 1.10.0 的无结构错误显示原因待确认，结构化权限和冷却提示由注入平台响应验证。 |
| A06 成果交付 | 通过 | 集成测试注入空答、截断、磁盘满、一次性票据失效及文件篡改。回环测试核对预览、复制文本、另存取消、写入失败和重试。两条真实成果均通过 Windows 原生对话框另存并复算 SHA-256。自动测试用注入剪贴板核对复制内容，系统剪贴板待手工复验。 |
| A07 授权与内容隔离 | 通过 | 契约与集成测试验证跨主体、伪造路由、文件路径、撤权、失效票据和文件完整性。Electron 验证执行权限撤销后隐藏历史成果，HTML、脚本、图片和本机链接按纯文本预览。 |
| A08 真实打包交付 | 受限 | Agnes 2.5 Flash 和 3.0 Flash 在 `agnes-cn` 均获得可核验成果。`agnes` 的 3.0 Flash 返回 HTTP 401，第二个 Provider 尚缺成功证据。 |

## 真实路由与文件

使用正式打包入口和临时 `userData`，每条路线在工作台明确选择 Provider 和模型后仅发送一次固定短问题。`x-magpie-session` 以执行 ID 关联网关 Trace。实际路由依据是固定账户匹配、一次尝试、请求模型和服务模型一致、无改写或回退。证据只保留路线、状态、文件大小和摘要。

| 北京时间 | 请求路由 | Magpie Trace | 平台与文件 |
|---|---|---|---|
| 03:04 | `agnes-cn/agnes-2.5-flash` | HTTP 200，1 次，服务路由与请求一致 | `runtime.finished` 正常，`Succeeded/delivered`，9 字节，原生另存摘要一致 |
| 03:04 | `agnes/agnes-3.0-flash` | HTTP 401，1 次，实际服务模型未验证 | `Failed/execution_failed`，`request_failed`，无成果 |
| 03:07 | `agnes-cn/agnes-3.0-flash` | HTTP 200，1 次，服务路由与请求一致 | `runtime.finished` 正常，`Succeeded/delivered`，9 字节，原生另存摘要一致 |

两份固定回答的原始文件和另存文件的 SHA-256 均为 `bd7e0426b770634e81a66c0b36c9fd97e93c7fc8ddfcd6a6e94d828bd6841f42`。本轮真实推理总计 3 次，请求顺序与[路由验证计划](../00-Implementation-Plan.md#102-真实路由的验证顺序)一致。

## 构建和复现

- `pnpm check` 通过，12 项单元、23 项契约和 89 项集成检查通过。`pnpm api:export` 通过，公开路径仍为 `GET /health`。`pnpm test:e2e:desktop` 通过，源码回环测试使用真实 Pi 和本机替身网关。
- `pnpm package:desktop` 与 `pnpm make:desktop` 成功。对解压后的 `Mofang.exe` 运行 `node apps/desktop/smoke.mjs <exe>`，核对应用归档、Host、Worker、迁移、Windows x64 SQLite 原生模块、启动和离线预览。
- 验收 ZIP `Mofang-win32-x64-0.1.0.zip` 为 167971184 字节，SHA-256 为 `b6fb6c98216cade7205618218c04f01b6f9e76f6547542f36448c89ec4d3cc63`。核对了 117 个 ZIP 条目，未发现本机凭据、数据库、认证配置或替身 Worker。截图留在被 Git 忽略的 `apps/desktop/out/evidence/t12/`。
- 在所选 Provider 恢复授权后，按[开发指南](../../../../DEVELOPMENT.md#windows-发布包验收)使用正式包提交一次固定问题，读回该执行的 Trace 并比对另存摘要。完整验收仍需第二个 Provider 的成功交付证据。

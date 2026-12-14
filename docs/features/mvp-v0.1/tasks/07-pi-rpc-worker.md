# V01-T07 实现隔离的 Pi RPC Worker

> 计划日期 2026-12-14 · 状态 已实施并通过离线、真实 Pi 回环和 Windows 冒烟验收 · [MVP v0.1 实现方案](../00-Implementation-Plan.md) · [任务索引](../README.md)
>
> 前置任务为 [V01-T01](01-pi-magpie-probe.md)、[V01-T02](02-public-and-worker-contracts.md)。
> 追踪需求 RT-003、RT-005～007、RT-009、EX-002、CT-004、AP-003。对应 A03、A05～A07。

## 1. 任务目标

让 Worker 接收一次已授权的执行命令，以指定的 Magpie 完整路由运行 Pi，并将可核验的开始、结束、错误和停止证据交回 Host。

## 2. 背景与当前问题

`createWorkerHello()` 当前只完成握手。Pi 的命令响应、消息事件、运行结束和进程退出各有独立语义。过早认定成功会把部分输出、拒绝或错误信息写入交付物。

## 3. 要实现的功能

- 提供可替换的进程适配器、逐行 RPC 编解码、响应关联、事件归并与退出清理。
- 实现 `start`、`interrupt`、`inspect` 和 `close`。每次执行使用独立进程、工作目录和配置。用 T01 验证的路由与配置运行。
- 通过 T02 内部协议报告规范化事实和最终文本。只在原生确实提供标识时记录原生会话或运行 ID。

Worker 只保存当前进程句柄、命令去重和临时运行数据。Host 负责永久记录。

## 4. 不在本任务范围与功能边界约束

不写 SQLite，不裁决任务终态，不给 Pi 提供读取用户文件或写入正式成果的工具。禁用所有工具、扩展、MCP、Skills 和项目上下文。用户问题放入 JSON 请求体，不能进入进程参数或启动脚本。

## 5. 实现步骤

主要落点为 `packages/runtime/src/runner/`、`packages/runtime/src/adapters/pi-rpc/`、`apps/worker/src/embedded.ts`、`tests/unit/pi-rpc.test.mjs` 与 `tests/integration/pi-worker.test.mjs`。

1. 按方案 §8 解析受信 Node 与 Pi CLI 入口。检查版本、文件所有权边界和私有目录，使用参数数组与 `shell: false`。禁止从用户项目的当前目录解析可执行文件。
2. 在每次执行目录中只写所选模型和必要配置，`baseUrl` 指向已验证 Magpie 的 `/v1`。使用 T01 核验过的 provider 重试配置，核对 `set_auto_retry` 的响应，隔离全局认证与配置。
3. 先安装 stdout、stderr、退出和超时处理器，再发送设置和 `get_state`。比对 `mofang-magpie` 及完整模型 ID，能力或模型不符时结束准备，不发送用户问题。
4. 对启动命令按代际和命令 ID 去重。仅写一次 `prompt`。解析按行分隔的 JSON，处理 UTF-8 跨块、同块多行、乱序事件、无对应命令 ID 和超长输入。stderr 独立限长脱敏。
5. 按下表将事件归并为内部报告。优先保留可信结束证据。对 `message_end` 只提取当前运行的 assistant 文本块，排除推理、工具和错误内容。
6. 对 `interrupt` 仅操作当前执行拥有的子进程。记录 `abort` 受理与确认中止的区别。终止时核对进程身份、等待退出、移除监听器并清理本次私有目录。向 Host 报告清理失败。

| Pi 证据 | Worker 报告 |
|---|---|
| `prompt` 成功且 `started` | 已启动，保留关联 ID |
| `handled` 或 `queued` | 分别报告未启动或等待真实启动，禁止推断执行成功 |
| `message_end`、`agent_end` | 暂存候选消息与结束进度，继续等稳定结束 |
| `agent_settled` 且完整、正常、非空、无中止与工具调用 | 一份正常结束证据和受限文本 |
| 明确错误、截断或意外工具请求 | 对应错误类别，禁止将半成品标为正常结果 |
| 无法证实接收或终止 | 未知，保留可供核查的信息，不再发起 prompt |

## 6. 测试要求

- 回放 T01 样本，覆盖半行、多行、乱序、重复回执、错误消息、非正常 `stopReason`、`agent_end` 后仍有工作以及空最终消息。
- 使用假 Pi 进程记录参数、环境键名、命令数量和工作目录。两个执行之间不得复用目录、会话、用户正文或进程句柄。
- 回环替身返回限流时无自动重发。重复 `start` 仍只有一次 `prompt`。停止超时、进程提前退出、旧代际中断和异常 stderr 均可诊断。

## 7. 完成标准(DoD)

- [x] 与 T01 核验的 Pi 版本和模型路由兼容，失败路径不会越过选模校验。
- [x] 正常、停止、失败、未知四类执行证据可稳定区分。
- [x] 默认自动测试无真实模型费用，结束后无本次执行遗留进程或全局配置变更。

## 8. 验收方式

```powershell
pnpm build
node --test tests/unit/pi-rpc.test.mjs tests/integration/pi-worker.test.mjs
pnpm check:boundaries
pnpm check
pnpm test:e2e:desktop
```

在具备 Pi 的环境中用真实 CLI 和回环替身再走一次完整 RPC。记录版本、最终事件顺序、请求计数与临时目录清理结果。

## 9. 实现记录

| 记录项 | 实际结果 |
|---|---|
| 实施日期、分支和提交 | 2026-12-14 · `main` · T06 基线 `d76697a` · T07 随本记录提交 |
| 实际修改与关键决策 | Worker 接通 `start/interrupt/inspect/close`，按代际、命令和执行去重。复用 T01 的 CLI 启动配置与 T05 的只读路由核对，以唯一启用账户固定请求。在当前用户的 Desktop profile 内为每次执行创建私有目录。Windows 显式覆盖运行库可能从父环境继承的 PATH 和用户目录变量。Worker 仅在复核模型和运行设置后发送一次 `prompt`。暂定模型输出预算为 4096 token，最终文本按 1 MiB 上限校验。 |
| 验证命令、结果与证据 | `pnpm build`、`pnpm check:boundaries` 和 `pnpm check` 通过，共 97 项测试。T07 独立单元与集成测试 27 项通过。Windows 的 `pnpm test:e2e:desktop` 通过，验证启动、只读探测、Host 重连及关闭。默认 `node tooling/probes/pi-magpie.mjs` 核对 Pi 1.10.0 和 Magpie 0.1.6378 通过。 |
| 偏差、未验证项及后续处理 | 本轮推理测试连接回环替身，真实 Magpie 推理及实际服务路由留待 T12。Pi 1.10.0 的限流错误缺少可信的结构化状态与恢复时间，Worker 只报告 `request_failed`。Host 持久化投递、停止与崩溃恢复由 T08 接入。 |

- 假进程验收覆盖半行、多行、UTF-8 跨块、重复回执、回执晚于事件、错误选模、无工具约束、空回答、截断、缺失稳定结束、进程退出、停止超时以及清理异常。错误选模和错误设置的 `prompt` 数均为零，重复 `start` 和 `interrupt` 各只产生一次原生命令。两个执行的进程、目录及请求正文分别核对。
- 真实 Pi 1.10.0 与回环替身在成功、429 和中断场景各收到一次精确路由请求。三条请求均携带固定账户头，工具参数为空。原生事件顺序为 `prompt.response → agent_start → message_end ×3 → agent_end → agent_settled`。中断场景随后收到 `abort.response`。三个场景均确认子进程关闭且私有目录已删除，消耗真实模型请求零次。

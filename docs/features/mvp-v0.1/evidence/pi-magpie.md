# V01-T01 Pi RPC、Magpie 与 Agnes 验证记录

2026-12-14，Windows，基线 `4907238`。累积 3 次主动真实推理，每条路由 1 次。默认发现、RPC 替身和既有路由复核均消耗 0 次真实推理。

## 安装与目录发现

| 组件 | 实测 |
| --- | --- |
| Node | 24.15.0 |
| Pi | `@earendil-works/pi-coding-agent` 1.10.0。沿 PATH 定位 npm 包，校验包清单及实际入口，用当前 Node 启动 `bin.pi`。 |
| Magpie | 0.1.6378。Windows 从 `magpie.com status --json` 获得已运行实例的地址，本次端口为 3425。回环 `/api/hello` 的名称和版本与 CLI 及状态一致。 |
| 目录 | `magpie models pi` 与 `GET /v1/models` 均列出下表五条显式路由。`agnes/agnes-2.5-flash` 缺席。`auto/*` 和路由组不进入固定候选。 |

Pi 是 Agent，Pi RPC 是 Runtime，Magpie 是 Gateway。`mofang-magpie` 是 Pi 私有配置中的兼容 API provider 名称。`agnes-cn`、`agnes` 和 `agnes-plugin` 是 Magpie Provider，Agnes Flash 版本是 Model。`model_binding_id` 是 Mofang 发布版中的稳定候选 ID，Gateway Route 是实际发送给 Magpie 的完整 `provider/model`。

## 隔离 RPC

私有 cwd、agent-dir 和环境白名单隔离配置。启动参数关闭工具、扩展、MCP、Skills、模板、主题、上下文和会话。`set_model` 与 `get_state` 核对完整 ID。`get_state` 确认自动压缩关闭。自动重试以 `set_auto_retry(false)` 成功回执、私有配置以及替身请求次数交叉验证。该版本的 `get_state` 文档未定义自动重试开关字段。

| 假网关场景 | 请求次数 | Pi 证据 |
| --- | ---: | --- |
| 只读设置和切模 | 0 | 精确 ID 从 `agnes-cn/agnes-2.5-flash` 切为 `agnes/agnes-3.0-flash`。 |
| 成功流 | 1 | `prompt` 回执为 `started`，之后 `agent_start → message_end ×3 → agent_end → agent_settled`。最终 assistant 文本非空，`stopReason=stop`，`aborted=false`。 |
| 401、403、429、额度耗尽 429、503 | 各 1 | 同一终止顺序，`stopReason=error`，`aborted=false`。RPC 错误文本含相应状态码，缺少独立结构化状态码及 `Retry-After`（替身发送 90 秒）。普通 429 和额度 429 在 RPC 层不能可靠区分。 |
| 断流、截断 | 各 1 | 均有 `agent_settled`，分别为 `error` 和 `length`，没有可交付的正常结果。 |
| 受控停止 | 1 | 长响应时发送一次 `abort`，观察到 `agent_end → agent_settled(aborted=true) → abort` 回执，最终消息为 `aborted`。两个回执分开归并。 |
| 强制结束探针持有的 Pi 子进程 | 1 | 收到进程退出，没有 `agent_settled`。探针保留未确认结果。T07 可在确认拥有的进程和退出事件后补报异常退出证据。 |

各请求均无 Pi 自动重试事件。JSONL 测试覆盖错误响应结构、未知事件诊断和命令关联不匹配。固定样本与替身可从 [测试目录](../../../../tests/fixtures/runtime/pi/) 重放。实际 Pi 端到端测试需要本表版本。

## 真实推理与实际路由

真实模式使用固定短问题、精确路由和一次性回环转发器。对指定 Provider 仅在现有账户列表恰有一个启用条目时固定该条目的路由标识。转发器最多向 Magpie 发一次流式 POST。关联会话标记只用于 Trace 核对。记录只保留允许的字段，没有账号标识、凭据、响应正文或原始日志。

| 请求路由 | CLI / API 目录 | 实测访问 | Pi 流程耗时 | Magpie 路由证据 |
| --- | --- | --- | ---: | --- |
| `agnes-cn/agnes-2.5-flash` | 可见 / 可见 | HTTP 200，收到预期最终回答 | 785 ms | Trace 一次尝试，Provider 和固定账户匹配，实际服务模型为 2.5 Flash。首次 CLI 退出 1，因为旧 Trace 解码从尝试层读取 Provider。修正后只读复核原 Trace，零次推理。 |
| `agnes/agnes-3.0-flash` | 可见 / 可见 | HTTP 401，RPC 结案为失败 | 332 ms | Trace 确认一次指定路由尝试。服务模型未验证。 |
| `agnes-cn/agnes-3.0-flash` | 可见 / 可见 | HTTP 200，收到预期最终回答 | 660 ms | Trace 一次尝试，Provider 和固定账户匹配，实际服务模型为 3.0 Flash。 |
| `agnes-plugin/agnes-2.5-flash` | 可见 / 可见 | 授权与推理未验证 | — | 实际路由未验证。 |
| `agnes-plugin/agnes-3.0-flash` | 可见 / 可见 | 授权与推理未验证 | — | 实际路由未验证。 |

三次真实请求均返回 `prompt started`，随后有 `message_end`、`agent_end` 和 `agent_settled(aborted=false)`。成功项的 `stopReason=stop`，401 为 `error`。本次 Trace 各记录一次尝试，未出现回退、重写或换账号。真实 403、429、额度耗尽、RPM、TPM 和重置时刻未验证。不可见的网关上游内部行为超出本次证据范围。

T05 可用 401、403、429、额度和断流替身开发。401 后由用户检查对应 Magpie 配置并重新核对，受限路由保留历史记录。明确受限时使用可信 HTTP 状态与作用域。只有网关提供可信恢复时间时才记录额度恢复时刻。T12 保留跨 Provider 成功与打包应用交付验收。

## 模型目录后续接入（2026-12-15）

本机 Magpie 0.1.6378 的 `DeepSeek` 提供方可列出四条显式路由，Mofang 已将其加入 Pi 受控候选，顺序如下；原有 Agnes 候选保留，以支持已固定旧版本的历史任务。

| 顺序 | Gateway Route | 显示名 |
| ---: | --- | --- |
| 1 | `deepseek/deepseek-flash` | DeepSeek-V4.1-Flash |
| 2 | `deepseek/deepseek-v4-flash` | DeepSeek V4 Flash |
| 3 | `deepseek/deepseek-v4-pro` | DeepSeek V4 Pro |
| 4 | `deepseek/deepseek-v4-pro[1M]` | DeepSeek V4 Pro [1M] |

`deepseek-v4-pro[1M]` 含方括号，模型 ID 与网关路由契约因此允许字面方括号，但仍拒绝斜杠、空白等字符，且 `auto/*` 与路由组继续排除。默认策略的 `default_binding_id` 指向第一条。只读发现确认四条路由均在 CLI 与 `/v1/models` 中可见、路由为 `exact`；本次接入未做真实推理验证。

## 协议依据

- Pi 1.10.0 安装包内的 `docs/rpc.md`、`docs/rpc-commands.md`、`docs/json.md`、`docs/cli.md`、`docs/models-configuration.md`、`docs/settings.md`。公开源码见 [Pi](https://github.com/earendil-works/pi)。
- Magpie 0.1.6378 的本机 `status --help`、`models --help` 和公开版本源码中的回环身份、账户固定和路由 Trace。公开源码见 [Magpie](https://github.com/yetone/magpie/tree/v0.1.6378)。

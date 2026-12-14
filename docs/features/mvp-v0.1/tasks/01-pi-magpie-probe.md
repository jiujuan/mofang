# V01-T01 验证 Pi RPC、Magpie 和 Agnes 访问条件

> 计划日期 2026-12-14 · 状态 探测已交付，真实跨 Provider 受限 · [MVP v0.1 实现方案](../00-Implementation-Plan.md) · [任务索引](../README.md)
>
> 本任务可独立开始，无前置任务。
> 追踪需求 RT-003、RT-005～007、CT-004。对应 A03、A05、A08。

## 1. 任务目标

提供一个可复现的探测程序，让开发者在不消耗推理额度的情况下核对 Pi 安装、RPC 能力和 Magpie 候选路由，并能按指定路由单独做真实验证。

## 2. 背景与当前问题

本机曾用 Pi 1.10.0 验证过带斜线的模型 ID 和 RPC 设置，Magpie 0.1.6378 也列出了两个目标模型。当前还缺少可重复运行的仓库探针、真实推理、错误传播和路由一致性证据。若不先验证，容易把目录可见误报为账号可用。

## 3. 要实现的功能

- 默认只读探测。输出版本、协议能力、候选路由和脱敏失败原因。区分未安装、未启动、不兼容、可见但未验证、已验证及受限。
- 离线 RPC 对接一个本机假网关，验证完整路由、最终事件、错误、自动重试关闭与中断行为。
- 真实模式每次只接受一个允许的精确路由，执行一个固定短问题，关闭自动重试。输出结论、请求次数和可观察的实际路由依据。

数据范围仅包含测试样本和脱敏证据，不写产品库。

## 4. 不在本任务范围与功能边界约束

不修改全局 Pi、Magpie 模型设置或授权文件，不读取上游密钥。禁止默认发起真实推理、寻找额度上限或自动切到其他提供方。本任务不承担业务调度和 UI。

## 5. 实现步骤

主要落点为 `tooling/probes/pi-magpie.mjs`、`tests/fixtures/runtime/pi/`、`tests/integration/pi-probe.test.mjs` 和本目录上级的 `evidence/pi-magpie.md`。这些文件由本任务新增。

1. 核对 Node、Pi 和 Magpie 版本，记录 Windows 可用的可信 Node 与 CLI 包入口解析方法。在独立临时目录运行，退出后清理。不要依赖开发时的 PowerShell 包装脚本。
2. 用 `magpie status --json` 定位回环端点。验证服务身份，比较 `/v1/models` 与 `magpie models pi`，仅保留两个目标模型和显式 Provider。记录 `agnes` 未列出 2.5 等实际差异。
3. 按方案 §8 写私有 `models.json` 和 `settings.json`，禁用扩展、工具、自动重试及上下文注入。先向回环替身验证 `get_state`、`set_auto_retry` 和模型切换回执。
4. 由替身记录一次请求的模型 ID、次数与是否流式。返回固定成功、429、403、断流和长响应，核对哪些状态码、头和错误信息能通过 Pi RPC 到达 Worker。保存最小可重放事件序列。
5. 实现单独的 `--live --route` 入口。用无敏感数据的固定问题验证真实链路。检查网关回退、重写和重试的可观察证据。无法核实实际路由时明确标注。

## 6. 测试要求

- 默认模式对真实 `/v1/chat/completions` 或其他推理接口的调用数为零。缺包、无网关、非回环地址和无效 JSON 均有明确结果。
- 假网关验证 `provider/model` 未被截断，`auto/*` 不被接受。模拟限流时一次意图只有一次出站尝试。
- 记录 `prompt`、`message_end`、`agent_end`、`agent_settled` 之间的实际顺序，分别覆盖正常、取消与报错。若版本不满足设计，先更新兼容矩阵和 T07 映射。

## 7. 完成标准(DoD)

- [x] 默认发现完成，记录 Node 24.15.0、Pi 1.10.0、Magpie 0.1.6378，并验证离线样本。
- [x] 五条路线均已记录。两条 `agnes-cn` 成功，一条 `agnes` 返回 401，两条 `agnes-plugin` 未验证真实访问。
- [x] 受限场景使用回环替身验证。T12 保留跨 Provider 成功和打包应用交付验收。

## 8. 验收方式

在根目录运行本任务新增的脚本和测试。

```powershell
node tooling/probes/pi-magpie.mjs
node --test tests/integration/pi-probe.test.mjs
```

仅在允许使用相应账号额度时单独执行下列真实验证，每次核对一条路由。

```powershell
node tooling/probes/pi-magpie.mjs --live --route agnes-cn/agnes-2.5-flash
node tooling/probes/pi-magpie.mjs --live --route agnes/agnes-3.0-flash
```

保存脱敏版本矩阵、替身请求计数、真实验证结论与受限原因。真实请求未执行时不得填写成功。

## 9. 实现记录

| 记录项 | 实际结果 |
|---|---|
| 实施日期、分支和提交 | 2026-12-14，`main`，基线 `4907238`。工作区交付。 |
| 实际修改与关键决策 | `tooling/probes/pi-magpie.mjs` 和 `pi-rpc.mjs` 提供只读发现、隔离 Pi 和单次真实模式。`tests/fixtures/runtime/pi/`、`tests/unit/pi-probe.test.mjs` 和 `tests/integration/pi-probe.test.mjs` 验证请求数、终止时序、拒绝和断流。 |
| 验证命令、结果与证据 | 默认探测通过，真实推理 0 次。专项集成 15 项通过。`--live --route` 共执行 3 条，每条外发 1 次，2 次收到预期回答、1 次 HTTP 401。首条命令的 Trace 解码偏差用只读方式复核。详见 [Pi 与 Magpie 证据](../evidence/pi-magpie.md)。 |
| 偏差、未验证项及后续处理 | 固定路由使用短生命周期的回环转发器，核对 Magpie 状态、唯一启用条目、HTTP 和关联 Trace。兼容性结论限于实测版本。真实限额和插件路由未验证，T05 和 T07 可使用离线替身，T12 核对跨 Provider 成功。 |

# 大模型回答界面：问题诊断与架构评估

> 2026-12-22 · 分析稿 · 诊断、方案与实施计划；P0 落地记录见 [03 号文档](./03-p0-implementation-plan.md) §7，P1 见 [04 号文档](./04-p1-implementation-plan.md) §7，ADR-0006 见 [05 号文档](./05-adr-0006-implementation-plan.md) §8。

本目录记录对中栏回答界面三项体验问题的取证与改进方案，以及对 [ADR-0003 助手对话视图、文档面板与 Agent-UI 协议选型](../../ADR/ADR-0003-Assistant-Conversation-Panel-and-Agent-UI-Protocols.md) 的重新评估。

## 结论摘要

1. **长回答报「执行失败」**的直接原因是 Pi 适配器把单次输出上限硬编码为 16,384 tokens，模型返回 `stopReason: 'length'` 即判 `stream_incomplete` 失败。彻底解决需要「输出预算由 plan 下发 + 长度触发自动续写 + 兜底不误报失败」三层，不能只调大一个数字。
2. **不是打印机流式**的根因不在传输层：流式事件通路已贯通，被「中栏不跟随滚动」「运行中整篇文档回填覆盖」「120 ms / 2 KB 合并窗口」三处抵消。
3. **回答不自动向下滚动**是因为中栏滚动容器 `.workbench-history` 没有任何跟随逻辑。
4. **ADR-0003 的核心判断仍成立，但两条前提已过期**：本地 Web 已回环监听并落地 SSE 提示流，多引擎与工具/审批契约已存在。不应为这三项问题引入 AG-UI，也不应把桌面端提示从 IPC 改成 SSE；应发 ADR 修订并补齐 `assistant.*` 的消息边界事件。
5. **续聊中 DSML 工具标记原文外泄**：DeepSeek-V4.1-Flash 带原生工具调用习惯，但 Pi 曾以 `--no-tools` 启动且请求 `hasTools: false`，DSML 以普通文本回流并被 P0 的 `length` 兜底当正常回答交付。根治已按「放开受控工具」落地 M0+M1+M2+M3：`engines.toml` 声明 `tools = "native"`，`pi-probe-rpc.ts` 以 `--tools read,bash` + 注入前置闸门原子生效，默认 Pi 预设绑定 `fs.read` 并在前置闸门对 `bash` fail closed；续聊上下文同时前置能力边界说明并清洗 `outcome_notice` 残留的伪工具标记，见 [06 号文档](./06-controlled-pi-tools-implementation-plan.md) §4 M2 与 §8。

## 文档索引

- [01 · 回答界面三问题诊断与改进方案](./01-answer-streaming-diagnosis-and-plan.md) — 三个问题的根因、代码证据、分层方案、实施顺序与验证口径。
- [02 · ADR-0003 重新评估与改进建议](./02-adr-0003-reassessment.md) — 历史前提与现状对照、SSE / AG-UI 评估、重估触发条件核对与修订建议。
- [03 · P0 实施方案计划](./03-p0-implementation-plan.md) — 四项 P0 工作的模块边界、文件清单、关键实现约束、测试计划与风险。
- [04 · P1 实施方案计划](./04-p1-implementation-plan.md) — 流式粒度、打字机渲染与同会话自动续写的文件清单、实测门禁、测试计划与风险。
- [05 · ADR-0006 实施方案计划与执行任务规划](./05-adr-0006-implementation-plan.md) — ADR-0003 修订、`assistant.*` 消息边界契约演进、ADR6-T1..T5 任务拆分与验收门禁。
- [06 · 放开 Pi 受控工具实施计划](./06-controlled-pi-tools-implementation-plan.md) — 根治 DSML 外泄：`engines.toml` / `pi-probe-rpc.ts` 开关、Pi 扩展前置闸门、桥接映射与平台策略对齐；§8 记录 M0+M1+M2+M3 落地结果。

## 关联文档

- [ADR-0003 助手对话视图、文档面板与 Agent-UI 协议选型](../../ADR/ADR-0003-Assistant-Conversation-Panel-and-Agent-UI-Protocols.md)
- [ADR-0005 已落地的设计偏离](../../ADR/ADR-0005-Landed-Design-Deviations.md)
- [ADR-0006 助手事件边界与传输口径澄清](../../ADR/ADR-0006-Assistant-Event-Boundaries-and-Transport-Clarification.md)
- [公共 API 契约与多传输](../../ADR/ADR-0001-Public-API-Contracts-and-Multi-Transport.md)
- [开发与协作指南](../../../AGENTS.md)

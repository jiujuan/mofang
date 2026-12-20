# V21-T09 未完成轮次的续接上下文

> 日期 2026-12-18 · 状态 已完成（桌面端到端冒烟未验证） · [v0.2.1 实现任务计划](../00-Implementation-Plan.md) · [任务索引](../README.md)

## 1. 问题

第一轮执行中途失败后，用户在续聊输入框输入「继续」，模型收到的上下文只有 `[user]\n<原始任务>\n\n继续`，于是把原任务从头重做一遍。

根因不在意图识别（平台没有独立的意图识别层），而是上下文缺失：

- `packages/platform-core/src/execution/execution-control.ts` 的 `applyRun` 只在 `outcome === 'normal'` 时写入 assistant 消息，`Failed` / `TimedOut` / `Interrupted` 终态不留下任何历史消息。
- `assembleTurnContext` 只装配 `messages` 表，已流式生成的 `assistant.answer` 进度与失败码只存在事件表里，不进入下一轮上下文。
- Pi（`--no-session`）与 Codex（`thread/start`）每轮都是全新原生会话，历史完全依赖平台拼接。

## 2. 改动

- **消息类型**：`messages` 表新增 `kind` 列（`answer` / `outcome_notice`，默认 `answer`，迁移 `0011_message_kind.sql`）；公共 `sessionMessageSchema`、`timelineMessageSchema` 与内部 `turnContextViewSchema` 增加可选 `kind` 字段，保持向后兼容。
- **结果提示写入**：新增 `execution/outcome-notice.ts`，在 `applyRun` 对失败、超时、停止终态同事务写入 `kind = 'outcome_notice'` 的 assistant 消息，内容包含失败阶段、原因码与已流式生成的部分回答（脱敏并截断到 4 KiB）；同一轮重试成功时覆盖为真实回答，再次失败时刷新提示。`Unknown` / `NeedsAttention` 仍被续聊门禁挡住，不写提示。
- **上下文与重试隔离**：上下文装配读取消息 `kind`；`loadTurnContextView` 过滤当前轮的 `outcome_notice`，避免同轮重试把上一次失败的提示带入 prompt；续聊轮次则把上一轮的提示作为历史消息进入快照与只读视图。
- **引擎提示词**：`packages/runtime/src/adapters/context.ts` 把提示历史渲染为 `[assistant · 本轮未完成]`；当用户消息是短续接指令（如「继续」「接着做」「continue」）且最后一条 assistant 历史是 `outcome_notice` 时，在用户消息前追加平台说明，要求基于失败原因与已生成内容接着完成、不要从零重做。用户消息原文不改写。
- **后续补充（防主题混淆）**：多轮提示的当前消息统一标记为 `[user · 本轮问题]\n<原文>`，与历史消息的角色标签区分；历史 assistant 回答超过 400 字符时只保留开头并标注「历史回答已省略」，避免上一轮结论被弱模型误当作本轮主题。`outcome_notice` 仍完整保留以维持续接能力。
- **界面**：对话区不把 `outcome_notice` 当作回答展示；续聊输入框在上一轮失败/超时/停止后提示「发送后会带着失败原因和已生成内容继续；如需从头重跑本轮请点「重试」」。

## 3. 验证

- 单元：`tests/unit/continuation-context.test.mjs` 覆盖提示文本、脱敏、截断、续接指令识别与 Pi / Codex 提示词渲染。
- 契约：`tests/contracts/mvp.test.mjs` 覆盖 `kind` 正反例；`pnpm api:export` 无路由变化。
- 集成：`tests/integration/execution-recovery.test.mjs` 覆盖失败/停止终态写入提示、下一轮上下文快照包含提示、同轮重试不带入提示且成功后被回答替换；`local-storage.test.mjs` 覆盖 0010 升级到 0011 时历史消息默认 `answer`。
- 未验证：桌面端到端冒烟未运行。

# 单用户审批级别（只读 / 自动 / 完全访问）

> 实施日期 2026-12-20 · 分支 `build/single-user-approval` · 取代 v0.2.2 计划中「单账户下高风险操作禁止自批」的范围约束
>
> 产品前提：本地优先（local-first）、单用户先跑通全部功能、同一本地账户持有多个角色（`Member` / `Builder` / `Approver` / `Admin`）。参考 Codex 的三档权限模式，由用户为每一次任务提交选择审批级别。

## 1. 决策与档位

| 档位 | `approval_level` | 行为 |
|---|---|---|
| 只读 | `read_only` | 读取类工具（`fs.read`）直接允许；通过全部参数与路径校验的写入（`fs.write`）和命令（`shell.exec`）一律要求本人确认 |
| 自动（默认） | `auto` | 沿用 Agent 发布的 `approval_mode` 与工具风险等级：低风险读写按模式决定，高风险工具在 `required` 下要求确认、`none` 下拒绝 |
| 完全访问 | `full_access` | 已登记、启用且绑定、通过参数 / 路径 / 命令白名单校验的调用直接执行，不再生成确认请求 |

- 选择位置：新建任务与续聊输入区（`ApprovalLevelPicker`），随 `tasks.submit` / `tasks.continue` 提交；缺省视为 `auto`，兼容旧调用方。
- 固定时机：级别写入该次执行的固定策略快照 `tool_policy.approval_level`；同一轮重跑沿用原快照；旧快照缺少该字段时按 `auto` 解释。
- 档位只决定「是否需要确认」，**不改变硬边界**：未登记 / 停用 / 未绑定工具、非法参数、凭证字段、越界路径、宿主路径、符号链接、非白名单命令在任何档位下仍拒绝。

## 2. 审批与角色规则

- 单用户可批准或拒绝本人发起的请求（含高风险工具调用）：本人请求使用 `approval.confirm`，四个角色均持有。
- 审批**他人**发起的请求仍需 `approval.review`（`Approver` / `Admin` 持有），留给后续多账户 / 团队模式。
- 决定继续写入审计：操作者、活动角色、对象、结果与原因码；审计不包含任务正文、凭据、宿主路径或原始参数。
- `SELF_APPROVAL_FORBIDDEN` 保留在公共错误码枚举中以避免破坏兼容，但本人批准自己的请求不再返回该错误。

## 3. 契约与实现位置

- 公共契约：`packages/contracts/src/public/tools.ts` 新增 `approvalLevelSchema`、`defaultApprovalLevel`；`submitTaskSchema` 与 `continueTaskSchema` 增加可选 `approval_level`（`v1` 样本同步）。
- 内部快照：`toolPolicySnapshotSchema` 增加可选 `approval_level`；`application/pi-catalog.ts` 在解析绑定时写入，提交 / 续聊 / 重跑分别保存、重新固定或复制快照。
- 策略引擎：`governance/tool-policy.ts` 接收 `approvalLevel`，在全部硬校验之后按档位给出 `allow` / `require_approval` / `deny`；`execution/tool-approval.ts` 从固定快照读取。
- 审批授权：`identity/approval-policy.ts` 按「本人 → `approval.confirm`，他人 → `approval.review`」裁决；`application/approvals.ts` 与既有审批流程不变。
- 界面：`packages/react-app/src/ui/approval-level-picker.tsx` 供新建任务与续聊输入区复用；角色能力矩阵与权限页文案同步新口径。
- 幂等哈希：`approval_level` 仅在显式提交时加入请求哈希，旧请求的已存哈希保持不变。

## 4. 文档与后续

- 更新 `docs/features/v0.2.2/ui-design.md` 的原则、§2.3 能力矩阵、§3.3 确认卡片、§4.5 权限页与 §7 边界说明。
- v0.2.2 任务 03 / 05 / 06 的原始范围决策保留为历史记录，顶部补注指向本文。
- 角色矩阵从能力表派生、命令流程统一、状态清理等结构改动仍按 `docs/features/arch-refactor/03-Refactor-Plan.md` 的 AR-T14 在 `build/arch-refactor-t14` 实施。

## 5. 验证

- `pnpm check`（lint、边界、类型检查、构建、单元 / 契约 / 集成测试）待回填结果。

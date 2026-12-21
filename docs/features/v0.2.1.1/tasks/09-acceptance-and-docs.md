# V211-T09 端到端验收与文档同步

> 计划日期 2026-12-19 · 2026-12-21 重构后校准 · 发布门禁 · 状态 已实施（2026-12-22） · [v0.2.1.1 实现任务计划](../00-Implementation-Plan.md) · [任务索引](../README.md)
>
> 前置 V211-T01 至 V211-T08。方案依据：[R2 §7–§8](../../../architecture/09-Workspace-Directory-and-Execution-Isolation.md)。

## 1. 任务目标

核对实际启用的目录、执行、回写和 Web 组合，验证跨任务交付并归档证据。

## 2. 背景与当前问题

- T01–T08 分阶段验收，最终需确认兼容、授权、双引擎和异常恢复能一起工作。
- 架构重构后已有 CI（`.github/workflows/ci.yml` 两个 Windows 作业），桌面端到端测试位于 `apps/desktop/smoke/` 并通过 `pnpm test:e2e:desktop` 运行；AR-T15 已对齐架构 01–08 与 ADR-0004/0005，本次不需重复同步。

## 3. 要实现的功能

- **Desktop 与兼容**。用 Electron 验证默认目录、原生选择/取消、信任与重绑、键盘焦点和异常显示。临时库验证新建与从 0015 升级，核对旧样本、旧回执、旧任务历史和签发/消费逻辑；迁移与表数用 `tests/support/migration-schema.mjs` 推导核对。
- **真实引擎及仓库**。记录 Codex、Pi、系统、适配器与实际许可范围，验证 `WS-004`、`MVP-17`、输入只读和每轮候选输出隔离。用真实临时仓库验证引用和仅文件回写；复验跨空间串行准入。未通过的组合保持不开放并注明表现；引擎缺失按设计跳过并记录，不计为通过。
- **回写与恢复**。验证逐轮确认、两轮同一文件、外部修改、删除冲突、旧授权、故障中断、重复提交及恢复结案。以实际文件副作用和持久化记录为准，含 `WORKSPACE_RECOVERY_REQUIRED` 与恢复事件。
- **Web 与文档**。复核 T08 的真实回环、身份及来源证据和启用路由。按已交付行为同步 [09 方案](../../../architecture/09-Workspace-Directory-and-Execution-Isolation.md)（T02/T05 校准后的 §4.1 与 §8）、`docs/data/01-Database-Schema.md`、产品 `docs/product/05-Test-and-Acceptance.md`、导出的 `openapi.v1.json` 与本目录 README、00 计划任务状态及各任务 §9；不重复改写已由 AR-T15 对齐的架构 01–08 与 ADR。

## 4. 功能边界

使用临时目录、仓库和数据库。证据记录系统/引擎版本、命令、结果和剩余风险。外部模型连通性限制明确记录；可验证的真实引擎隔离是启用文件访问能力的条件。

## 5. 实现步骤

1. 汇总各任务证据，运行跨任务回归，补示例和手动验证；桌面到端按 `apps/desktop/smoke/` 与 `pnpm test:e2e:desktop` 执行，CI 运行记录可直接作为证据。
2. 对照发布能力逐项关闭待办或记录未启用条件。
3. 按 §3 的文档清单核对相对链接、命令和实现事实，更新本目录任务状态。

## 6. 测试要求

- 桌面端到端、契约、迁移、并发、回写恢复和真实 Web 检查覆盖已启用能力。
- 真实双引擎、临时仓库和 Web 与测试替身的证据分别标注；必要的启用条件实测通过。
- `pnpm check` 边界检查保持零基线豁免，`pnpm db:generate` 无待处理 schema 变更。

## 7. 完成标准（DoD）

- [x] 版本验收矩阵和脱敏证据齐全，明确启用与未验证范围。
- [x] ADR、产品验收、数据、接口和本目录任务状态与实现一致。

## 8. 验收方式

```bash
pnpm check
pnpm test:e2e:desktop
pnpm api:export
pnpm db:generate
```

核对生成 SQL 与 OpenAPI，并记录真实引擎与 Web 验收。

## 9. 实现记录

| 记录项 | 实施结果 |
|---|---|
| 实施日期、分支和提交 | 2026-12-22，分支 `feat/workspace-directory`，基线 `03c3dce`（T08）；桌面试探与样式修复（`apps/desktop/smoke/*`、`packages/react-app/src/styles/app.css`）、验收补测（`tests/integration/*`）与文档/证据分提交归档。 |
| 实际修改与关键决策 | ① 验收补测：`migration-workspace-directory.test.mjs` 新增从 0015 升级用例（0014 目录行转版本与授权、旧指纹投影 `untrusted`、`direct→parallel`、`mode='direct'→NULL`、旧凭据丢弃、旧请求/任务/会话/轮次/变更集保留、`failure_phase='workspace'→'preparation'`、升级后新签发凭据只可消费一次），并把原“0013”用例标题校准为“上一修订升级”；`workspace-changes-apply.test.mjs` 扩至 6 项（补删除确认与 `deleted`/`modified` 冲突裁决、预览后撤权旧授权阻断、恢复期间 `WORKSPACE_RECOVERY_REQUIRED` 与 `execution.changes_recovery_required` 事件断言）。② 冒烟修复：查明 T04–T07 记录的桌面失败源于测试过期断言——`checks.ts` 未信任输入缺 4 个 T05 变更集操作、旧空间经任务提交后已惰性绑定默认目录而断言仍要求 `pending_binding=true`；`workbench-smoke.ts` 未适配 8566ed2 展开态 rail 入口；`task-smoke.ts` 附件文案与契约不一致；另修复真实样式回归：`.workbench-sidebar-header` 需与滚动区一致使用 5px 自定义滚动条宽度。③ 证据与文档：新增版本验收矩阵与脱敏证据，修正 09 方案示意 SQL、契约口径与风险状态，补数据库与产品验收记录并同步任务状态；未改动 Desktop 信任判定与生产逻辑。 |
| 冒烟与回归结果 | `pnpm check` 退出码 0：引擎检查、ESLint、依赖边界 `Checked 310 source files (0 baseline exemptions)`、类型检查与构建通过，单元 164/164、契约 71/71、集成 316/316，无跳过或 todo。`env -u ELECTRON_RUN_AS_NODE pnpm test:e2e:desktop` 退出码 0，日志核对 9 段检查（产物 IPC、工作台目录全流程、三种布局、恢复/草稿/冲突/键盘、重启恢复、任务工作台提交至导出、网关失败与撤权、续聊/附件/逐轮交付/抽屉、重启后任务与时间线）。`pnpm smoke:web` 退出码 0（`WEB_SMOKE_OK`）。定向：迁移 4/4、回写 6/6、引擎/worktree/串行/本地 Web 五文件 29/29（0 跳过）。`pnpm api:export` 后 `openapi.v1.json` 无差异（37 路径 / 39 操作）；`pnpm db:generate` 无待处理变更；迁移 19、业务表 43 由 `migration-schema.mjs` 推导。 |
| 文档同步清单 | [09 技术方案](../../../architecture/09-Workspace-Directory-and-Execution-Isolation.md) §3.2（表结构与 0014–0018 迁移处置）、§4.1（目录与变更集命令实际形态、启用路由）、§8（支持矩阵与文档同步状态）；[数据库设计](../../../data/01-Database-Schema.md) §1、§2.1、§5 `slot_holds`、§5.1 与 §10；[产品验收方案](../../../product/05-Test-and-Acceptance.md) 状态说明与 §7 版本验收记录；[README](../README.md)、[00 实现计划](../00-Implementation-Plan.md)、[路线图](../v0.2.1.1-dev-roadmap.md) 进度；T03–T08 §9 复验注记；[v0.2.1.1 发布验收证据](../evidence/release-acceptance.md)；`apps/platform-host/openapi.v1.json` 复核稳定。未改写已由 AR-T15 对齐的架构 01–08 与 ADR。 |
| 验证命令、结果与证据 | 命令读数见 [§5 证据表](../evidence/release-acceptance.md#5-命令结果与脱敏)；验收矩阵与需求映射见 [§2](../evidence/release-acceptance.md#2-验收矩阵)，真实引擎许可范围见 [§3](../evidence/release-acceptance.md#3-真实引擎与许可范围)，回写与恢复副作用见 [§4](../evidence/release-acceptance.md#4-回写与恢复证据明细)。环境：Windows 10.0.26300.9974 x64、Node v22.23.4（低于仓库要求 24.15.0）、pnpm 10.14.0、Git 2.55.0.windows.3、Electron 45.7.0、Pi 1.10.0、Codex 0.171.0（`@openai/codex`）。 |
| 偏差、未验证项及后续处理 | ① 真实模型推理未执行（未取得路由授权/额度，Pi 用本地网关替身、Codex 仅到 `thread/start`、桌面任务工作台用网关替身驱动真实 Pi 运行时），不计为真实双引擎推理通过。② 文件编辑保持关闭：Pi `--no-tools`、Codex `sandbox: read-only`，`workspaceWriteSupported=false`，要求写入在准备阶段以 `WORKSPACE_EDIT_UNSUPPORTED` 拒绝。③ 变更集 HTTP 未启用（不在 OpenAPI，仅 Desktop IPC）；本地 Web 使用离线 Worker，产物预览/复制/另存为 `CAPABILITY_REQUIRED`，仅支持上传。④ 未提交改动三选一、撤权后 Git 管理数据单独授权清理、worktree 差异提示与真实 hook 执行路径未实现（保持 T06 记录）。⑤ 全部实测在 Windows x64 与 Node 22.23.4 完成，POSIX 分支、长路径与占用文件语义未在 POSIX 环境验证；发布前需在 Node 24 与干净 CI 复跑 `pnpm check` 与桌面冒烟（CI 无本次实跑记录）。⑥ 需清除宿主注入的 `ELECTRON_RUN_AS_NODE=1` 才可运行 `pnpm test:e2e:desktop`。 |

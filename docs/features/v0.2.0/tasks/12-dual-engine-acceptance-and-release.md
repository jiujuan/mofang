# V02-T12 双引擎验收、迁移与发布

> 计划日期 2026-12-15 · 状态 待开始 · [v0.2.0 实现任务计划](../00-Implementation-Plan.md) · [任务索引](../README.md)
>
> 前置任务为 [V02-T05](05-minimal-agent-release.md)、[V02-T11](11-workbench-multiturn-and-attachments.md)。
> 追踪需求 MVP-16、MVP-21、MVP-22、MVP-23、C11。对应发布验收报告。

## 1. 任务目标

完成 v0.2.0 双引擎、多轮、附件、并发、停止与迁移的端到端验收，补齐 v0.1 遗留的第二个 Provider 401 证据或明确记录缺口，输出 Windows 打包与试点证据。

## 2. 背景与当前问题

路线图 §8 验收要点与产品验收 MVP-16、MVP-21 ~ MVP-23、C11 要求双引擎、附件、多轮、并行、停止及迁移。v0.1 A08 受限：`agnes/agnes-3.0-flash` 返回 HTTP 401，缺第二个 Provider 成功证据。

## 3. 要实现的功能

- **离线回归**：并发、撤权、核查、重传、恢复与迁移的故障注入测试。
- **双引擎真实交付**：Codex 与 Pi 各走通文件与会话入口，能按执行停止并查本轮文件来源。
- **迁移验证**：旧单轮任务迁移为首轮，原标识与文件保持可读（C11）。
- **打包与冒烟**：`pnpm package:desktop`、`pnpm make:desktop` 与 `apps/desktop/smoke.mjs`。
- **遗留缺口**：补齐第二个 Provider 401 的成功证据，或明确记录授权缺口与未验证项。
- **文档更新**：验收报告、README 与路线图状态同步。

## 4. 不在本任务范围与功能边界约束

不替代 V1.1 / V1.2 验收；不做超出必要范围的真实压测；不提交凭证、用户正文、原始日志或真实数据库；未核实项保留为未验证，不得用别名补足覆盖。

## 5. 实现步骤

主要落点为 `docs/features/v0.2.0/evidence/`、`tests/`、`tooling/probes/`、`apps/desktop/smoke.mjs`、`docs/features/v0.2.0/README.md`、`docs/features/v0.2.0/v0.2.0-dev-roadmap.md`。

1. 汇总各任务 DoD 与测试结果，建立 MVP-16 / 21 / 22 / 23 / C11 的用例映射。
2. 执行离线回归与迁移验证，保存脱敏证据。
3. 执行 Windows 打包、冒烟与真实双引擎验收。
4. 核对并补齐第二个 Provider 证据或记录缺口。
5. 输出验收报告并同步文档状态。

## 6. 测试要求

- 默认空间与自建空间各两个任务实际重叠运行，停止互不影响（MVP-16）。
- 双引擎各跑通一次会话与文件交付，全程一个任务号、会话号，各轮执行号不同（MVP-21）。
- 刷新 / 重启后续聊、回执丢失、重复发送与上一轮待确认场景通过（MVP-22）。
- 同任务两轮同名文件可分别核验，第三轮失败时旧版仍可下载，重传不增加模型调用（MVP-23）。
- 迁移旧单轮任务后标识与文件保持可读，旧停止不作用于新执行（C11）。

## 7. 完成标准(DoD)

- [ ] MVP-16、MVP-21 ~ MVP-23、C11 有可核查证据。
- [ ] Windows 打包与冒烟通过，验收报告与文档状态同步。
- [ ] 第二个 Provider 401 已补齐证据或明确记录缺口。

## 8. 验收方式

```powershell
pnpm check
pnpm test:e2e:desktop
pnpm package:desktop
pnpm make:desktop
node apps/desktop/smoke.mjs ./apps/desktop/out/Mofang-win32-x64/Mofang.exe
```

真实推理验证须显式开启并确认所选路由的授权和额度，逐条记录版本、时间、操作与脱敏结果。

## 9. 实现记录

待实施。完成后按实际结果填写实施日期、分支与提交、实际修改与关键决策、验证命令与结果、偏差与未验证项。

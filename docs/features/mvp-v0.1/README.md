# Mofang Desktop MVP v0.1 开发入口

> 2026-12-15 · T12 离线与打包通过，真实模型受限演示 · Windows Desktop 优先

从 [00 实现方案](00-Implementation-Plan.md) 开始。下列 T01–T12 对应 Pi 单轮交付先导。产品 V1.0 的双引擎、附件、原任务续聊和同空间并发纳入 [首版承接计划](00-Implementation-Plan.md#13-承接产品-v10-首版)。用户在左栏创建工作空间，在中栏选 Pi、Provider 和模型并输入问题，在右栏核对状态和保存 `result.md`。每次发送创建独立 Task。首期通过本机 Magpie 访问 Agnes 2.5 Flash 和 Agnes 3.0 Flash。

## 开发任务

编号用于追踪，前置列决定开发顺序。每份文档包含实现步骤、测试、验收及实施记录。这里的 T01–T12 均指 V01 开发任务，产品验收用例另见[验收方案](../../product/05-Test-and-Acceptance.md)。

| 编号 | 任务与交付 | 直接前置 | 状态 |
|---|---|---|---|
| V01-T01 | [验证 Pi RPC、Magpie 和 Agnes 访问条件](tasks/01-pi-magpie-probe.md) | 无 | 探测已交付，真实跨 Provider 受限 |
| V01-T02 | [扩展公共操作、事件与 Worker 契约](tasks/02-public-and-worker-contracts.md) | 无 | 契约已完成 |
| V01-T03 | [建立本机身份、SQLite 迁移与事务边界](tasks/03-local-identity-and-storage.md) | T02 | 已实现并通过 Windows 冒烟测试 |
| V01-T04 | [接通 Desktop IPC 与工作空间管理](tasks/04-workspaces-and-desktop-ipc.md) | T03 | 已实现并通过 Windows 冒烟测试 |
| V01-T05 | [提供 Pi 预置版本、Provider 目录与访问限制](tasks/05-pi-catalog-and-model-access.md) | T01、T04 | 已通过离线、Windows Desktop 和本机只读验收 |
| V01-T06 | [原子受理任务、列表查询与单并发排队](tasks/06-task-acceptance-and-queue.md) | T05 | 已通过集成、契约和 Windows Desktop 验收 |
| V01-T07 | [实现隔离的 Pi RPC Worker](tasks/07-pi-rpc-worker.md) | T01、T02 | 已通过离线、真实 Pi 回环和 Windows 冒烟验收 |
| V01-T08 | [串联执行事件、停止、超时与重启恢复](tasks/08-execution-events-and-recovery.md) | T06、T07 | 已通过执行恢复集成测试和 Windows IPC 冒烟 |
| V01-T09 | [生成、核验、预览和另存 result.md](tasks/09-result-delivery.md) | T08 | 文件交付和 Desktop 接口通过集成及 Windows 冒烟 |
| V01-T10 | [实现 Desktop 三栏与空间导航](tasks/10-desktop-workbench.md) | T04 | 三栏工作台与空间操作通过 Windows Desktop 验收 |
| V01-T11 | [接入中栏提问、任务跟踪与右栏交付](tasks/11-task-composer-and-results.md) | T09、T10 | Pi 单轮闭环通过 Windows Desktop 回环验收 |
| V01-T12 | [完成离线回归、真实模型与打包验收](tasks/12-release-acceptance.md) | T11 | 离线和 Windows ZIP 通过，`agnes-cn` 双模型交付，第二个 Provider 受限 |

```mermaid
flowchart LR
    T01 --> T05
    T01 --> T07
    T02 --> T03 --> T04 --> T05 --> T06 --> T08
    T02 --> T07 --> T08 --> T09 --> T11
    T04 --> T10 --> T11 --> T12
```

## 建议执行顺序

T11 已在 Windows Desktop 上完成默认与自建空间的 Pi 单轮提问、任务跟踪、停止和成果另存。T12 完成 Windows ZIP 与两模型的真实交付验收。第二个 Provider 返回 HTTP 401，完整验收待补证。见[发布验收报告](evidence/release-acceptance.md)。

T05 本机只读验收确认 Desktop 可读取唯一的 Pi 预置和三个策略内候选。T01 曾确认 `agnes-cn` 可服务两个 Agnes 模型，`agnes/agnes-3.0-flash` 曾返回 401。参见 [T05 实施记录](tasks/05-pi-catalog-and-model-access.md#9-实现记录)及 [Pi 与 Magpie 证据](evidence/pi-magpie.md)。

T06 已接通 Desktop 任务受理、回执、查询和排队取消。事务回滚、单槽领取和发送竞争使用临时 SQLite 与可控接收器验收。Windows 冒烟验证了 Host 重连和应用重启后的回执恢复。真实 Worker 投递由 T08 接线。参见 [T06 实施记录](tasks/06-task-acceptance-and-queue.md#9-实现记录)。

T07 的隔离 Worker 已用 Pi 1.10.0 和回环替身验证成功、限流失败和中断，三种场景各发送一次精确路由请求。T08 可使用 Worker 的状态与结束证据完成持久化调度和恢复。参见 [T07 实施记录](tasks/07-pi-rpc-worker.md#9-实现记录)。

T08 已把执行命令、Worker 证据、停止意图和任务时间线接入 Host。可信完成进入 `Finalizing`，按执行标识和摘要暂存候选，由 T09 接续登记并交付。参见 [T08 实施记录](tasks/08-execution-events-and-recovery.md#9-实现记录)。

T09 已接通 `result.md` 的登记、来源核验、预览和另存接口。参见 [T09 实施记录](tasks/09-result-delivery.md#9-实现记录)。

T10 已交付三栏工作台、空间创建和改名、窄屏抽屉和最近空间重启恢复。Windows Electron 验证了离线空间管理与键盘操作。参见 [T10 实施记录](tasks/10-desktop-workbench.md#9-实现记录)。

T11 用真实 Pi 1.10.0 和回环网关替身验收两空间、两模型、受理回执核对、排队取消、运行停止、来源核验和重启后复查。参见 [T11 实施记录](tasks/11-task-composer-and-results.md#9-实现记录)。

1. **先消除接入风险**。T01 与 T02 可同时启动。T01 先交付离线探测、路由清单和实测方法。缺少推理权限时标注受限，T05、T07 仍可使用固定样本开发，T12 保留真实验收缺口。
2. **跑通第一条可见业务流程**。T03 → T04 → T10，实现新建空间、切换和重启保留。同期可按 T07 验证 Worker 最小执行。
3. **完成一次任务**。按 T05 → T06 → T08 → T09 接通后端。T08 合并 T07 的真实适配器。T11 用已落库的任务替换 T10 的空态，完成从提问到另存的桌面链路。
4. **按实际覆盖范围作结论**。T12 先运行离线故障注入，再用打包应用做真实验收。一个路由成功可演示，双模型和多 Provider 均有真实成功证据才算需求完整通过。

## 执行约定

- 按[仓库指南](../../../AGENTS.md)从根目录运行命令。任务中列出的新增文件、测试和脚本由对应任务创建。状态以第 9 节实际记录为准，完成后同步本表。
- 采用现有 TypeScript strict、pnpm、Turborepo 和 Zod 契约。共享 UI 只调用 `PlatformClient`。Host 裁决权限和状态，Worker 持有 Pi 进程。事务内不等待网络、进程、文件或人工操作。
- 自动测试使用临时库、隔离目录和可控替身。真实调用须显式开启并确认所选路由的授权和额度。默认启动、发现、CI 与冒烟不发送推理请求。
- 证据分为离线测试、真实 RPC 无推理、真实推理、打包应用实测。记录版本、时间、操作、脱敏状态及结果，对未验证、失败、受限分别说明。不要提交私钥、凭证、机器绝对路径、用户正文、原始日志或真实数据库。
- 本目录记录 v0.1 先导及首版承接顺序。[PRD](../../product/01-Product-Requirements.md)、[路线图](../../product/03-Product-Roadmap.md) 与[研发计划](../../product/04-Implementation-Plan.md)继续定义完整 V1.0。

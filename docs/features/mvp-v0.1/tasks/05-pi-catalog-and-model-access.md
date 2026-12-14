# V01-T05 提供 Pi 预置版本、Provider 目录与访问限制

> 2026-12-14 · 已实现并通过离线、Windows Desktop 与本机只读验收 · [MVP v0.1 实现方案](../00-Implementation-Plan.md) · [任务索引](../README.md)
>
> 前置任务为 [V01-T01](01-pi-magpie-probe.md)、[V01-T04](04-workspaces-and-desktop-ipc.md)。
> 追踪需求 AG-001、AG-004～005、AG-010、RT-001、RT-005～007、WB-004。对应 A03、A05、A07。

## 1. 任务目标

让用户从一个预置的 Pi Agent 下选择 Magpie 提供方与 Agnes 模型，获得可信的可用性、访问限制和恢复提示。提交时能够通过绑定 ID 还原唯一网关路由。

## 2. 背景与当前问题

Magpie 各 Provider 的模型集合可能不同。提供方同名模型的权限、额度和路由也可能不同。用户只看到“Agnes 3.0 Flash”时，无法确认实际使用哪个提供方，遇到限流也难以定位原因。

## 3. 要实现的功能

- 幂等创建 Pi、Pi RPC Profile、固定发布版本、模型选择策略和必交 `result.md` 的声明。
- 通过 Worker 只读发现 Magpie 与可见路由。`agents.list` 和 `agents.runSummary` 只提供可授权的候选、当前状态及限制。
- 提供绑定解析、投递前复核、访问失败分类、明确的冷却时间和手动刷新逻辑。

涉及 `agents`、`agent_versions`、`agent_bindings`、`catalog_entries`、`catalog_versions`。探测与冷却只保存必要的脱敏状态，重启后仍应遵守未到期的冷却。

## 4. 不在本任务范围与功能边界约束

不引入 Codex、用户自定义 URL、密钥编辑器、完整管理后台或自动选模。排除 `auto/*`。不向用户开放高权限 `models.list`。只读探测不能消耗模型额度。

## 5. 实现步骤

主要落点为 `packages/platform-core/src/{agents,catalog,application}/`、`packages/runtime/src/adapters/pi-rpc/magpie-probe.ts`、`apps/worker/src/embedded.ts`、`apps/platform-host/src/`、`packages/storage/src/sqlite/` 和 `tests/integration/pi-catalog.test.mjs`。

1. 将 T01 的已验证发现逻辑整理为 Worker 的 `probe` 处理器。限制回环目标、超时、响应大小和路由格式。安装版本与硬能力不兼容时返回不可用原因。
2. 定义模型策略 Schema，候选使用稳定 ID、Provider、模型标识和精确路由。每个发布版仅有一条 `model` 绑定，策略摘要变化才产生新版本。重复启动不得重写旧版本或历史引用。
3. 用允许集合与实时目录求交。按 Provider 对可见候选分组。默认验证 `agnes-cn` 与 `agnes`，具备授权时可加入 `agnes-plugin`。不推导缺失的 `agnes/agnes-2.5-flash`。
4. 通过 `agents.runSummary` 的刷新选项返回可选择、权限未验证、冷却中、访问被拒、不可用等状态及安全原因。允许手动刷新目录，同一时刻合并重复探测，避免每个组件分别调用 CLI。
5. 将有证据的限流按路由、共享配额组或网关处理。优先使用可验证的重试时间。持久化截止时刻与范围，在重启时重新校验，过期后清理。可用同目录下 Host 私有的小型状态文件，独立于不可变发布配置。
6. 提供 `resolveBinding` 与投递复核。拒绝其他版本的候选和已知会改投的配置。区分当前活动发布版校验和已受理任务的固定版本复核。

## 6. 测试要求

- T01 样本中 `agnes-cn` 有两个目标模型，`agnes` 只有 3.0。注入仅一个 Provider、空目录、重复条目、端口变化、恶意地址与目录消失。
- 模拟 401、403、404、429、无余额、5xx 和无法识别的错误。用假时钟验证截止时间、重启后冷却、相同配额组传播和独立路由不受影响。
- 篡改候选 ID、传入发布版外路由或旧版候选均不能改变执行配置。刷新目录不得修改历史任务的 Provider 和模型。

## 7. 完成标准(DoD)

- [x] 新库只有一个活动 Pi 预置 Agent，重启复用同一发布版。SQLite 和 Desktop IPC 均已核对。
- [x] 两个目标模型按真实 Provider 分组。桌面查询显示目录可见、推理授权未验证。拒绝与运行不可用由替身验证。
- [x] `agents.runSummary` 提供界面所需的冷却状态，活动版解析和固定版投递复核均拦截受限路由。遇到冷却或路由不符时停止解析，替身确认刷新仅发送只读请求。

## 8. 验收方式

```powershell
pnpm build
node --test tests/integration/pi-catalog.test.mjs
node tooling/probes/pi-magpie.mjs
```

比较本机目录与 `agents.runSummary` 的脱敏输出，逐条解释被过滤和不可选的原因。接入替身检查限流前后、重启前后的状态变化。

## 9. 实现记录

| 记录项 | 实际结果 |
|---|---|
| 实施日期、分支和提交 | 2026-12-14，`main` 基线 `9a56959`，T01 证据提交 `39419d8`。T05 改动留在工作区供审阅。 |
| 实际修改与关键决策 | 首次本机认证后事务发布 Pi、Pi RPC Profile、版本化模型策略及必交 `result.md`。每个发布版绑定一个 Profile 和一条模型策略。候选 ID 在同一发布版内稳定，策略改版保留历史绑定和任务外键引用。 |
| 目录与访问 | 认证后的 Desktop IPC 提供 `agents.list` 和 `agents.runSummary`。Host 合并并发刷新，缓存 60 秒。Worker 复用 T01 的回环发现和无 prompt RPC 检查，核对回退配置、上游模型名和单一启用账号是否可固定。发现与路由检查各限 3 秒，网关响应限 2 MiB。 |
| 绑定与冷却 | 新任务对照活动发布版，投递复核对照已固定的发布版、Profile、策略和精确路由。已知改投或配置缺少足够证据时禁止选择。SQLite 迁移 `0002_model_restrictions` 保存脱敏范围、原因与截止时间。可信作用域可限定路由或共享配额组，范围未知的 429 按网关冷却。429 无有效恢复时间时冷却 60 秒，余额或配额耗尽缺少可信重置时间时保持待恢复。 |
| 验证命令、结果与证据 | `pnpm check` 退出 0，3 项单测、21 项契约测试、37 项集成测试通过。独立运行 `node --test tests/integration/pi-catalog.test.mjs`，4 项通过，覆盖新库与 T04 升级、版本固定、篡改、刷新合并、端口变更、空目录、目录消失、拒绝与故障、冷却传播、过期及重启。已生成并审阅 SQLite 新迁移。 |
| 本机只读与桌面验证 | `node tooling/probes/pi-magpie.mjs` 退出 0，Node 24.15.0、Pi 1.10.0、Magpie 0.1.6378，网关发现 5 条目标路由。 `pnpm test:e2e:desktop` 退出 0，两次启动的认证窗口均返回 `environment.runtime=ready`、`environment.gateway=ready` 和 3 条 `catalog_only` 路由，并验证非受信窗口和凭据缺失的拒绝行为。上述只读路径产生 0 次真实推理。 |
| 偏差、未验证项及后续处理 | 本轮推理授权以未验证显示，T01 的两次成功和一次 401 作为历史证据。真实账户额度、恢复时刻和上游实际路由仍待验证。任务受理接入见 T06，实际执行固定账号及结果证据接入见 T07，界面使用冷却信息见 T11，真实跨 Provider 成功和打包验收见 T12。 |

### 本机目录与运行摘要对照

| 路由 | T05 只读结果 | T01 真实推理证据 |
|---|---|---|
| `agnes-cn/agnes-2.5-flash` | 目录可见，摘要列为可尝试、授权未验证 | HTTP 200，Trace 核对为 2.5 Flash |
| `agnes-cn/agnes-3.0-flash` | 目录可见，摘要列为可尝试、授权未验证 | HTTP 200，Trace 核对为 3.0 Flash |
| `agnes/agnes-3.0-flash` | 目录可见，摘要列为可尝试、授权未验证 | HTTP 401，Trace 确认指定路由尝试 |
| `agnes-plugin/agnes-2.5-flash`、`agnes-plugin/agnes-3.0-flash` | 目录可见，默认发布策略未纳入 | 授权与推理未验证 |
| `agnes/agnes-2.5-flash` | 目录缺席 | 无实测 |
| `auto/*`、路由组 | 固定路由规则排除 | 无实测 |

访问拒绝由可信失败证据设置。普通刷新只读取目录和路由配置，已记录的拒绝或冷却继续生效。详细历史见 [T01 Pi 与 Magpie 证据](../evidence/pi-magpie.md)，故障覆盖见 [T05 集成测试](../../../../tests/integration/pi-catalog.test.mjs)。

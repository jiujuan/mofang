# Mofang Desktop v0.2.0 双引擎发布验收

2026-12-16（北京时间），Windows x64，Mofang 0.1.0、Electron 45.7.0、Pi 1.10.0、Magpie 0.1.6378、本机 `codex-cli` 0.132.0。工程检查使用 Node 24.15.0、pnpm 10.14.0。分支 `main`，基线提交 `fbe2ab5`。按[任务 §6](../../../../AGENTS.md)与[验收方案](../../../product/05-Test-and-Acceptance.md)，结论为**离线与打包通过，真实双引擎推理受限**：所有可离线核查的用例通过，Windows 打包与冒烟通过；真实模型推理因本机引擎版本与固定兼容矩阵不符、路由授权未显式确认，记为受限与未验证，不以别名或模拟结果补足。

## 1. 用例映射与结论

| 需求 | 验收要点 | 结论 | 证据 |
|---|---|---|---|
| MVP-16 | 默认空间与自建空间各两个任务实际重叠运行，停止互不影响 | 通过 | `execution-recovery.test.mjs` 多任务重叠停止用例；`task-acceptance.test.mjs` 多槽填充/空间上限排队/名额释放补位与引擎三维隔离；桌面 `smoke.mjs` 提交 8 个任务覆盖默认与自建空间并发、排队取消。 |
| MVP-21 | Codex 与 Pi 各走通文件与会话入口，全程一个任务号/会话号，各轮执行号不同 | 离线通过，真实受限 | Pi：`pi-worker.test.mjs` 多轮上下文与原生会话绑定、桌面 `smoke.mjs` 三轮同会话多执行断言（本任务新增）。Codex：`codex-worker.test.mjs`、`codex-platform.test.mjs` 新增多轮续聊用例（同任务/会话、不同执行与原生线程、逐轮 `result.md`）。真实推理受限见 §3。 |
| MVP-22 | 刷新/重启续聊、回执丢失、重复发送、上一轮待确认场景 | 通过 | `task-acceptance.test.mjs` 续聊原子追加、并发冲突/同键重放、待确认与未结阻塞、版本变更拒绝、伪造/过期/跨主体拒绝、存储失败回滚；`execution-recovery.test.mjs` 丢失回执重放与重启核对；桌面 `smoke.mjs` 重启后三轮对话与交付恢复。 |
| MVP-23 | 同任务两轮同名文件分别核验，第三轮失败旧版仍可下载，重传不增加模型调用 | 通过 | `result-delivery.test.mjs` 两轮同名 `result.md` 独立产物/摘要/来源并可分别下载与查来源链，第三轮传输失败后旧版仍可取票下载，手动重传复用原执行与源文件、只增一份产物、不增加 `start` 调用数，幂等重放一致。 |
| C11 | 旧单轮任务迁移为首轮，原标识与文件保持可读，旧停止不作用于新执行 | 通过 | `local-storage.test.mjs` v0.1 单轮数据迁移与标识可追溯、`state,stop,inspect` 执行代际隔离；桌面 `smoke.mjs` 对正式包验证 SQLite 迁移与历史任务找回。 |
| 撤权/附件（本任务新增） | 受理后投递前撤销授权阻断排队续聊，附件正文不入快照，不发启动命令 | 通过 | `task-acceptance.test.mjs` 新增用例：续聊带附件受理后递增 `auth_version`，旧会话与新会话均无投递、零 `start` 命令、执行 `Failed/preparation/ACCESS_DENIED`、命令 `voided`，快照只记录输入引用不含附件正文。 |

## 2. 离线回归、迁移与工程检查

- `pnpm check` 通过：ESLint、依赖边界、`tsc -b`、构建（9/9 包）、单元 45/45、契约 38/38、集成 169/169。集成覆盖并发重叠与独立停止、撤权与冷却复核、重传与来源链、续聊门禁与回滚、Codex 双引擎闭环与能力门控。
- `pnpm test:e2e:desktop` 通过（源码回环，退出码 0）：任务工作台提交/并发排队取消/断线重连/停止/来源/复制/另存/失败分类/模型限制/撤权恢复、续聊与附件错误分类、按轮预览与来源核验、窄屏抽屉与焦点恢复、重启后三轮对话与交付恢复。
- `pnpm db:generate` 无待生成变更；业务表 30、迁移 10（承接 T01–T11，本次未新增结构）。
- 新增测试均为验收补强：Codex 多轮续聊的身份不变量、Pi 三轮多执行的桌面断言、投递前撤权阻断；未改动被测业务行为。

## 3. 真实引擎推理（受限与未验证）

按[任务 §8](../tasks/12-dual-engine-acceptance-and-release.md)真实推理须显式开启并确认所选路由的授权与额度。本次未取得该确认，且存在下列环境事实，故不执行真实推理、不记通过：

| 项 | 只读探测结果 | 判定 |
|---|---|---|
| Pi 引擎 | `pi --version` 1.10.0；`magpie status` 网关 127.0.0.1:3425 正常；`magpie models pi` 列出多条路由 | 引擎就绪，但打包冒烟中目录访问均为 `catalog_only`/`routing_unverified`，未做真实推理与授权确认 |
| Codex 引擎 | `codex-cli` 0.132.0；只读发现 `engine_version 0.92.0`、`status incompatible`、`health degraded`、`compatible false` | 本机版本与固定兼容矩阵 `engine_version 0.50.0`（`--matrix` 输出 `compatible true`）不符，按兼容门控不得作为真实交付通过 |
| 第二个 Provider（v0.1 A08 遗留） | v0.1 证据中 `agnes/agnes-3.0-flash` 返回 HTTP 401；本机 `magpie models pi` 路由清单与 v0.1 不同 | 未补齐成功证据，记为授权缺口，未验证 |

上述探测为只读发现与兼容矩阵，无 live 推理；工具 `codex-app-server.mjs` 默认只读、`--matrix` 仅输出固定矩阵，不产生模型调用。补齐路径：在所选 Provider 恢复授权、确认额度，并匹配固定引擎版本后，按[开发指南 Windows 发布包验收](../../../../DEVELOPMENT.md)用正式包提交固定短问题、读回 Trace 与另存摘要；Codex 需使用与 `0.50.0` 矩阵一致的引擎版本。

## 4. 打包与冒烟

- `pnpm package:desktop` 与 `pnpm make:desktop` 成功（Windows x64）。因沙箱删除拦截器对旧 `out/Mofang-win32-x64/resources/app.asar` 的回收站失败，本次以 forge `outDir` 指向全新目录完成打包与制包，产物内容一致；产物移出工作区存放，未提交。
- 验收 ZIP `Mofang-win32-x64-0.1.0.zip` 为 168198106 字节，SHA-256 为 `214b1ee4c88c065e4dfee89305be29225110540af3216439ec61f30d0abcd847`，131 个条目。未提交凭证、数据库、用户正文或替身 Worker。
- 对解压后的 `Mofang.exe` 运行 `node apps/desktop/smoke.mjs <exe>`，退出码 0：核对应用归档、Host、Worker、迁移、Windows x64 SQLite 原生模块、启动与离线预览、工作台布局/键盘/工作空间恢复、任务提交/并发/停止/来源/复制/另存/失败分类/撤权恢复、续聊与附件、按轮预览与重启恢复。
- 冒烟日志中的 `NODE_OPTIONS` 警告源于宿主环境注入，非打包应用缺陷；`routing_unverified` 为无授权时的预期限制。

## 5. 未验证项与剩余风险

- 真实推理（Pi 与 Codex 的文件/会话交付、按执行停止、本轮文件来源）未实机验证，需授权与匹配版本后补证据。
- Codex 本机引擎版本 0.132.0 与固定矩阵 0.50.0 不符，兼容门控下不可用；真实交付须使用矩阵版本。
- 第二个 Provider 401 缺口未关闭（与 v0.1 A08 一致）。
- Electron e2e 未选择 Codex 引擎（本机只自动发布 Pi），Codex 界面展示由单测覆盖、后端闭环由集成测试覆盖。
- 打包产物因沙箱限制经临时 `outDir` 生成并移出工作区；标准 `out/` 目录的旧残留未能清理，不影响产物正确性，但需在无沙箱环境用标准命令复现确认。

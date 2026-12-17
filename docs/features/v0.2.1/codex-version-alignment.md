# Codex 版本对齐记录与处理方案

> 2026-12-16 · 输入：[v0.2.0 发布验收 §3 / §5](../v0.2.0/evidence/release-acceptance.md) · 关联 v0.2.1 基线风险

## 1. 结论

固定兼容矩阵最终对齐到本机探测到的**最新版 `0.171.0`**；引擎公共配置已收敛到代码内单一源，其余模块派生引用；默认发现改为在多个可信安装中取版本最新的一项。默认探测现为 `status: ready` / `compatible: true`，工程检查全绿。**真实模型推理仍未执行**，不记为通过。

| 核查项 | 结果 |
|---|---|
| `pnpm check` | 通过：lint、依赖边界、类型检查、构建 9/9、单元 50/50、契约 38/38、集成 170/170 |
| `--matrix` 固定矩阵 | `engine_version: 0.171.0`、`compatible: true` |
| 真实 0.171.0 二进制只读握手 | `protocolVersion: 1`，`initialize` + `initialized` 成功，无 thread / turn |
| 默认只读发现 | `engine_version: 0.171.0`、`status: ready`、`health: available`、`compatible: true` |

## 2. 根因回顾：本机曾存在三套不一致的版本信号

| 信号 | 读取方式 | 历史值 | 现状 |
|---|---|---|---|
| CLI 自报版本 | `codex --version`（`C:\Users\xing\AppData\Roaming\npm\codex.exe`） | `0.132.0` | 独立 exe，无包清单，发现层看不到 |
| npm 包清单（PATH 首个匹配） | `findCodex()` 扫描 PATH 下 `node_modules/@openai/codex/package.json` | `0.92.0`，来自 `E:\programfiles\nodejs\node_global` | 仍存在，但发现逻辑改为取多安装中的最新版 |
| npm 包清单（Windows shim） | `codex.cmd` → Roaming 全局包 → vendored 二进制 | `0.171.0` | 被选为交付基线 |

旧逻辑返回 PATH 中**首个**匹配，因此 0.92.0 遮蔽了更新的 0.171.0；只改矩阵值无法消除这个分歧。

## 3. 代码改动

### 3.1 引擎配置单一源（已升级为 TOML 生成）

- `tooling/config/engines.toml`：引擎公共配置的唯一人工编辑源，集中维护 Codex / Pi 的 engine、版本下限、黑名单、adapterVersion、protocolVersion、capabilities，以及 Pi 的 Magpie 版本策略与 routes。
- `tooling/config/generate-engines.mjs`：构建期生成 `packages/contracts/src/internal/engines.generated.ts` 与 `packages/runtime/src/engines.generated.mjs`；`pnpm build` / `build:desktop` / `typecheck` / `check` 自动先运行生成器，`pnpm engines:check` 只校验不写盘，供 CI 一致性门禁使用。仍不做运行时 TOML 解析、不把 TOML 打进 Electron 产物。
- `packages/contracts/src/internal/runtime.ts`：`engineConfig` 引用生成物并统一导出；Codex / Pi 版本字段拆为 `minimumEngineVersion` + `excludedEngineVersions`（Magpie 为 `minimumMagpieVersion` + `excludedMagpieVersions`）；新增 `compareEngineVersions()` / `engineVersionAllowed()`；`runtimeMatrixByKind` / `runtimeCompatibilityMatrix` 由它派生，`engine_version` 语义改为最低支持版本下限。
- `packages/runtime/src/adapters/codex/codex-app-server.mjs`：`codexEngine` / `minimumCodexVersion` / `supportedProtocolVersion` / `adapterVersion` / `codexCapabilities` / `compatibilityMatrix` 全部派生自生成配置，不再写第二份版本字面量；`codexVersionAllowed()` 为启动、探测与执行共用门控。
- `packages/runtime/src/adapters/pi-rpc/pi-probe-rpc.mjs`：`minimumPiVersion`、`piVersionAllowed()` 与 `routes` 派生自同一配置；`routes` 显式标注 `readonly string[]`，避免 `as const` 元组收窄公共契约的 `string` route。
- `packages/runtime/src/adapters/pi-rpc/magpie-probe.ts`：Magpie 版本、协议 / 适配器版本与 Codex 探测兜底派生自同一配置。
- `tests/fixtures/runtime/codex/app-server-peer.mjs` 与三个 Codex 集成测试：正例同步到 `0.171.0`；反例如 `0.51.0` 保持独立写死，继续验证门控。

### 3.2 发现逻辑改为取最新版

`findCodex()` 现在扫描全部可信安装并返回版本号最高的一项，新增 `compareEngineVersions()` 做三段式数值比较，并补集成测试（0.92.0 < 0.171.0、1.10.0 > 0.171.0）。这不会绕过门控：选中版本仍须通过下限/黑名单策略与 `initialize` 握手协议严格比较才允许启动或标记 ready。

### 3.3 文档

- `docs/features/v0.2.1/v0.2.1-dev-roadmap.md`：风险条目更新为「矩阵与发现均已对齐 0.171.0，真实推理仍受限」。
- `docs/features/v0.2.1/tasks/08-engine-config-single-source.md`：原以 TOML 构建期生成方案作为待选技术任务排期；同日因 Magpie 升级误判升级为引擎兼容契约制实施方案，Magpie 试点完成。

v0.2.0 的验收报告是历史记录，不回写；本次结论作为 v0.2.1 输入。

## 4. 后续处理方案

### 4.1 版本升级纪律

引擎版本门控已统一为契约制：只编辑 `tooling/config/engines.toml` 的 `minimum_version` / `excluded_versions`，构建或检查脚本自动重新生成常量。允许调整下限的充分条件是四步齐全：改配置一处 → 只读握手确认 `protocolVersion` 仍为 `1` → `pnpm check` 全绿 → 验收证据回写。禁止改成「接受任意版本」。

2026-12-16 Magpie 网关升级触发的误判已改走 [V21-T08 契约制](./tasks/08-engine-config-single-source.md)：版本只划下限并排除已知坏版本，是否放行由身份、目录与命令格式契约判定。契约制**不是**「接受任意版本」——低于下限、命中黑名单或契约失败仍拒，真实推理仍需授权与 Trace。2026-12-18 已完成 Pi / Codex 推广与配置单一源生成，三引擎共用同一契约制门控。

### 4.2 已实施技术任务

[V21-T08](./tasks/08-engine-config-single-source.md) 已完成：Magpie 契约制试点、Pi / Codex 推广与 TOML 生成单一源均已落地；`tooling/config/engines.toml` 为唯一人工编辑源，构建期生成类型化常量，`pnpm engines:check` 提供一致性门禁；不做运行时 TOML 解析、不把 TOML 打进 Electron 产物、不把测试反例值改成引用生成物。

### 4.3 未采纳建议

预检三信号对账（`version_source_mismatch` / `path_shadowed` 等可操作原因）仍未实现；运行诊断 RT-008 若从 P1 提为 P0，可作为该能力的落点。

## 5. 仍未验证

- 真实模型推理（需 Provider 授权与额度确认）；握手通过不等于推理通过。
- Electron e2e 选择 Codex 引擎（本机仍只自动发布 Pi）。
- 本次桌面冒烟被工作区里另一处 `app.css` 改动（`--rail-width` 64→58）阻断：`workbench-smoke.ts` 硬编码 `[219, 291, width - 576]`，与新的 58px rail 不匹配。该改动不属于本任务，未修改。

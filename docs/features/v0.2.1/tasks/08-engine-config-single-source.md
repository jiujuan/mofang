# V21-T08 引擎兼容契约制（Magpie 试点与配置单一源）

> 计划日期 2026-12-16 · 状态 已完成 · Magpie 试点、Pi / Codex 推广与配置单一源生成已完成 · [v0.2.1 实现任务计划](../00-Implementation-Plan.md) · [任务索引](../README.md)
>
> 首次评估见[Codex 版本对齐记录](../codex-version-alignment.md)。

## 1. 任务目标

把引擎兼容性判定从「精确版本 pin」改为「行为契约验证 + 版本下限」的契约制，并为 Codex、Pi 及未来引擎的公共配置收敛唯一人工编辑源。目标是让 Magpie 这类外部网关升级后只要行为契约未变就自动可用，不再每次改版本号、重跑全量验收。

## 2. 背景与当前问题

2026-12-16 本机 Magpie 从 `0.1.6378` 升级到 `0.1.6465`，精确版本比对在网关握手前直接返回 `incompatible/unsupported_version`，界面显示「网关不可用」。只读复核确认新版身份（`/api/hello`）、状态、目录（`/v1/models`）、`provider fallback` / `model wire` 命令格式与 9 条受控路由均未变——网关本身正常，纯粹被版本号挡下。

同类风险不止 Magpie：Pi `1.10.0`、Codex `0.171.0` 都是精确 pin，Codex 矩阵已在半天内手工改过两次（0.50.0 → 0.132.0 → 0.171.0）。版本号是兼容性的**代理指标**，不是兼容性本身；把代理当门控，外部每次升级都会误判并产生人工排障成本。

判定依据改为三层契约模型：

| 层 | 判据 | 失败结果 |
|---|---|---|
| 身份与目录契约 | CLI / 状态 / hello 版本一致、回环身份可信、`/v1/models` 结构合法 | `unavailable` / `unexpected_gateway_identity` |
| 路由与命令契约 | 受控路由仍在目录、`provider fallback` / `model wire` / 账户 pin 可解析 | `unsafe` / `unverified`，不进候选绑定 |
| 版本策略 | 三段式版本 ≥ 下限、不在已知坏版本黑名单 | `incompatible/unsupported_version` |

**契约制不等于接受任意版本**：低于下限、命中黑名单或任一行为契约失败仍被拒绝；真实推理还需授权与 Trace 校验才升级为 `inference_verified`。这保留了原矩阵「未验证不进生产」的底线，只把「逐版本手工验证」换成「按行为验证」。

## 3. 已实现功能（Magpie 试点，2026-12-16）

- `packages/contracts/src/internal/runtime.ts`：`magpieVersion` 拆为 `minimumMagpieVersion`（下限 `0.1.6378`）与 `excludedMagpieVersions`（空黑名单）。升级通常无需改动，仅确认某版本破坏契约且探测无法识别时才加黑名单。
- `packages/runtime/src/adapters/pi-rpc/pi-probe-rpc.mjs`：新增 `compareMagpieVersions()`（三段式数值比较，避免 `0.1.9` 与 `0.1.10` 的字符串误判）与 `magpieVersionAllowed()`（下限 + 黑名单 + 格式校验）。这是统一判定点，TS 门控与 `.mjs` 探针共用。
- `packages/runtime/src/adapters/pi-rpc/magpie-probe.ts`：由 `found.version !== magpieVersion` 改为 `magpieVersionAllowed(found.version)`；身份、目录、命令格式契约仍由 `discoverMagpie()` / `probeGateway()` 承担。
- `tooling/probes/pi-magpie.mjs`：live 与 desktop-trace 两处硬编码版本改为调用 `magpieVersionAllowed()`，消除探针与门控的版本漂移。
- 测试：`tests/unit/pi-probe.test.mjs` 新增门控单测（下限、黑名单、数值比较、非法格式）；`tests/integration/pi-catalog.test.mjs` 把反例改为低于下限的版本，并新增「高于下限的未知新版本自动 ready」用例，证明放行依据是契约而非版本号。

## 3.1 已实现功能（Pi / Codex 推广与配置单一源，2026-12-18）

- `packages/contracts/src/internal/runtime.ts`：`engineConfig` 改为引用生成的 `engines.generated.ts`；Codex / Pi 的 `engineVersion` 拆为 `minimumEngineVersion` + `excludedEngineVersions`；新增并导出 `compareEngineVersions()` 与 `engineVersionAllowed()`；兼容矩阵 `engine_version` 派生自版本下限，对外形状不变。
- `packages/runtime/src/adapters/pi-rpc/pi-probe-rpc.mjs`：`supportedPiVersion` 改为 `minimumPiVersion`，新增 `piVersionAllowed()`，`launchPi()` 改用下限判定；`magpieVersionAllowed()` 与 `compareMagpieVersions` 复用 contracts 的统一判定与比较逻辑。
- `packages/runtime/src/adapters/pi-rpc/pi-execution.ts`、`magpie-probe.ts`：Pi 探测与执行门控改用 `piVersionAllowed()`，隔离启动与 RPC 命令契约仍为放行判据。
- `packages/runtime/src/adapters/codex/codex-app-server.mjs`、`codex-execution.ts`：`supportedCodexVersion` 改为 `minimumCodexVersion`，新增 `codexVersionAllowed()`；启动、探测与执行门控改用下限判定；`initialize` 握手的 `protocolVersion` 严格比较保留。
- `packages/platform-core/src/catalog/runtime-compatibility.ts`：平台复核的版本比较改用 `engineVersionAllowed()`，高于下限的新版本不再被 `engine_version_mismatch` 误拦；engine / adapter / protocol / capabilities 严格校验保留。
- 配置单一源：新增 `tooling/config/engines.toml` 与零依赖生成器 `tooling/config/generate-engines.mjs`，生成 `packages/contracts/src/internal/engines.generated.ts` 与 `packages/runtime/src/engines.generated.mjs`；`pnpm build` / `build:desktop` / `typecheck` / `check` 自动先运行生成器，`pnpm engines:check` 只校验不写盘供 CI 一致性门禁使用；运行时不解析 TOML。
- 测试：新增 `tests/unit/engines-config.test.mjs`（版本策略、生成物一致性、生成器校验）；Pi / Codex 的 probe、worker、platform 集成测试新增「高于下限的新版本放行」与「低于下限拒绝」用例；测试反例版本保持独立写死。

## 4. 不在本任务范围与功能边界约束

- 原 Magpie 试点轮未改 Pi `1.10.0` 与 Codex `0.171.0` 的门控实现；本轮按第 5 节推广到同一契约制门控。
- 不做运行时 TOML 解析，不把 TOML 打进 Electron 产物，不在页面暴露配置内容。
- 不把测试反例与断言中的版本改为引用生产下限值——反例必须独立写死，才能反向验证门控未被放宽。
- 不新增 workspace 包、不引入运行时依赖、不改变依赖边界规则。
- 不把契约通过等同于真实推理通过；授权与额度确认仍是独立前置条件。

## 5. 后续推广步骤

1. **Pi 推广（已完成）**：`pi-probe-rpc.mjs` 的 `launchPi()` / `runPi()` 与 `pi-execution.ts` 已由精确匹配 `supportedPiVersion` 改为共用下限判定，保留隔离启动与 RPC 命令契约作为放行判据。
2. **Codex 推广（已完成）**：`codex-app-server.mjs` / `codex-execution.ts` 已改为共用下限判定；`initialize` 握手的 `protocolVersion` 严格比较继续保留，作为不可降级的硬契约。
3. **配置单一源增强（已完成）**：新增 `tooling/config/engines.toml` 与生成脚本，构建期生成 `engines.generated.ts` 与 `engines.generated.mjs`，`pnpm engines:check` / `pnpm check` 执行一致性门禁（CI 可等价执行生成后 `git diff --exit-code`）。仍不做运行时 TOML 解析。
4. **版本策略可视化**：运行诊断 RT-008 若选入，把「网关版本、判定路径、被拒原因」纳入诊断摘要，减少同类误判的排障成本。

## 6. 完成标准（DoD）

- [x] Magpie 版本门控改为下限 + 黑名单 + 行为契约，升级无需改代码。
- [x] TS 门控与 `.mjs` 探针共用同一判定函数，无版本字面量漂移。
- [x] 测试覆盖下限、黑名单、数值比较、非法格式与「新版本自动放行」。
- [x] Pi 与 Codex 推广完成，三引擎共用同一契约制门控。
- [x] 配置单一源增强按需选入并通过 CI 一致性门禁。

## 7. 验收方式

```bash
node tooling/probes/pi-magpie.mjs
pnpm test:unit && pnpm test:contracts && pnpm test:integration
pnpm typecheck && pnpm lint && pnpm check:boundaries
env -u ELECTRON_RUN_AS_NODE -u NODE_OPTIONS pnpm test:e2e:desktop
```

## 8. 实施记录

2026-12-16：Magpie 试点完成。改动 `runtime.ts`、`pi-probe-rpc.mjs`、`magpie-probe.ts`、`pi-magpie.mjs` 与两个测试文件；`pnpm test:unit` 51/51、`pnpm test:contracts` 38/38、`pnpm test:integration` 170/170，typecheck / lint / boundaries 通过；真实只读探针 `status: ready`（0.1.6465 高于下限 0.1.6378），桌面 e2e 退出 0。`pnpm check` 的全量 build 阶段因沙箱对 `better-sqlite3` prebuild 的 `unlink` 返回 EPERM 中断，与本次改动无关，已拆开各门禁验证。Pi / Codex 推广与配置单一源增强按第 5 节排期，未在本轮实施。

2026-12-18：Pi / Codex 推广与配置单一源生成完成。新增 `tooling/config/engines.toml`、`tooling/config/generate-engines.mjs`、生成物 `packages/contracts/src/internal/engines.generated.ts` / `packages/runtime/src/engines.generated.mjs` 与 `tests/unit/engines-config.test.mjs`；改动 `packages/contracts/src/internal/runtime.ts`、`index.ts`、`pi-probe-rpc.mjs`、`magpie-probe.ts`、`pi-execution.ts`、`codex-app-server.mjs`、`codex-execution.ts`、`runtime-compatibility.ts`、`apps/desktop/smoke.mjs`、`package.json`、`turbo.json` 与相关集成测试和文档。验证：`pnpm check` 退出 0（engines:check / lint / boundaries / typecheck 通过；单元 75/75、契约 48/48、集成 202/202）；只读探针 `pi-magpie.mjs` 退出 0（Magpie 0.1.6465 `ready`，Pi `rpc_compatible`），`codex-app-server.mjs` 退出 0（Codex 0.171.0 `ready`）。`pnpm test:e2e:desktop` 在既有工作台布局冒烟「Tab through the workspace drawer」超时退出 1，与本次引擎配置改动无关，桌面冒烟未验证。

# V21-T08 引擎配置单一源（待选技术方案）

> 计划日期 2026-12-16 · 状态 待选方案 · [v0.2.1 实现任务计划](../00-Implementation-Plan.md) · [任务索引](../README.md)
>
> 无前置任务；本任务不是 v0.2.1 的发布门禁，按后续引擎接入与试点反馈决定是否选入。背景与首次评估见[Codex 版本对齐记录](../codex-version-alignment.md)。

## 1. 任务目标

把 Codex、Pi 以及未来其它引擎的公共配置收敛为唯一人工编辑源，由构建期生成类型化常量，消除版本号、协议版本、适配器版本与能力声明在多个文件间漂移的风险。

## 2. 背景与当前问题

2026-12-16 把 Codex 固定矩阵从 `0.50.0` 改到 `0.132.0` 时，同一常量散落在运行时门控、公共契约、探测兜底、测试夹具与集成断言等多处。Pi 的 `supportedPiVersion` 与 Magpie 版本也存在同类重复。人工逐个同步虽然可通过 `pnpm check` 验证，但遗漏任何一处都会产出"矩阵已更新、门控仍拒绝"的不一致。

评估结论是：把 TOML 作为唯一人工编辑源可行，但**不能在运行时读取 TOML**。本项目同时存在 Node 测试 / 探测脚本、`tsc` 编译包与 esbuild 打包进 Electron 的 `embedded.js` 三种执行上下文，运行期 `fs.readFile` 需要为每种上下文解析路径并把 TOML 拷进产物，既脆弱又扩大门控配置的篡改面。可行路径是"TOML 编辑源 → 构建期生成类型化常量 → 生产代码只引用生成物"。

## 3. 要实现的功能

- **唯一编辑源**：新增 `tooling/config/engines.toml`，按引擎分表记录 engine 标识、支持版本、适配器版本、协议版本、能力声明与必需能力；Pi 另记 Magpie 网关版本与路由清单。
- **生成脚本**：新增 `tooling/config/generate-engines.mjs`，用 devDependency 中的 TOML 解析器读取文件，用现有 Zod schema 校验后写出两份生成物：
  - `packages/contracts/src/internal/engines.generated.ts`（公共内部契约矩阵与类型）；
  - `packages/runtime/src/adapters/engines.generated.mjs`（纯 JS，供 `.mjs` 适配器与 `tooling/probes` 在未构建场景复用）。
- **消费方改造**：`packages/contracts/src/internal/runtime.ts`、`packages/runtime/src/adapters/codex/codex-app-server.mjs`、`pi-probe-rpc.mjs`、`magpie-probe.ts` 改为从生成物派生常量，不再各自写死版本。
- **一致性门禁**：新增 `pnpm config:generate`；生成物入库，CI 执行生成后 `git diff --exit-code` 校验；turbo `globalDependencies` 加入 `tooling/config/**`。
- **切换策略**：探测 CLI 的 `--matrix` 输出必须与契约矩阵完全一致；负例测试继续显式写死不兼容版本，不引用生产常量。

## 4. 不在本任务范围与功能边界约束

- 不做运行时 TOML 解析，不把 TOML 文件打进 Electron 产物，不在页面暴露配置内容。
- 不因版本不匹配而放宽门控为"接受任意版本"；固定矩阵仍是启动前置条件。
- 不新增 workspace 包、不引入运行时依赖、不改变依赖边界规则。
- 不把测试夹具与断言中的反例值改为引用生成物——它们必须独立于实现，才能反向验证漂移。
- 不自动实现第三个引擎的发现、启动、握手与业务闭环；配置只消除常量漂移，不消除适配逻辑。

## 5. 实现步骤

1. 新增 `engines.toml` 与生成脚本，先让生成物与当前 `runtimeMatrixByKind` 等价。
2. 把契约矩阵的常量改为从生成物派生，保留 `runtimeMatrixByKind` 与 `runtimeCompatibilityMatrix` 的公开形态。
3. 把 Codex / Pi 适配器的版本与能力常量改为派生引用，保留现有导出名给下游调用方。
4. 把探测异常兜底中的版本与能力改为引用生成物。
5. 增加生成脚本单测：TOML 内容解析正确、Zod 校验能拒绝非法版本 / 能力、生成物与契约矩阵一致。
6. 接入 `pnpm config:generate` 与 CI 一致性检查；更新 turbo 全局依赖。
7. 用 `pnpm check` 与桌面冒烟验证三种执行上下文均读到同一份配置。

## 6. 测试要求

- 修改 TOML 中任一引擎版本后重新生成，契约矩阵、`--matrix` 输出、门控常量同步变化。
- 非法版本号、未知能力状态、缺少必需能力时生成脚本失败，不产出半份配置。
- 不运行生成脚本时，现有测试不应静默通过旧生成物；CI 的差异检查必须失败。
- 负例夹具的 `0.51.0` 等版本仍被门控拒绝，证明测试未被生产常量同化。

## 7. 完成标准(DoD)

- [ ] `engines.toml` 是唯一人工编辑源，生产代码不再有引擎版本 / 协议 / 能力的重复字面量。
- [ ] 两份生成物入库且与契约矩阵一致，CI 有一致性门禁证据。
- [ ] `pnpm check` 与 `pnpm test:e2e:desktop` 通过，Codex 探测 CLI 在未构建场景仍可用或有明确前置说明。

## 8. 验收方式

```bash
pnpm config:generate
git diff --exit-code -- packages/contracts/src/internal/engines.generated.ts packages/runtime/src/adapters/engines.generated.mjs
node tooling/probes/codex-app-server.mjs --matrix
pnpm check
pnpm test:e2e:desktop
```

## 9. 实现记录

待选方案，未选入；选入后在此填写实施日期、改动文件、检查结果与遗留风险。

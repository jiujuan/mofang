# V21-T07 受限在线预览增强

> 计划日期 2026-12-16 · 状态 已完成（桌面冒烟未验证） · [v0.2.1 实现任务计划](../00-Implementation-Plan.md) · [任务索引](../README.md)
>
> 无前置任务；基线为已验收的 v0.2.0（V02-T12）。追踪需求 AR-008。试点需要预览非 Markdown 产物时选入。

## 1. 任务目标

在既有受限查看器上增量支持纯文本与 JSON 预览：隔离不可信内容，限制大小与类型，下载仍需独立授权。

## 2. 背景与当前问题

v0.1 已有受限 Markdown 预览与系统另存下载，v0.2.0 的右栏可查看 Markdown 文档全文。产物若以 `.txt` / `.json` 交付，只能下载后另开工具查看；直接放宽现有查看器会引入脚本与不可信 HTML 风险。

## 3. 要实现的功能

- **类型白名单**：仅对 UTF-8 纯文本与 JSON 产物开放预览；其他类型保持只下载；按扩展名与内容探测双重判定，探测失败不预览。
- **大小与渲染限制**：设置预览字节上限与行数上限，超限提示改用下载；渲染走纯文本 / 转义后的 JSON 视图，不执行脚本，不渲染原始 HTML，链接不可跳转。
- **授权链路**：预览沿用一次性票据与当前身份 / 工作空间校验；下载仍是独立授权动作，预览不自动授予下载。
- **界面**：查看器按类型显示标题、大小、核验状态与预览内容；JSON 以可读格式展示但保留原始值语义的转义显示。

## 4. 不在本任务范围与功能边界约束

不做 PDF / 图片 / 表格预览；不渲染可执行 HTML 或远程资源；不修改交付清单与文件校验逻辑；不做版本链（AR-005）；不把预览内容写入日志或诊断。

## 5. 实现步骤

主要落点为 `packages/contracts/src/public/deliveries.ts`、`packages/react-app/src/features/deliveries/`、`packages/react-app/src/ui/markdown.tsx` 与 `tests/`。

1. 扩展预览契约的输出类型与限制字段，明确允许预览的类型枚举。
2. 在票据校验后增加类型 / 大小 / 内容探测，拒绝时不泄露正文。
3. 扩展查看器组件，分离 Markdown、纯文本与 JSON 渲染路径。
4. 补不可信内容、超限、跨授权与下载独立性测试。

## 6. 测试要求

- 允许的纯文本 / JSON 可预览，内容按转义规则显示且不执行。
- 嵌入脚本、HTML、远程链接的样本不会被执行或跳转。
- 超限与非白名单类型被拒绝且提示下载。
- 预览授权与下载授权相互独立，票据失效后预览不可用。

## 7. 完成标准(DoD)

- [x] 白名单、隔离与大小限制有正反例测试。
- [ ] 预览不绕过交付授权，桌面冒烟通过。

## 8. 验收方式

```bash
node --test tests/integration/result-delivery.test.mjs
node --test tests/contracts/*.test.mjs
pnpm check
pnpm test:e2e:desktop
```

## 9. 实现记录

### 已确认实现方案

- 预览类型枚举为 `markdown | text | json | csv | tsv`；`.md/.txt/.json/.csv/.tsv` 分别匹配对应 media_type，扩展名、存储 media_type 与内容探测三重判定，探测失败不返回正文、也不把成果标为不可用。CSV/TSV 按纯文本渲染。
- 预览上限为 `256 KiB / 2000 行`（`artifactPreviewLimits`），字节上限在读取前判断，行数上限按最终渲染文本（JSON 美化后）判断；超限抛 `ARTIFACT_PREVIEW_TOO_LARGE` 并提示另存，不截断。JSON 格式化器内置行数与字符上限保护，避免深层嵌套缩进膨胀。
- JSON 使用保留原始 token 的缩进器（只插入换行/空格，不重新序列化），大整数、重复键与转义序列保持原样；前端使用 React 文本节点转义显示。
- `readArtifact` 继续服务另存与复制并返回原始内容；新增 `ResultDelivery.previewArtifact` 在票据消费后按 action 分流。复制使用独立的 `action=copy`，预览、下载、复制三者各自领票且互不授予。
- 查看器按类型显示标题、类型、大小与「已核验」，Markdown 复用 `MarkdownContent` 安全规则（跳过原始 HTML、链接不可跳转、图片占位），文本/CSV/TSV/JSON 使用转义后的 `<pre>`。非白名单或超字节上限的成果禁用「预览」按钮并提示「仅支持另存下载」/「超出预览上限，请另存下载」。
- 新增错误码 `ARTIFACT_PREVIEW_UNSUPPORTED`、`ARTIFACT_PREVIEW_TOO_LARGE`；不记录预览正文到日志或诊断。

### 改动落点

- 契约：`packages/contracts/src/public/artifact-access.ts` 新增类型枚举、`artifactPreviewLimits`、预览 schema 与 `artifactPreviewKindFor`；`errors.ts` 新增两个预览错误码；`public/index.ts` 导出；`internal/artifact-ticket.ts` 增加 `copy` action 与预览/原文联合响应。
- 平台与存储：新增 `packages/platform-core/src/delivery/artifact-preview.ts`（探测、行数、JSON 格式化）；`result-delivery.ts` 新增 `previewArtifact`、`readArtifact` 改为原文 `ArtifactContent`；`deliveries-repo.ts` 与 `packages/storage/src/sqlite/deliveries-repo.ts` 补充 `mediaType`；`apps/platform-host/src/artifact-tickets.ts` 按 action 分流；`apps/desktop/src/main/artifact-access.ts` 复制改为独立 action。
- 界面：新增 `artifact-preview.tsx`（三类渲染路径）与 `preview-policy.ts`（禁用/文案纯函数）；`delivery-panel.tsx` 弹窗与禁用提示；`document-viewer.tsx` 复用内容组件。
- 测试：新增 `tests/unit/artifact-preview.test.mjs`；更新 `tests/contracts/mvp.test.mjs`、`tests/contracts/public.test.mjs`、`tests/fixtures/contracts/v1.json`（新增 `artifactPreview` 样本）；`tests/integration/result-delivery.test.mjs` 更新原预览断言并新增文本 / JSON / CSV / TSV、非白名单、media_type 不匹配、JSON 探测失败、字节/行数超限、JSON 格式化行数超限、票据单次消费与三项授权独立用例；更新 `apps/desktop/src/main/task-smoke.ts`、`workbench-smoke.ts`、`index.ts` 的预览断言。

### 验收记录（2026-12-17）

- `node --test tests/unit/artifact-preview.test.mjs`：6 项通过。
- `node --test tests/contracts/*.test.mjs`：48 项通过。
- `node --test tests/integration/result-delivery.test.mjs`：23 项通过（含嵌套子用例）。
- `pnpm check`：通过（lint、依赖边界、类型检查、构建、单元、契约、集成；完整测试 197 项通过）。
- `pnpm test:e2e:desktop`：首次因环境继承 `ELECTRON_RUN_AS_NODE=1` 失败；清除后 `--mofang-smoke-artifact` 的预览 IPC 检查通过（含新增 `kind`/`limits` 断言，输出 `Mofang artifact provenance and preview IPC checked`），但随后在既有工作台布局键盘检查 `Tab through the workspace drawer` 超时，桌面任务冒烟未完成，相关预览渲染断言待桌面环境复跑。

### 已知风险

- 桌面冒烟在既有 `checkLayouts` 的窗口最小尺寸键盘焦点检查处超时，未执行到任务工作台的预览弹窗断言；需要在可正常聚焦的桌面环境重跑 `pnpm test:e2e:desktop`。预览渲染安全已有单元/集成断言，真实 Electron DOM 渲染断言仍需该冒烟确认。
- JSON 美化后行数计入 2000 行上限，单行超长 minified JSON 可能因此被拒绝预览，需另存查看；如试点反馈过严可调整上限。

# V02-T06 附件上传与受控输入引用

> 计划日期 2026-12-15 · 状态 已实现并验证 · [v0.2.0 实现任务计划](../00-Implementation-Plan.md) · [任务索引](../README.md)
>
> 前置任务为 [V02-T01](01-contracts-and-data-model.md)、[V02-T03](03-context-assembly-and-snapshot.md)。
> 追踪需求 IN-001、WB-003、CT-001、CT-004、WS-004。对应 MVP-21、C11。

## 1. 任务目标

支持多文件受控附件上传与引用：限制类型 / 数量 / 大小，重名提示改名，过期或无权引用不可提交，并纳入本轮上下文快照与敏感过滤。

## 2. 背景与当前问题

v0.1 中 `input_refs` 必须为空，无法向任务追加资料。v0.2.0 的文件任务与会话都需要用户上传资料并在提交或续聊时引用；引用只接受受控 ID，禁止宿主路径（路线图 §3 附件输入）。

## 3. 要实现的功能

- **上传服务**：多文件、类型 / 数量 / 单文件与合计大小限制；规范化与重名提示；返回绑定主体、空间、不可变对象版本、摘要与有效期。
- **输入引用**：`input_refs` 只接受引用 ID；过期、越权、未完成上传不可提交。
- **上下文集成**：附件版本、摘要与授权进入 context 快照（与 T03 协作）；敏感信息过滤（CT-004）。
- **清理与隔离**：未引用临时上传按期限清理；执行目录隔离（WS-004）。

## 4. 不在本任务范围与功能边界约束

不做开放网页浏览或联网检索；不做附件解析 / OCR（模型读取由引擎负责）；不把附件正文写入任务正文、日志或诊断；不接收任意宿主路径。

## 5. 实现步骤

主要落点为 `packages/platform-core/src/workspaces/input-ref.ts`、`packages/platform-core/src/application/`（上传与输入引用）、`packages/storage/src/sqlite/schema/workspaces.ts`、`packages/storage/src/sqlite/`、`apps/platform-host/src/`（文件接口）、`packages/contracts/src/public/workspaces.ts` 或新增契约、`packages/client/src/`、`tests/`。

1. 定义上传与引用契约及错误码（类型不支持、超数量、超大小、重名、过期、无权）。
2. 实现不可变对象存储、摘要与有效期，引用绑定主体与空间。
3. 在提交 / 续聊校验中只接受引用 ID，解析版本与授权；失败保留草稿并返回可定位错误。
4. 实现未引用对象到期清理与执行目录隔离。
5. 补充限制边界、重名、过期 / 无权与清理测试。

## 6. 测试要求

- 多文件上传与类型 / 数量 / 大小限制边界；重名提示改名。
- 过期、无权、伪造引用与宿主路径被拒绝。
- 清理只清除未引用对象，不误删已引用资料。
- 附件进入上下文快照且版本、摘要一致。

## 7. 完成标准(DoD)

- [x] 多文件受控上传与引用可用，限制与错误提示明确。
- [x] 过期 / 无权引用不可提交，清理与隔离生效。
- [x] 附件进入上下文快照且摘要可核验。

## 8. 验收方式

```powershell
pnpm test:contracts
node --test tests/integration/workspaces.test.mjs
pnpm check
```

保留限制边界、拒绝路径与清理结果的测试证据。

## 9. 实现记录

| 记录项 | 实施结果 |
|---|---|
| 实施日期、分支和提交 | 2026-12-15，`main`，基线提交 `bebeb3f`（T05 提交）；按约定未自动提交。 |
| 实际修改与关键决策 | 契约：`packages/contracts/src/public/errors.ts` 增加 `INPUT_REF_UNAVAILABLE`、`INPUT_INVALID`、`INPUT_TOO_MANY`、`INPUT_TOO_LARGE`、`INPUT_UNSUPPORTED_TYPE`、`INPUT_NAME_CONFLICT`；`workspaces.ts` 增加 `inputRefSchema`/`inputRefListSchema`/`inputUploadFileSchema` 与 `uploadInputsOperation`（`inputs.upload`，命令、必填幂等键，严格输入仅接受 `workspace_id` 与 `files[{name, content_base64}]`，输出 `{ input_refs }` 绑定主体/空间/版本/名称/类型/大小/摘要/有效期）；`tasks.ts` 将 `mvpSubmitTaskSchema`、`mvpContinueTaskSchema` 的 `input_refs` 由必须为空放宽为最多 32 个受控 ID（沿用禁止 `/ \ :` 与非空白字符），`artifact_refs` 仍仅续聊可选且 MVP 为空；`requests.ts` 将 `inputs.upload` 纳入查找与空间资源映射。领域规则：新增 `packages/platform-core/src/workspaces/input-ref.ts`，默认限制 4 个文件、单文件 1 MiB、合计 2 MiB、默认有效期 24 小时，按扩展名白名单（csv/tsv/txt/md/json/pdf）赋予媒体类型；名称 NFC 去首尾空白、1..255 字符，拒绝控制字符、`/`、`\`、`:`、`.`、`..` 与敏感凭证/宿主路径，查重键为 NFKC 小写；严格 base64/UTF-8 解码并校验 PDF 魔数、JSON 可解析、文本无 NUL；整批校验任一失败即返回字段定位（`files[i].name`、`files[i].content_base64`、`files[i]`、`files`）且整批不落库。应用服务：新增 `application/upload-input.ts`（`createInputOperations`），上传按工作区与有序文件计算请求摘要并做幂等重放/`KEY_CONFLICT`，先写不可变私有对象再在事务内登记 `input_refs`（`version=1`、所属主体与空间、`object_ref`、摘要、大小、类型、有效期），写入或事务失败/重放回滚删除已写对象；按活跃引用（同主体同空间、未清理、未过期）检测规范化重名并提示改名；`cleanupInputs` 仅清理已过期且未被 `turn_inputs` 引用的输入，标记 `purged_at` 后删除对象，已引用资料即使过期也保留。引用与上下文：`context-builder.ts` 抽出 `inspectInputRefs` 复核存在、主体/空间归属、清理/过期、名称与类型合法性及敏感内容、版本/大小/摘要；`task-acceptance.ts` 新增 `preflightInputRefs`（提交/续聊在模型探测前快速失败，幂等重放仍优先返回原任务，失败不写任务、不触发探测，前端草稿由页面状态保留）与 `turnInputsFor`（按引用顺序生成 `turn_inputs` 并检查同轮重名）；`submit-task.ts`/`continue-task.ts` 接入并把版本、摘要、授权依据写入 context 快照，不写附件正文、对象路径或宿主路径，错误返回 `INPUT_REF_UNAVAILABLE`/`INPUT_NAME_CONFLICT` 与字段位置。宿主与桌面：新增 `apps/platform-host/src/input-objects.ts`（根目录 0o700、文件 0o600、仅接受平台签发的 `input-*` 引用、临时文件 + fsync + rename 且拒绝覆盖、读取时 O_NOFOLLOW 并复核摘要与大小）；`desktop-dispatch.ts` 注册 `inputs.upload`，`embedded.ts` 装配对象存储与 60 秒节流清理；`workspaces.ts` 的请求查找支持 `inputs.upload`；`packages/client` 增加 `uploadInputs` 与 `HostFiles.chooseAndUpload`，桌面 bridge/preload/renderer 转发；新增 `apps/desktop/src/main/input-upload.ts` 由 Main 多选文件后按上限读取字节（最多 4 个、单文件最多读 1 MiB+1 交平台定位超限），只把文件名与 base64 交给平台、不暴露宿主路径，校验可信窗口与生命周期，取消返回空数组。边界：不做附件解析/OCR、开放网页浏览或联网检索；不接收任意宿主路径；不写任务正文、日志或诊断；未新增 HTTP 路由。 |
| 数据与仓储 | 保留现有 `input_refs` 表结构；新增迁移 `0007_tighten_turn_inputs.sql`（经 drizzle-kit 生成后补 `STRICT`）重建 `turn_inputs`，将 `name_key`、`sha256` 收紧为 NOT NULL 并新增 `(input_id, workspace_id) → input_refs(id, workspace_id)` 外键；业务表总数保持 29，迁移数更新为 8（`bootstrap.test.mjs`、`local-storage.test.mjs` 断言），`pnpm db:generate` 确认无待生成变更。`workspaces-repo.ts` 新增 `findInputRef`、`insertInputRef`、`listActiveInputRefs`、`listExpiredUnreferencedInputs`（`NOT EXISTS turn_inputs`）、`markInputPurged`；`tasks-repo.ts`/`task-repo.ts` 在 `add`/`acceptTurn`/`addTurn` 写 `turn_inputs` 并收紧 `AcceptedTurn.inputs` 类型；`local-storage.test.mjs` 补充 `input_refs` 种子及 `turn_inputs` 外键/NOT NULL/唯一/CHECK 约束用例。 |
| 验证命令、结果与证据 | `pnpm build` 通过（9/9 包）。`pnpm test:contracts` 34/34 通过（`tests/fixtures/contracts/v1.json` 新增 `inputRef`/`uploadInput`/`uploadResult` 样本；`operations.test.mjs` 新增 `inputs.upload` 正反例与未知字段/路径拒绝；`mvp.test.mjs` 更新 `input_refs` 接受受控 ID，拒绝 `/host/file`、`C:/report.csv`、`a\b`、`a b`、`a:b` 与 33 项超限）。`pnpm exec node --test tests/integration/workspaces.test.mjs` 10/10 通过：多文件上传规范化与摘要/大小/有效期/归属校验、对象私有存储且读取核验摘要、同键同义重放不重复写入、同键异义 `KEY_CONFLICT`、与活跃上传规范化重名 `INPUT_NAME_CONFLICT`、非归属空间 `RESOURCE_NOT_FOUND`、伪造字段/宿主路径拒绝且不泄露；批量限制边界（4 个通过/5 个 `INPUT_TOO_MANY`、1 MiB 通过/+1 `INPUT_TOO_LARGE`、合计超 2 MiB `INPUT_TOO_LARGE`）、不支持类型/空文件/非法 base64/伪造 PDF/非法 JSON/含路径或凭证名称逐项定位并整批零写入；过期未引用对象清理并删除对象、活跃对象及记录保留、重复清理为空；桌面选择适配器只传受限字节与文件名、不泄露宿主目录、超 4 个与超大文件由平台/宿主拒绝、关闭状态不弹选择框。`pnpm exec node --test tests/integration/task-acceptance.test.mjs` 15/15 通过：上传附件按序进入提交与续聊的 context 快照及 `turn_inputs`（版本、摘要、媒体类型一致，快照/回执/任务视图不含附件正文）；缺失/重名/伪造引用返回字段级错误且零写入；已引用附件过期后仍不被清理，未引用临时附件被清理且对象删除；过期引用提交返回 `expired` 零写入，重放原提交仍成功返回原任务。`pnpm exec node --test tests/integration/context.test.mjs local-storage.test.mjs bootstrap.test.mjs` 通过（覆盖过期/已清理/跨主体引用拒绝、迁移 8 与新约束）。`pnpm check` 通过（lint、边界、typecheck、构建、单测 32、契约 34、集成 116）。`pnpm db:generate` 输出 `No schema changes, nothing to migrate`。 |
| 偏差、未验证项及后续处理 | `inputs.upload` 输出采用 `{ input_refs: [...] }` 对象（与现有查询/命令返回风格一致，架构稿简写为 `input_refs[]`；桌面 `HostFiles.chooseAndUpload` 对渲染层直接返回数组），如需改为顶层数组可在 T11 界面接入前统一调整。`chooseAndUpload` 的 Main/Preload/类型与受限读取已实现并集成测试，附件选择组件、错误提示、上传进度与桌面 e2e 由 T11 落地，本任务未运行桌面端到端。未新增 HTTP multipart 路由，`POST /workspaces/{id}/inputs` 与 `pnpm api:export` 核对留待 Web 通道任务；未做附件解析/OCR，附件正文不进入快照或任务正文，模型侧读取由后续引擎任务负责。执行目录隔离沿用既有 Pi 每次执行 `mkdtemp` 私有目录（`pi-worker` 测试已覆盖不同启动 cwd 与清理），本次未改运行时。空文件以 `INPUT_INVALID` 字段 `files[i].content_base64`、`code=empty_file` 拒绝；草稿不落库，由前端表单状态保留。 |

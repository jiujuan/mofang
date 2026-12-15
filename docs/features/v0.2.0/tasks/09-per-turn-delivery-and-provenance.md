# V02-T09 按轮交付清单、重传与来源链

> 计划日期 2026-12-15 · 状态 已实现并验证 · [v0.2.0 实现任务计划](../00-Implementation-Plan.md) · [任务索引](../README.md)
>
> 前置任务为 [V02-T02](02-task-domain-and-continue.md)、[V02-T07](07-events-and-timeline.md)。
> 追踪需求 DL-001、DL-002、AR-001、AR-002、AR-003、AR-004、AR-006、AR-009。对应 MVP-23。

## 1. 任务目标

按轮交付清单与来源链：按轮下载、失败轮重传同一文件、修订失败保留旧版，文件关联任务 / 轮次 / 执行 / Agent 版本 / 输入快照 / 来源事件。

## 2. 背景与当前问题

v0.1 交付是单轮单文件 `result.md`。多轮后同名文件不能覆盖，旧版在修订失败后仍需可用，重传不得触发模型二次执行（MVP-23）。

## 3. 要实现的功能

- **交付清单**：发布时声明、首发时固定、按轮展示必交与可选结果（DL-001）。
- **按轮产物登记**：每份成果独立标识与来源，同名不覆盖（AR-002）；记录大小、类型与摘要，存储后验证可读与一致（AR-003）；基础校验覆盖存在、数量、可读、大小与格式（AR-006）。
- **下载与预览**：按轮下载与授权，短期票据在签发和取流时均复核（AR-004）。
- **重传**：仅重传已确认的同一份文件，不重复登记、不触发模型执行（DL-002）。
- **来源链**：任务 → 会话 → 轮次 → 执行 → Agent 版本 → 输入快照 → 来源事件（AR-009）。

## 4. 不在本任务范围与功能边界约束

不做逻辑产物版本链（AR-005 P1）、不做在线预览增强（AR-008 P1）、不做重传中心界面（后续）。不把诊断文件或未核验内容进入正式清单；不静默截断文件。

## 5. 实现步骤

主要落点为 `packages/platform-core/src/delivery/{result-delivery,deliveries-repo}.ts`、`packages/platform-core/src/application/`（finalize 与 retry-delivery）、`packages/contracts/src/public/deliveries.ts`、`packages/storage/src/sqlite/schema/delivery.ts`、`packages/storage/src/sqlite/deliveries-repo.ts`、`apps/platform-host/src/{result-files,artifact-tickets}.ts`、`tests/integration/result-delivery.test.mjs`。

1. 交付项按轮与执行隔离；候选文件按执行暂存与原子落盘，校验非空、UTF-8、大小与摘要。
2. 实现按轮清单与同名文件独立登记。
3. 实现重传：仅复用原执行与同一文件，不新增执行或模型调用。
4. 实现来源链查询与按轮下载票据。
5. 补充同名文件、旧版保留、重传与篡改测试。

## 6. 测试要求

- 同任务两轮产出同名文件，两版来源、摘要与内容可分别核验（MVP-23）。
- 第三轮传输失败时旧版仍可下载；重传沿用原执行与文件，模型调用次数不增加。
- 篡改、路径逃逸、符号链接与失效票据被拒绝；撤权后不可下载。
- 交付清单必交缺失、格式错误或超限给出逐项原因。

## 7. 完成标准(DoD)

- [x] 按轮交付清单与独立登记可用，同名文件不覆盖。
- [x] 重传不触发模型执行，旧版在失败后仍可用。
- [x] 来源链可追溯，下载与预览按身份授权。

## 8. 验收方式

```powershell
pnpm build
node --test tests/integration/result-delivery.test.mjs
pnpm check
```

保留同名文件、旧版保留、重传调用计数与来源链测试证据。

## 9. 实现记录

| 记录项 | 实施结果 |
|---|---|
| 实施日期、分支和提交 | 2026-12-15，`main`，基线提交 `501fa66`（T08 停止、超时与人工核查提交）；按约定未自动提交。 |
| 实际修改与关键决策 | 契约（`packages/contracts/src/public/`）：`deliveries.ts` 将交付清单扩展为按轮结构（`deliveryTurnSchema`、`deliveries.list` 输出新增 `turn_id/turn_no/turns` 并支持可选 `execution_id` 过滤；`artifactSchema` 增加 `turn_id/execution_id/context_snapshot_id/source_message_id` 来源字段）；新增 `deliveries.retry`（命令、必填幂等键，输入 `execution_id/item_id/failed_attempt_id`，输出交付尝试）与 `deliveries.provenance`（查询 `artifact_id`，返回任务、会话、轮次、执行、Agent 版本、上下文/输入快照及摘要、来源事件类型/编号、来源消息与交付项/尝试）；`errors.ts` 增加 `RETRY_NOT_ALLOWED`、`SOURCE_UNAVAILABLE`；内部 `model-policy.ts` 将 `piDeliverySpecSchema` 由单一 `result/result.md` 扩展为最多 32 项、键与安全文件名唯一校验的清单，保留至少一项必交的发布校验，供必交/可选逐项处理。领域与交付服务（`packages/platform-core/src/delivery/`）：`result-delivery.ts` 重写为按执行清单处理，进入 `Finalizing` 后逐项核对：`result`（或唯一清单项）对应本轮候选，`files.publish` 复读并登记独立产物；未产出项写 `missing/not_produced`，必交项未全部核验则整轮 `Failed` 阶段 `delivery` 并保留逐项原因与 `reason_code`（含 `required_delivery_missing`、`invalid_json`、`candidate_persistence_failed` 等）；传输类失败保留封存候选并开放 `retry_delivery`，格式/泄密/缺件失败按原规则清理候选且不可重传。新增同步 `retryDelivery`：仅原执行 `Failed` 且 `failurePhase=delivery`、清单项 `transfer_failed`、失败尝试为最新且可恢复时，先复核撤销/归属并通过 `files.verify` 核对封存源摘要与格式，再以手动尝试登记（`attempt_no+1`、`retry_of=上次失败尝试`、复用原执行/源事件/源文件身份/摘要），转移成功后登记唯一产物并把任务与轮次结果更新为 `delivered`，原执行保持 `Failed/delivery`，不新增执行或启动命令；请求幂等重放原回执，同键异义 `KEY_CONFLICT`，已成功/非传输失败返回 `RETRY_NOT_ALLOWED`，源被篡改或缺失返回 `SOURCE_UNAVAILABLE`。`listDeliveries` 按全部轮次返回并可选聚焦执行；`provenance` 按归属返回完整来源链；产物读取仍以 `findOwned` 复核主体与空间，并移除“仅当前任务结果为已交付”限制，使后续轮失败时历史轮产物仍可下载；读取异常标记 `unavailable`。应用链路：`continue-task.ts` 为每轮新执行从发布清单复制独立 `delivery_items`；`tasks-repo.ts` 写入执行归属并在重传成功时通过 `markDeliveryDelivered` 同事务更新任务结果/轮次状态/会话序号与 `delivery.updated` 事件；`tasks-repo` 的 `deliveries(taskId)` 取当前最新执行清单。宿主（`apps/platform-host/src/result-files.ts`）按安全对象引用读写私有不可变对象，新增 `verify`（候选摘要与格式复核）、按项名校验 JSON/PDF/Markdown 等格式与大小一致；`desktop-dispatch.ts` 注册 `deliveries.retry`、`deliveries.provenance`，`client` 与桌面 bridge/preload/renderer 透传。 |
| 数据与仓储 | 新增迁移 `packages/storage/src/sqlite/migrations/0009_delivery_turns.sql`（手工重写为表重建并保持 `STRICT`，日志 tag `0009_delivery_turns`）：`delivery_items` 新增必填 `execution_id` 并回填（优先已有尝试的执行，否则任务最早执行），唯一约束从 `(task_id,item_key)` 改为 `(execution_id,item_key)`，保留 `(id,task_id)` 与 `(id,execution_id)`，增加按执行查询索引；`delivery_attempts` 继续通过 `(item_id,task_id)` 等外键关联，重传复用既有来源唯一约束（`one_upload`、`(execution_id,source_file_id,attempt_no)`、自引用重传外键）。`storage/sqlite/deliveries-repo.ts` 实现按执行清单、最新/活动/指定尝试查询、尝试登记、逐项状态、产物核验、归属查询、来源链连接查询与重传目标读取；`storage/sqlite/tasks-repo.ts` 按执行写入清单项并实现重传成功的任务/轮次/事件原子更新；`platform-core` 仓储接口同步。业务表仍为 30，迁移数由 9 增至 10，`pnpm db:generate` 输出无待生成变更。 |
| 验证命令、结果与证据 | `pnpm build` 通过（9/9 包）。`pnpm test:contracts` 37/37 通过（v1 样本新增 `retryInput`/`provenance`，交付样本补齐按轮与来源字段及 `turn_id/turns`；新增 `deliveries.retry` 严格输入、来源链输出及私有字段裁剪/缺失字段拒绝断言）。`pnpm exec node --test tests/integration/result-delivery.test.mjs` 16/16 通过：新增两轮同名 `result.md` 分别登记独立产物、独立摘要/来源事件/快照/消息并分别下载与查询来源链（跨身份 `SESSION_EXPIRED`）；第三轮传输失败后旧两轮产物仍可下载与取票，封存候选标记后重传返回 `SOURCE_UNAVAILABLE` 且零新增尝试/零启动命令，恢复后手动重传复用原执行与源文件（`attempt_no=2/trigger_kind=manual/retry_of=原失败尝试`）、只新增一份产物、任务结果转 `delivered` 而原执行保留 `Failed/failure_phase=delivery`、幂等重放一致且不增加 `starts` 调用数，已交付后重传 `RETRY_NOT_ALLOWED`；清单可选缺项记 `not_produced` 仍交付、必交缺项逐项 `missing` 且 `required_delivery_missing`、JSON 格式错误逐项 `invalid/invalid_json`、超限候选 `invalid/candidate_persistence_failed`；路径逃逸对象引用被 `ARTIFACT_UNAVAILABLE` 拒绝且标记不可用而保留历史交付事实；既有篡改、符号链接、候选缺失/敏感/写失败、票据绑定/过期/撤权/重启失效与重放提交对账测试继续通过。`pnpm exec node --test tests/integration/local-storage.test.mjs` 11/11、`bootstrap.test.mjs` 同步迁移数 10 与 `delivery_items.execution_id` 约束通过；`pnpm exec node --test tests/integration/agent-release.test.mjs` 3/3 通过（更新交付清单正反例）。`pnpm test:unit` 36/36、`pnpm test:integration` 128/128 通过；`pnpm check` 全绿（lint、依赖边界、类型检查、构建、单测、契约、集成）。 |
| 偏差、未验证项及后续处理 | 当前 Pi 运行时一次只产生一份最终候选文本，清单再丰富也只映射到 `result`（或唯一清单项）一份产物，其余清单项按未产出显示并在必交时阻断交付；多文件收集/匹配规则留待具备真实多输出能力的运行时任务。重传仅实现手动 `deliveries.retry`（无有限自动重传重试计数与重传中心 UI），且为本地同步执行与返回最终尝试状态，未新增 HTTP `retry-delivery` 路由，未运行 `pnpm api:export`；不新增逻辑产物版本链（AR-005）、在线预览增强（AR-008）或诊断文件入清单。下载票据继续由 Main 内存句柄实现（短期、单次消费、绑定主体/会话/动作/窗口/产物，签发与取流均复核当前授权与可用性），未落 `download_tickets` 表；撤权在取流时拒绝，未实现已开始传输的主动断流。来源链目前通过新查询操作与交付接口字段返回，未新增页面展示与桌面端到端测试；未新增对象过期清理任务（沿用 `expires_at` 与可用性校验）。未验证真实大文件、多附件并发取流及跨平台路径细节。 |

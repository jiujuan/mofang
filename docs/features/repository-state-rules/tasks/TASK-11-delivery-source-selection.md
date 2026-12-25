# TASK-11 结果来源候选查询与 `selectDeliverySource` 纯函数

> 所属专项：[Repository 状态机与业务规则修复](../README.md) · 所属阶段：Phase 4 Delivery 交付规则与读写分离 · 状态：**待执行**

> 开始前请阅读共享规则：[§0 源码复核校准说明](../03-Repository-State-Rules-Task-Execution.md#0-源码复核校准说明执行前必读) · [§1 全局执行纪律与技术约束](../03-Repository-State-Rules-Task-Execution.md#1-全局执行纪律与技术约束) · [§2 依赖图与阶段门禁](../03-Repository-State-Rules-Task-Execution.md#2-task-依赖图与并行分组)

---

**元信息**
- 依赖：TASK-09｜提交：`refactor(delivery): extract result source eligibility rule`

**极易踩坑的原始语义（必须精确复刻）**
原 `deliveries-repo.ts:185-200` 的执行顺序是：**先在 SQL `WHERE` 过滤掉不满足来源条件的行 → 按 `sequence desc` 排序取第 1 条（`limit(1)`）→ 最后才检查 `sha256` 是否为 64 位小写 hex，若不是则返回 `undefined`**。也就是说，如果最新一条满足事件条件的记录 sha256 非法，原代码返回 `undefined`，**不会回退**去选择更早一条 sha256 合法的记录。`selectDeliverySource` 必须按「先过滤条件 → 选 sequence 最高一条 → 验 sha256」三步实现，不能写成 `.find(c => shaOk(c.sha256))`。

**端口与类型**：`packages/platform-core/src/delivery/deliveries-repo.ts`
- 删除 `source(row: TaskRecord): ResultSource | undefined`，替换为 `sourceCandidates(row: TaskRecord): ResultSourceCandidate[]`。
- 新增 `ResultSourceCandidate`：
  ```ts
  export interface ResultSourceCandidate {
    readonly executionId: string
    readonly eventId: string
    readonly sequence: number
    readonly eventType: string
    readonly eventOutcome: string | null
    readonly linkedSourceEventId: string | null
    readonly evidence: string | null
    readonly receiptOutcome: string | null
    readonly sha256: string | null
  }
  ```
- 保留 `ResultSource` 导出（`planFinalizingTurn` 内部与返回 origin 类型仍用它）。`dependencies.ts` 的 `deliveries-repo.js` 类型导出列表加上 `ResultSourceCandidate`。

**SQLite 实现**：`packages/storage/src/sqlite/deliveries-repo.ts`
- 保留 `events` innerJoin `receipts`（join 条件 `receipts.executionId = events.executionId` 以及 `commandId = row.start.id`、`generation = row.start.generation ?? ''`；把 `source_event_id = events.id` 的关联条件移到 Domain 纯函数里判断，以彻底把关联资格交给领域）。
- `WHERE` 仅保留读取范围条件：`events.sessionId = row.session.id`、`events.executionId = row.execution.id`、`events.eventType = 'runtime.finished'`（事件类型粗筛作为查询范围保留），`ORDER BY desc(events.sequence)`（**不加 `.limit(1)`**）。
- select 列用 `sql` 提取：
  - `executionId: events.executionId`、`eventId: events.id`、`sequence: events.sequence`、`eventType: events.eventType`
  - `eventOutcome: sql<string | null>\`json_extract(${events.payloadJson}, '$.outcome')\``
  - `linkedSourceEventId: sql<string | null>\`json_extract(${receipts.evidenceJson}, '$.source_event_id')\``
  - `evidence: sql<string | null>\`json_extract(${receipts.evidenceJson}, '$.evidence')\``
  - `receiptOutcome: sql<string | null>\`json_extract(${receipts.evidenceJson}, '$.outcome')\``
  - `sha256: sql<string | null>\`json_extract(${receipts.evidenceJson}, '$.candidate_sha256')\``

**Domain 函数（追加到 `delivery-policy.ts`）**
`selectDeliverySource(candidates: readonly ResultSourceCandidate[]): ResultSource | undefined`：
1. 过滤满足全部条件的候选：`eventType === 'runtime.finished'`、`eventOutcome === 'normal'`、`evidence === 'settled_with_final_answer'`、`receiptOutcome === 'normal'`、`linkedSourceEventId !== null` 且 `linkedSourceEventId === eventId`（对应原 `source_event_id = events.id`）。
2. 在过滤后的数组中取 `sequence` 最大者（数组已由 SQL desc 排序则取 `[0]`；纯函数为不依赖输入有序，用 `reduce` 或按 `sequence` 降序比较取首个最大值，若并列取先出现者以保持 desc 首行语义）。
3. 若不存在则返回 `undefined`；取该条 `sha256`，若非字符串或不匹配 `/^[a-f0-9]{64}$/` 则返回 `undefined`（**不回退次高 sequence**）；否则返回 `{ executionId: winner.executionId, sourceEventId: winner.eventId, sha256 }`。

**调用方**：`delivery-operations.ts:156` 改为 `const origin = selectDeliverySource(deliveries.sourceCandidates(row))`（导入 `selectDeliverySource`）。Grep `.source(` 确认无其它 `deliveries.source` 调用残留。

**测试**
- 在 `tests/unit/delivery-policy.test.mjs` 增加纯函数测试：各过滤条件逐一不满足时跳过；`sequence` 最高条 sha256 不合法时返回 `undefined` 且不选次高条；输入数组乱序时仍按最大 sequence 选择；合法时返回 `ResultSource` 精确结构。
- 跑 `pnpm build && node --test tests/integration/result-delivery.test.mjs tests/integration/workspaces.test.mjs`（候选正常交付来源链路回归）。

---

**导航**：[任务索引](./README.md) · [上一任务 TASK-10](./TASK-10-delivery-summary-projection.md) · [下一任务 TASK-12](./TASK-12-delivery-write-ports.md) · [总览与全局规则](../03-Repository-State-Rules-Task-Execution.md)

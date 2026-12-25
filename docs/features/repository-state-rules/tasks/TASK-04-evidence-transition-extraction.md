# TASK-04 证据 → 迁移纯映射抽取（`applyRun` 解耦 I/O）

> 所属专项：[Repository 状态机与业务规则修复](../README.md) · 所属阶段：Phase 1 Execution 与 Runtime Command · 状态：**待执行**

> 开始前请阅读共享规则：[§0 源码复核校准说明](../03-Repository-State-Rules-Task-Execution.md#0-源码复核校准说明执行前必读) · [§1 全局执行纪律与技术约束](../03-Repository-State-Rules-Task-Execution.md#1-全局执行纪律与技术约束) · [§2 依赖图与阶段门禁](../03-Repository-State-Rules-Task-Execution.md#2-task-依赖图与并行分组)

---

**元信息**
- 依赖：TASK-02｜提交：`refactor(platform-core): extract pure run evidence mapping`

**源码关键细节（必须原样保留）**
对照 `evidence-ingestion.ts:254-294` 与 `:321-332`：
1. `finalMessage` 在函数顶部（`:256-257`）由 `evidence?.outcome === 'normal' && evidence.candidate_text.trim()` 决定；**即使后续 `stage` 抛错进入 `Failed/candidate_persistence_failed` 分支，`finalMessage` 仍然会在事务里写入 assistant message**（`:321`）。不要误改成 stage 成功才记录 finalMessage。
2. `notice` 只在两种分支设置：`failed`（`:273`）与 `interrupted`（`:280`）；`unknown`、`running`、`normal`（含 stage 失败）都**不设置** `notice`。
3. `normal` 分支 `recordedEvidence` 初始为 `{ ...verified, candidate_sha256: digest }`（无 `source_event_id`），只有 `stage` 成功后才补 `source_event_id: eventId`（`:289`）；`stage` 失败走 `Failed` + `phase: 'delivery'` + `errorCode: 'candidate_persistence_failed'`。
4. `interrupted` 分支若查不到匹配 `interrupt_command_id` 和 `generation` 的 interrupt 命令（`:277`），直接 `return`，**连 receipt 都不写入**。
5. 多个 `if` 是顺序覆盖而非 `else if`（`:264-294`），但由于 `run.state` / `evidence.outcome` 组合互斥，结果与分类分支一致；重构时保持「`running` 初判后 `unknown/failed/interrupted/normal` 依次覆盖」或等价的互斥判定顺序。

**新增文件**：`packages/platform-core/src/execution/evidence-transition.ts`

导出两个纯函数（I/O 与 `hash` 调用留在 `evidence-ingestion.ts`）：
```ts
// Pure mapping from Worker run reports to execution transitions, notices and evidence payloads.

import type { RuntimeEvidence, WorkerRunState } from '@mofang/contracts/internal'
import type { OutcomeNoticeState } from './outcome-notice.js'
import type { TaskTransition } from './transition.js'

export type VerifiedRunEvidence = Omit<Extract<RuntimeEvidence, { outcome: 'normal' }>, 'candidate_text'>
export interface RunEvidenceBase { now: number; eventId: string }
export interface RunNotice {
  state: OutcomeNoticeState
  errorCode?: string | null
  failurePhase?: string | null
}

export type PreStageRunDecision =
  | { kind: 'skip' } // interrupted 命令 id/generation 不匹配，applyRun 直接 return（不写 receipt）
  | {
      kind: 'resolved'
      transition?: TaskTransition
      notice?: RunNotice
      recordedEvidence: unknown // 原 evidence 或 { state: run.state }
      finalMessage?: string
    }
  | {
      kind: 'stage_candidate'
      candidate: string
      verifiedEvidence: VerifiedRunEvidence
      finalMessage: string
    }

// 纯判定：非 normal 分支直接出结果；normal 分支返回待 stage 的描述（不执行 hash 与 stage）。
// 调用方先按原位置生成 now/eventId；仅 interrupted outcome 时先查 executions.interrupt(id) 传入 interrupt 事实。
export function planPreStageRunEvidence(input: {
  run: WorkerRunState
  execution: { state: string; stopRequestedAt: number | null; stopReason: string | null }
  generation: string
  base: RunEvidenceBase
  interrupt?: { id: string; generation: string }
}): PreStageRunDecision

// stage 之后调用：纯计算 normal 成功 Finalizing 或失败 Failed/delivery/candidate_persistence_failed。
// digest 由调用方算好后同时传给 stage 和本函数，保证 hash(candidate) 仍只在原 :284 位置调用一次。
export function planStagedCandidateOutcome(input: {
  verifiedEvidence: VerifiedRunEvidence
  digest: string
  base: RunEvidenceBase
  initialRecordedEvidence: Record<string, unknown> // { ...verifiedEvidence, candidate_sha256: digest }
  staged: boolean
}): { transition: TaskTransition; recordedEvidence: Record<string, unknown> }
```
- `planStagedCandidateOutcome` 在 `staged === true` 时返回 `{ transition: { ...base, state: 'Finalizing', evidence: verifiedEvidence }, recordedEvidence: { ...initialRecordedEvidence, source_event_id: base.eventId } }`；`staged === false` 时返回 `{ transition: { ...base, state: 'Failed', phase: 'delivery', errorCode: 'candidate_persistence_failed' }, recordedEvidence: initialRecordedEvidence }`。
- `planPreStageRunEvidence` 的 `recordedEvidence` 直接取 `'evidence' in run && run.evidence ? run.evidence : { state: run.state }`；`stage_candidate` 的 `finalMessage` 就是 `candidate`（非空 trim 文本）。

**修改 `evidence-ingestion.ts` 的 `applyRun`（严格保持调用顺序）**
1. 保留 `now = clock()`、`eventId = newId()` 在最前面原位置。
2. 当需要判定 `interrupted` 匹配时（仅在 `evidence?.outcome === 'interrupted'` 时）先调用原有 `transaction(({ executions }) => executions.interrupt(execution.id))` 拿 `interrupt` 事实，再传给 `planPreStageRunEvidence`（保证查询时机与原来一致）。
3. 若返回 `kind: 'skip'`，直接 `return`（保持原 `:277` 行为，receipt 不写）。
4. 若返回 `kind: 'resolved'`，直接得到 `transition/notice/recordedEvidence/finalMessage`。
5. 若返回 `kind: 'stage_candidate'`：
   - 先算 `digest = hash(candidate)`（与原 `:284` 一样仅在此处调用一次 `hash`）；
   - 初始 `recordedEvidence = { ...verifiedEvidence, candidate_sha256: digest }`（verifiedEvidence 去掉 `candidate_text` 的纯解构可在纯函数中完成，建议在 `evidence-transition.ts` 再提供 `candidateEvidenceBase(evidence, digest)` 纯函数，或让 `stage_candidate` 分支直接返回 `verifiedEvidence` 与 `recordedEvidence` 初值，避免 application 重写 JSON 拼装）；
   - `try { if (!candidate.trim()) throw new Error('Empty candidate'); stage(execution.id, candidate, digest); staged = true } catch { staged = false }`（注意保留 `!candidate.trim()` 检查，虽然 `kind: 'stage_candidate'` 只挑非空 candidate，保留它零副作用）；
   - 调 `planStagedCandidateOutcome(..., staged)` 得到 `transition` 与 `recordedEvidence`，`finalMessage` 保留 `stage_candidate` 返回的值（失败时也不丢），`notice` 保持 `undefined`。
6. 后续 `transaction(tx => ...)` 内 receipt 保存、native session 绑定、消息写入、`markCommand` 代码块**完全不动**。

**导出与测试**
- `package.json` 增加 `./execution/evidence-transition`。
- 新增 `tests/unit/evidence-transition.test.mjs`，纯函数测试至少覆盖：
  - `running` 在 `Starting/Recovering/Unknown` 且 `stopRequestedAt === null` 时转 `Running`，在 `Running` 或已请求停止时不产生迁移。
  - `outcome: 'unknown'` 且当前非 `Unknown` → `Unknown` + `errorCode = reason`；当前已是 `Unknown` → 不迁移。
  - `outcome: 'failed'` 且 `evidence === 'not_started'` → `phase: 'preparation'`，其它 evidence → `'execution'`，`notice` 非空。
  - `outcome: 'interrupted'`：interrupt id 匹配且 generation 匹配 → 按 `stopReason === 'timeout'` 分 `TimedOut`/`Interrupted`；不匹配 → `skip`。
  - `normal` + `staged: true` → `Finalizing` 且 `recordedEvidence` 含 `source_event_id`；`staged: false` → `Failed/delivery/candidate_persistence_failed` 且 `recordedEvidence` 不含 `source_event_id`，`finalMessage` 在外层仍保留。

**验证命令**
```bash
pnpm build && node --test tests/unit/evidence-transition.test.mjs
pnpm check:boundaries
node --test tests/integration/execution-recovery.test.mjs tests/integration/codex-worker.test.mjs
```
（若环境无 codex 外部依赖，至少运行 `execution-recovery.test.mjs`、`runtime-diagnostics.test.mjs` 和 `dispatch-wakeup.test.mjs`。）

---

**导航**：[任务索引](./README.md) · [上一任务 TASK-03](./TASK-03-execution-transition-plan-tests.md) · [下一任务 TASK-05](./TASK-05-mark-command-cas.md) · [总览与全局规则](../03-Repository-State-Rules-Task-Execution.md)

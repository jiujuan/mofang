# Platform Core 依赖环修复方案

> 2026-12-25 · 配套审计：[01-Dependency-Cycle-Audit.md](./01-Dependency-Cycle-Audit.md) · 目标：文件级全类型环归零 + 领域级 value 环归零 + 机器防回归

本方案已在内存依赖图上做过完整模拟验证（模拟了全部边的删除、新增和模块归属调整）：

- **修复前**：文件级全类型（value + type）SCC = 1（19 文件、35 个简单环）；领域级 value SCC = 1（`execution ↔ tasks`）。
- **按第 1～3 步模拟后**：文件级全类型 SCC = **0**；文件级 value SCC = **0**；领域级 value SCC = **0**；`tasks` 对 `execution` 的导入 = **0**。
- 不需要把 `LocalTransaction` 搬到 `kernel/`（那会违反 `platform-core/kernel-boundary` 规则：`kernel/` 禁止导入领域 Repo），也不需要新建 10 个领域 `index.ts`（遵循 KISS，本次只拆环）。

## 1. 总体原则

1. **Repo 写入 DTO 跟着 Repo 接口走**：`completeDelivery(plan)` / `change(plan)` / `TasksRepo` 入参用到的类型放在对应 `*-repo.ts`；计算这些计划的 `transition.ts` / `delivery-transition.ts` 单向依赖 Repo 文件，Repo 文件不反向依赖逻辑文件。
2. **按消费端收窄事务参数（依赖倒置，KISS 版）**：领域函数只声明自己用到的 `tx.<repo>` 结构。TypeScript 是结构化类型系统，调用方继续传完整的 `LocalTransaction`，**调用代码一行都不用改**。禁止用 `Pick<LocalTransaction, ...>` 假装收窄——那仍然会 `import` 到 `dependencies.ts` 的整条聚合类型边。
3. **公共导出兼容**：移动类型后，在**原来的导出文件**里用 `export type { X } from '<新位置>'`（常量则 `export { ... }`）再导出。这样 `src/index.ts`、`src/dependencies.ts`、`packages/storage` 和外部测试的导入路径全部不变。因为再导出产生的边本来就是方案要求的「单向方向」，模拟已确认不会成环。
4. **不改业务行为**：只移动类型定义、调整 import 来源、收窄参数类型，不改任何函数实现逻辑。

---

## 2. 第 1 步：4 组类型归位，切断 8 个不含 `dependencies.ts` 的独立环

路径均相对 `packages/platform-core/src/`。

### 1.1 `TaskOverviewFilterTab` 归入 `tasks/task-repo.ts`（拆 #08 环）

- **改动**：
  - 在 `tasks/task-repo.ts` 中定义并导出 `taskOverviewFilterTabs` 常量与 `TaskOverviewFilterTab` 类型（原样从 `task-overview.ts` 第 26～27 行搬过来），删掉第 4 行 `import type { TaskOverviewFilterTab } from './task-overview.js'`。
  - 在 `tasks/task-overview.ts` 中删除这两行的本地定义，改为从 `./task-repo.js` 导入并再导出：

    ```ts
    import type { TaskQueryFilter } from './task-repo.js'
    export { taskOverviewFilterTabs, type TaskOverviewFilterTab } from './task-repo.js'
    ```

    若 `task-overview.ts` 内部（如 `matchesOverviewTab` 参数）还用到 `TaskOverviewFilterTab` 类型，顶部再加一行 `import type { TaskOverviewFilterTab } from './task-repo.js'`。
- **边变化**：删除 `task-repo.ts → task-overview.ts`；新增（或保留）单向 `task-overview.ts → task-repo.ts`。
- **兼容性**：`taskRepoFilter`、`matchesOverviewTab`、`taskOverviewFilterTabs`、`TaskOverviewFilterTab` 继续从 `tasks/task-overview.js` 导出，根入口 `src/index.ts` 第 58 行附近的导出不用改。
- **运行时安全性**：`taskOverviewFilterTabs` 是 const 数组（value 导出），但 `task-repo.ts` 没有任何核心模块的 value 导入，运行时图依然无环。

### 1.2 `AcceptedTurnInput` 归入 `tasks/task-repo.ts`（拆 #09、#16 环）

- **改动**：
  - 把 `AcceptedTurnInput`（原 `tasks/turn-repo.ts:59-66`）移到 `tasks/task-repo.ts`（放在 `AcceptedTask` 前面，供第 79 行 `inputs?: AcceptedTurnInput[]` 直接使用），删除 `task-repo.ts` 第 5 行对 `./turn-repo.js` 的导入。
  - 在 `tasks/turn-repo.ts` 顶部把 `AcceptedTurnInput` 加进已有的 `./task-repo.js` 类型导入，并追加一行 re-export 供 `dependencies.ts:84` 等旧路径继续引用：

    ```ts
    import type { AcceptedTask, AcceptedTurnInput } from './task-repo.js'
    export type { AcceptedTurnInput } from './task-repo.js'
    ```

- **附带归位 `ExecutionCommandRecord`（实施时发现并补入）**：1.3 与 1.4 把带 `event: NewEventRecord` 字段的 Plan 移入 `*-repo.ts` 后，两个 Repo 文件都需要 `import type { NewEventRecord } from '../events/event-repo.js'`。若保留 `task-repo.ts` 对 `execution-repo.ts` 的 `ExecutionCommandRecord` 导入，会形成新的 3 文件独立环 `execution-repo.ts → event-repo.ts → task-repo.ts → execution-repo.ts`。因此将 `ExecutionCommandRecord` 一并移到 `tasks/task-repo.ts`（它是 `TaskRecord.start` 的类型），删除 `task-repo.ts` 对 `execution-repo.ts` 的导入；`execution/execution-repo.ts` 改为 `import type { ExecutionCommandRecord } from '../tasks/task-repo.js'` 并 `export type { ExecutionCommandRecord } from '../tasks/task-repo.js'`（`dependencies.ts:90` 等旧路径无需改）。这样 `task-repo.ts` 不依赖任何相对模块，成为纯类型叶子，保证上述回路不存在。
- **边变化**：删除 `task-repo.ts → turn-repo.ts` 与 `task-repo.ts → execution-repo.ts`；统一为单向 `turn-repo.ts → task-repo.ts`、`execution-repo.ts → task-repo.ts`（`task-overview.ts` 与 `turn-repo.ts` 都不再形成回路，#16 `event-repo → task-repo → turn-repo` 也随之断开）。

### 1.3 `DeliveryCompletionPlan` 归入 `delivery/deliveries-repo.ts`（拆 #03 环）

- **改动**：
  - 把 `DeliveryCompletionPlan`（原 `delivery/delivery-transition.ts:7-18`）移到 `delivery/deliveries-repo.ts`（放在 `DeliveriesRepo` 之前）。`DeliveryCompletionPlan.event` 字段需要 `NewEventRecord` 类型——`deliveries-repo.ts` 顶部需新增一行纯类型导入 `import type { NewEventRecord } from '../events/event-repo.js'`（`event-repo.ts` 只导入 `task-repo` 的 `TaskRecord` 类型，无回路；该边也已包含在模拟内）。
  - 删除 `delivery/deliveries-repo.ts` 第 4 行 `import type { DeliveryCompletionPlan } from './delivery-transition.js'`。
  - 在 `delivery/delivery-transition.ts` 中，把 `DeliveryCompletionPlan` 加进已有的 `./deliveries-repo.js` 导入并再导出：

    ```ts
    import type { DeliveryCompletionPlan, DeliveryCompletionSource } from './deliveries-repo.js'
    export type { DeliveryCompletionPlan } from './deliveries-repo.js'
    ```

- **边变化**：删除 `deliveries-repo.ts → delivery-transition.ts`，统一为单向 `delivery-transition.ts → deliveries-repo.ts`。
- **兼容性**：`dependencies.ts:105` 与 `src/index.ts` 继续从 `delivery/delivery-transition.js` 导入 `DeliveryCompletionPlan`，无需修改。

### 1.4 `ExecutionTransitionPlan` 归入 `execution/execution-repo.ts`（拆 #05、#14、#17、#19～#35 中的一批跨域桥接边）

- **改动**：
  - 把 `ExecutionTransitionPlan`（原 `execution/transition.ts:26-…`）移到 `execution/execution-repo.ts`（放在 `ExecutionsRepo` 之前；接口内引用的字段类型若来自 `transition.ts` 其他本地类型，一并移动或就地内联，确保 `execution-repo.ts` **不反向导入 `transition.ts`**）。删除 `execution/execution-repo.ts` 第 3 行对 `./transition.js` 的导入。
  - `ExecutionTransitionPlan` 含 `TaskReceipt` 与 `NewEventRecord` 字段类型，`execution-repo.ts` 顶部需相应保留 `@mofang/contracts/public` 的 `TaskReceipt` 类型导入，并新增 `import type { NewEventRecord } from '../events/event-repo.js'`；`transition.ts` 移走该接口后不再直接使用 `NewEventRecord`，删掉它原有的 `event-repo.js` 类型导入。
  - 在 `execution/transition.ts` 中从 `./execution-repo.js` 导入并再导出（本步只导入 `ExecutionTransitionPlan`，避免 `noUnusedLocals` 报未使用变量；第 3 步的 3.3 再把 `ExecutionsRepo` 合并进这一行导入）：

    ```ts
    import type { ExecutionTransitionPlan } from './execution-repo.js'
    export type { ExecutionTransitionPlan } from './execution-repo.js'
    ```

- **边变化**：删除 `execution-repo.ts → transition.ts`，替换为单向 `transition.ts → execution-repo.ts`。`execution-repo.ts` 变成只依赖 `@mofang/contracts/public` 的**纯类型叶子**。
- **特别说明**：`execution-repo.ts` 变成纯叶子后，`tasks/task-repo.ts:3` 现有的 `import type { ExecutionCommandRecord } from '../execution/execution-repo.js'` **可以保留不动**——纯叶子不会有出边，不会参与任何环。
- **兼容性**：`src/index.ts`、`dependencies.ts:93` 继续从 `./execution/transition.js` 导入 `ExecutionTransitionPlan`，不变。

> **第 1 步完成后预期**：8 个不含 `dependencies.ts` 的独立环（03、08、09、16、17、21、22、26）全部消除，剩余环只剩经过 `dependencies.ts` 的环。

---

## 3. 第 2 步：6 个领域文件去掉 `dependencies.ts` 反向导入 + 消除 `dependencies.ts → application` 边

> 注意：模拟验证表明，**下面 6 个文件是全部需要切断 `dependencies.ts` 导入的文件集合**，必须 6 个一起改（少任何一个都会剩下对应的 2-环或 3-环）。其余 19 个领域文件即使暂时保留对 `dependencies.ts` 的导入也不会再形成文件环，为控制改动范围本次可以不动（见 §7 可选后续项）。

### 3.1 `context/context-repo.ts`

- 现状：第 2 行导入 `LocalTransaction`；`assembleTurnContext`（第 89 行）、`bindExecutionSession`（第 130 行）、`loadTurnContextView`（第 153 行）的 `tx` 实际只用 `tx.turns` 和 `tx.context`。
- **改法**：
  - 删掉第 2 行 `import type { LocalTransaction } from '../dependencies.js'`。
  - 第 4 行改为 `import type { MessageRecord, TurnsRepo } from '../tasks/turn-repo.js'`（`context-repo.ts` 本来就在 `tasks` 目录外引用 `turn-repo`，无新增模块边）。
  - 文件内定义局部类型 `type ContextTx = { turns: TurnsRepo; context: ContextRepo }`（`ContextRepo` 本文件已定义），把上述 3 个函数的 `tx: LocalTransaction` 改成 `tx: ContextTx`。
- **调用方影响**：无（传入的完整 `tx` 同时具有 `turns` 和 `context` 属性）。

### 3.2 `delivery/delivery-transition.ts`

- 现状：第 3 行导入 `LocalTransaction`；`markDeliveryDelivered`（第 56 行）只使用 `tx.deliveries`。
- **改法**：
  - 删掉第 3 行 `dependencies.js` 导入。
  - 第 5 行导入合并为 `import type { DeliveriesRepo, DeliveryCompletionPlan, DeliveryCompletionSource } from './deliveries-repo.js'`（`DeliveryCompletionPlan` 类型导入与第 1.3 步的 `export type` 分开写即可，符合 `verbatimModuleSyntax`）。
  - `markDeliveryDelivered(tx: { deliveries: DeliveriesRepo }, input: DeliveryCompletionInput)`。

### 3.3 `execution/transition.ts`

- 现状：第 4 行导入 `LocalTransaction`；`transitionExecution`（第 157～159 行）只做 `tx.executions.change(planExecutionTransition(current, change))`。
- **改法**：删掉第 4 行 `dependencies.js` 导入，`transitionExecution(tx: { executions: ExecutionsRepo }, current: TaskRecord, change: TaskTransition)`（`ExecutionsRepo` 已在第 1.4 步从 `./execution-repo.js` 导入）。

### 3.4 `execution/workspace-provider.ts`

- 现状：第 3 行导入 `LocalTransaction`，用于第 121～124 行 `WorkspaceBindingCheck = (tx: LocalTransaction, input: ...) => { sourcePath: string }`。
- 该端口的实现方在 `application/workspace-dispatch.ts:8-18`（`createWorkspaceBindingCheck`），函数体读取 `tx.taskWorkspaces`、`tx.directories`，并把 `tx` 传给 `application/directory-binding.ts` 的 `bindings.requirePinnedTaskBinding(tx, ...)`。
- **改法**：
  1. 将 `application/directory-binding.ts` 里 `requirePinnedTaskBinding` 的参数从 `tx: LocalTransaction` 收窄为 `{ directories: DirectoryRepo; taskWorkspaces: TaskWorkspaceRepo }`（已核实其内部只用这两个 repo）。注意它内部还会调用同文件闭包函数 `requireTrusted(tx, ...)`，因此必须把这条内部辅助调用链一并收窄为 `{ directories: DirectoryRepo }`：`findBinding`、`updateAuthorization`、`observe`、`requireTrusted`（它们的实现都只用 `tx.directories` 与闭包内的 `host.inspect`；不一起收窄会导致把窄 `tx` 传给 `LocalTransaction` 参数的编译错误）。同时给 `DirectoryRepo` / `TaskWorkspaceRepo` 补上 `import type` 导入。
  2. 在 `execution/workspace-provider.ts` 中把 `WorkspaceBindingCheck` 的 `tx` 参数写成与实现方兼容的最小结构类型，只从纯叶子 Repo 文件做 `import type`：
     - `./task-workspace-repo.js`（`TaskWorkspaceRepo`：实测该文件 **0 条 import**，纯类型叶子）
     - `../workspaces/directory-repo.js`（`DirectoryRepo`：实测该文件 **0 条 import**，纯类型叶子）
     - 以及 `requirePinnedTaskBinding` 窄接口要求的其他纯类型叶子 Repo（直接对齐 `requirePinnedTaskBinding` 的参数类型定义，避免两边漂移）。
  3. 删除第 3 行 `dependencies.js` 导入。
  4. **同步修改 `application/workspace-dispatch.ts`（实施时类型检查要求）**：由于 TS 函数参数逆变，把 `WorkspaceBindingCheck` 的 `tx` 收窄后，原实现闭包 `(tx: LocalTransaction, input) => ...` 不再可赋值给该函数类型。把 `workspace-dispatch.ts` 第 10 行改为 `(tx, input) =>`（由函数返回类型 `WorkspaceBindingCheck` 上下文推导 `tx`），并删除第 3 行不再使用的 `import type { LocalTransaction } from '../dependencies.js'`。
- **调用方影响**：宿主/应用层调用方传完整 `LocalTransaction` 给这些函数不受影响；仅 `WorkspaceBindingCheck` 的实现闭包需与端口签名一致（由上下文推导解决）。另外注意在 `import type { ... }` 语句块内部不要再给单个成员加内联 `type` 修饰（TS2206）。

### 3.5 `governance/tool-catalog.ts`

- 现状：第 3 行导入 `LocalTransaction, ServiceDependencies`；第 91～93 行已经写成 `tx: Pick<LocalTransaction, 'tools'>` 和 `deps: Pick<ServiceDependencies, 'clock' | 'newId' | 'hash'>`。
- **改法**：直接删掉 `Pick<...>` 包裹，写成普通内联接口（`ToolCatalogRepo` 就在本文件第 19 行定义）：

  ```ts
  tx: { tools: ToolCatalogRepo },
  actorId: string,
  deps: { clock(): number; newId(): string; hash(content: string): string },
  ```

  删除第 3 行 `dependencies.js` 导入。**零新增 import。**

### 3.6 `identity/local-identity.ts`

- 现状：第 2 行导入 `LocalTransaction, ServiceDependencies`；第 73～76 行：

  ```ts
  interface LocalIdentityDeps extends ServiceDependencies {
    read: Pick<LocalTransaction['identity'], 'account'>
    verify(challengeId: string, proof: LocalProof): boolean
  }
  ```

- **改法**：
  - 第 4 行改为 `import type { IdentityRepo, LocalAccount, LocalInstallation, LocalRole } from './identity-repo.js'`（先确认 `IdentityRepo` 确实在 `identity-repo.ts` 导出——`dependencies.ts:3` 正是从该文件导入的 `IdentityRepo`）。
  - `LocalIdentityDeps` 改为不继承 `ServiceDependencies` 的独立接口。已核实 `createLocalIdentity` 的事务回调里除了 `identity` 还在 `authenticate` 中用到了 `workspaces.addDefault(...)`（`local-identity.ts:108`），因此 `transaction` 回调中的 `tx` 窄类型必须是 `{ identity: IdentityRepo; workspaces: WorkspacesRepo }`（保留 `RunTransaction` 禁止 Promise 结果的签名约束，`WorkspacesRepo` 从纯叶子文件 `../workspaces/workspaces-repo.js` 导入）：

    ```ts
    interface LocalIdentityDeps {
      transaction: <Result>(
        work: (tx: { identity: IdentityRepo; workspaces: WorkspacesRepo }) => Result & (Result extends PromiseLike<unknown> ? never : unknown),
      ) => Result
      clock(): number
      newId(): string
      hash(content: string): string
      read: Pick<IdentityRepo, 'account'>
      verify(challengeId: string, proof: LocalProof): boolean
    }
    ```
  - 删除第 2 行 `dependencies.js` 导入。

### 3.7 移动 `InputObjectStore` 到 `workspaces/input-ref.ts`（切断 `dependencies.ts → application`）

- **原因**：`dependencies.ts:112` 反向 `export type { InputObjectStore } from './application/upload-input.js'`，与 `upload-input.ts:6` 对 `dependencies.ts` 的 `ServiceDependencies` 导入构成 2-环 #01。而 `packages/storage/src/files/inputs.ts:7` 依赖从 `@mofang/platform-core/dependencies` 导入它（受 storage 边界规则约束，不能让 storage 改去导入根入口 `@mofang/platform-core`），所以**保留 `/dependencies` 对该类型的导出**，只把定义下沉到领域层。
- **改法**：
  1. 把 `InputObjectStore` 接口（原 `application/upload-input.ts:16` 起）移到 `workspaces/input-ref.ts`（如有引用的关联类型一并带上或导入；模拟时已验证 `dependencies.ts → input-ref.ts` 与 `upload-input.ts → input-ref.ts` 不产生环）。
  2. `application/upload-input.ts` 删除本地定义，改为：

     ```ts
     import type { InputObjectStore } from '../workspaces/input-ref.js'
     export type { InputObjectStore } from '../workspaces/input-ref.js'
     ```

  3. `dependencies.ts:112` 改为：

     ```ts
     export type { InputObjectStore } from './workspaces/input-ref.js'
     ```

- **兼容性**：根入口 `src/index.ts`（经 `upload-input.js` 再导出）与 `packages/storage/src/files/inputs.ts`（经 `/dependencies`）都不需要改。

> **第 1 + 2 步完成后预期（已模拟验证）**：文件级全类型（value + type）SCC = **0**，35 个文件级环全部消除；`dependencies.ts` 不再引用 `application/`。

---

## 4. 第 3 步：消除领域级 `execution ↔ tasks` 双向 value 依赖

选定单向方向为 **`execution → tasks`**：执行领域的调度、状态迁移、证据接入需要计算和写入任务结果与轮次消息（保留现有 3 条 `execution → tasks` 边不动）；反过来 `tasks` 领域不再依赖 `execution` 领域。

### 4.1 `tasks/task-policy.ts` 直接从 `@mofang/contracts/public` 取状态谓词

- **现状**：第 3～11 行从 `../execution/state-machine.js` 导入并 re-export 8 个符号（`isPendingConfirmationState, isRetryableExecutionState, isTerminalExecutionState, isUnsettledExecutionState`、`unsettledExecutionStates, pendingConfirmationStates, terminalExecutionStates, retryableExecutionStates`）。经核对，`execution/state-machine.ts` 第 3～14 行的这些符号全部原样 re-export 自 `@mofang/contracts/public`。
- **改法**：把这两处 `from '../execution/state-machine.js'` 都改成 `from '@mofang/contracts/public'`。导出符号名、类型名（`UnsettledExecutionState` 等）完全不变。
- **效果**：`task-policy.ts → execution/state-machine.ts` 边删除；`task-policy.ts` 只依赖 contracts 和自己的 `./task-repo.js` 类型。外部从 `task-policy.js` 或 `src/index.ts` 导入这些符号的代码全部不用改。

### 4.2 `taskQueueWait` 上移到应用层

- **现状**：`tasks/task-view.ts` 的 `taskQueueWait`（第 37～49 行）是唯一用到 `execution/directory-admission.ts` 的函数；它的调用方只有：
  - `application/submit-task.ts:160,190,212,234`
  - `application/workbench-overview.ts:29`
- **改法**：
  1. 新建 `application/task-queue-wait.ts`（开头加文件职责注释，例如 `// Cross-domain queue wait projection combining task cooldown and execution directory admission.`）。把 `taskQueueWait` 函数移到该文件。
  2. 窄化 `tx` 参数类型（已按实际源码核实并实施）：`taskDirectoryAdmission` 只读 `tx.directories` 与 `tx.taskWorkspaces`，`directoryAdmissionBlocked` 只读 `tx.leases`。因此把 `execution/directory-admission.ts` 中这两个函数的 `tx` 分别从 `LocalTransaction` 收窄为 `{ directories: DirectoryRepo; taskWorkspaces: TaskWorkspaceRepo }` 与 `{ leases: LeasesRepo }`（补上对应纯叶子 Repo 的 `import type`，并删除该文件对 `dependencies.ts` 的导入）。由于这两个函数不是回调类型，普通函数参数收窄对所有传完整 `tx` 的现有调用方（如 `scheduler.ts:126`）天然兼容；随后在 `application/task-queue-wait.ts` 里把 `taskQueueWait` 的 `tx` 声明为 `QueueWaitTx = { directories: DirectoryRepo; taskWorkspaces: TaskWorkspaceRepo; leases: LeasesRepo }` 即可直接传给这两个函数。
  3. 新文件 imports：
     - `import type { QueueWait } from '@mofang/contracts/public'`
     - `import { activeQueueWait, ... }` / `import { activeQueueWait } from '../tasks/task-view.js'`
     - `import { directoryAdmissionBlocked, taskDirectoryAdmission } from '../execution/directory-admission.js'`
     - 所需的 Repo `type` 导入（来自 `workspaces/directory-repo.js`、`workspaces/task-workspace-repo.js`、`execution/lease-repo.js`）。
  4. 在 `application/submit-task.ts` 和 `application/workbench-overview.ts` 中去掉从 `../tasks/task-view.js` 导入 `taskQueueWait`，改为从 `./task-queue-wait.js` 导入。
  5. 从 `tasks/task-view.ts` 中删除 `taskQueueWait` 函数、删除第 8 行 `../execution/directory-admission.js` 导入；同时把 `taskDeliveries` 的 `tx: LocalTransaction` 改为窄类型 `{ deliveries: DeliveriesRepo }`（`DeliveriesRepo` 用 `import type` 从 `./deliveries-repo.js` 导入），删除第 7 行 `dependencies.js` 导入。

- **第 3 步完成后预期（已模拟验证）**：`tasks/` 不再有任何指向 `execution/` 的 import（value 和 type 都为 0），领域级 value 图 SCC = **0**。`execution → tasks` 的三条 value 边（`scheduler → task-view`、`transition → task`、`evidence-ingestion → turn-transition`）保留为合法单向依赖。

---

## 5. 第 4 步：在边界检查中加入防回归规则

### 5.1 `tooling/boundaries/check.mjs` 增加跨文件图检查

现有 `checkBoundaries()` 只对每个文件独立调用 `inspect()`，发现不了环。改造建议：

1. 在扫描 `packages/platform-core/src` 文件时，顺手收集每个文件的解析后相对导入目标列表（复用现有 `inspect` 里的导入提取正则，或在该处把 import specifier 列表一并返回）。注意要把 `import type` 与 `export type ... from` 也算进边里（防类型环）；解析路径时把 `.js` 映射到 `.ts`，目录映射到 `/index.ts`。
2. 全部文件收集完后跑一次 **Tarjan SCC**（不依赖 `ts-morph` 等新第三方包，纯函数几十行即可）：
   - 任何 `成员数 > 1` 的 SCC、或单文件自环，判定为违规。
   - 为了让报错可定位，违规项挂在 SCC 中按路径排序的第一个文件上，`target` 字段写成闭合链形式，如 `a.ts -> b.ts -> a.ts (dependency cycle)`，使输出沿用现有 `Invalid dependency in <file>: <target>: ... [<rule>]` 格式（`tests/unit/boundaries.test.mjs` 好断言）。
3. **新增规则名与默认配置**：
   - `platform-core/no-file-cycle`：报错文案 `'platform-core source files must not form dependency cycles (including type-only imports)'`。**修复完成后进基线项为 0（不入 `baseline.json`）**，任何新环直接让 `pnpm check:boundaries` 失败。
   - `platform-core/tasks-no-execution-import`：在现有单文件 `inspect()` 内加一条简单判断——源文件位于 `packages/platform-core/src/tasks/`，目标相对路径解析后位于 `packages/platform-core/src/execution/` 即报错（value 与 type 都禁，保住刚收敛的单向边界）。同样 **0 基线豁免**。
   - `validateBaseline` 不需要特殊放行：`baseline.json` 里不写这两个键，有违规即报；若日后误加基线条目，现有的「stale baseline 只减不增」机制会强制清理，不会掩盖问题（前提是环违规也走 `violations` 数组进入 `checkBoundaries` 的 fresh/stale 比对逻辑——建议把环违例也构造成标准 `{ file, line, target, reason, key, rule }` 对象放进 `violations`，自然复用基线与测试框架）。

> **第 4 步实施记录**：`inspect()` 改为返回 `{ violations, imports }` 复用 AST 遍历收集相对引用（含 `import type`、`export type ... from`、`import('...')` 类型节点），`platformCoreCycleViolations` 用 `fileSet` 解析 `.js`→`.ts`、无扩展名与 `index` 文件并跑 Tarjan SCC。每个 SCC 以工作区相对路径排序后的首个文件为锚点，用 BFS 求经过锚点的最短闭环：`target` 输出包内相对闭环链（附 `(dependency cycle)`），`line` 取锚点首条环边的行号，`key` 取锚点之后的路径段（这样现有 `${file} -> ${key}` 拼条正好构成不重复链首的完整闭环）。`baseline.json` 保持 0 豁免；`tests/unit/boundaries.test.mjs` 新增 8 个用例（`tasks-no-execution-import` 的 value/type/re-export 反例、`execution → tasks` 与无环 type/index 导入正例、type-only 2 环、`export type` 3 环与自环、环基线豁免与过期清理），单测总数由 241 增至 249。`docs/architecture/04` 与 `05` 已同步去除「未覆盖依赖环」旧表述并补入新规则与窄 `tx` 约定。

### 5.2 `tests/unit/boundaries.test.mjs` 补测试

按该测试文件现有的「临时目录构造源文件 + 调 `checkBoundaries`」模式补至少 4 个用例：

1. 正例：无环的 A→B→C 链（含 type-only 导入）通过。
2. 反例 1：两个文件通过 `import type` 互相引用 → 报 `platform-core/no-file-cycle`（验证类型环也被抓）。
3. 反例 2：自环或 3 节点环被基线条目豁免的兼容行为（若团队决定允许基线）或不可豁免（若断言 `rule` 不在允许基线列表，按所选语义断言）。
4. 反例 3：`src/tasks/a.ts` 导入 `../execution/b.js`（`import type` 或值导入）→ 报 `platform-core/tasks-no-execution-import`；而 `src/execution/a.ts` 导入 `../tasks/b.js` 通过。

同时更新文档中「边界检查未覆盖依赖环」的旧表述：
- `docs/architecture/04-Project-Structure.md`（「`pnpm check:boundaries` 未覆盖……依赖环」一句，把依赖环改为已覆盖文件级全类型环）。
- `docs/architecture/05-Platform-Core-Structure.md` §4 / §4.2：补一句「领域函数参数按实际用到的 Repo 声明窄结构类型，不从 `dependencies.ts` 反向导入 `LocalTransaction`；`tasks/` 不依赖 `execution/`（单向 `execution → tasks`）」。

---

## 6. 模拟验证记录与实施验收

### 6.1 已做的静态模拟验证

在 AST 提取的完整依赖图上按第 1～3 步精确删边/加边（包括 `transition.ts → execution-repo.ts`、`deliveries-repo.ts → event-repo.ts`、`dependencies.ts → workspaces/input-ref.ts` 等新增类型边）后重算：

| 指标 | 修改前 | 模拟修改后 |
|---|---|---|
| 文件级全类型 SCC（>1 节点或自环） | 1（19 文件） | **0** |
| 文件级 value SCC | 0 | **0** |
| 领域级 value SCC | `[["execution","tasks"]]` | **[]** |
| 领域 → `application` 导入边 | 0 | **0**（保持不变） |
| `kernel` 导入领域 / application | 0 | **0**（保持不变） |

### 6.2 落地实施后的验收命令

在仓库根目录执行：

```bash
pnpm check:boundaries   # 含新增的两条环/方向规则，0 豁免通过
pnpm typecheck          # 验证参数类型收窄在全部调用方通过（重点核对 createWorkspaceBindingCheck、createLocalIdentity）
pnpm test               # 构建 + 单元（含 boundaries.test.mjs、task-domain.test.mjs）+ 契约 + 集成测试
```

- 本次不改动公共契约（`packages/contracts`）和 HTTP 路由，无需更新 `tests/fixtures/contracts/v1.json` 或 `pnpm api:export`。
- 本次不改动界面与 IPC，非必须跑桌面 E2E；若需严格对照 AGENTS.md 全量交付标准，可加跑 `pnpm test:e2e:desktop`。

---

## 7. 风险、易踩坑点与明确不做的事

### 易踩坑点

1. **别漏 `DeliveryCompletionPlan.event` 的 `NewEventRecord` 导入**：`DeliveryCompletionPlan` 移进 `deliveries-repo.ts` 后它引用的 `NewEventRecord` 也要一起 `import type` 过去，否则 `tsc` 报找不到名字。模拟已包含这条边，不产生环。
2. **`transition.ts` 的 `import type` 与 `export type` 分开写**：在 `verbatimModuleSyntax` 下，`import { type X }` 与 `import type { X }` 都行，但 re-export 必须用 `export type { ExecutionTransitionPlan } from './execution-repo.js'`，不要写成不带 `type` 的 `export { ... } from`（会触发 TS1205 / 生成运行时再导出）。
3. **`WorkspaceBindingCheck` 参数收窄要两边同步**：`workspace-provider.ts` 声明的回调参数类型如果比 `application/directory-binding.ts` 的 `requirePinnedTaskBinding` 实际需要的窄，TS 函数参数逆变检查会在 `createWorkspaceBindingCheck` 返回闭包时报类型不兼容。正确做法是先收窄 `requirePinnedTaskBinding` 的 `tx` 类型，让 `WorkspaceBindingCheck['tx']` 与它所需结构一致（或引用同一个从纯叶子 Repo 组装出的窄接口类型）。
4. **`LocalIdentityDeps.transaction` 保持同步约束**：`RunTransaction` 的原签名是 `work: (context: LocalTransaction) => Result & (Result extends PromiseLike<unknown> ? never : unknown)`，展开时不要漏掉 `Result extends PromiseLike<unknown> ? never : unknown` 这一段。
5. **先跑 `tsc -b` 或 `pnpm typecheck` 再跑测试**：测试导入的是 `dist/` 产物，不先编译会读到旧的 `.d.ts` / `.js`（`pnpm test` 内部含 `pnpm build`，顺序执行即可）。

### 本次明确不做（避免过度设计，符合 KISS）

- **不把 `LocalTransaction` 塞进 `kernel/`**：它引用 22 个领域 Repo，放进 `kernel/` 直接违反 `platform-core/kernel-boundary` 规则。
- **不强行给 10 个领域各建 `index.ts` 或消除全部跨域私有导入**：现有 46 处跨域 import 里大多数是无环的类型引用，本次只消除环和 `tasks → execution` 反向依赖，不扩大重构面。
- **不强迫剩余 19 个非 SCC 领域文件全部改掉 `LocalTransaction`**：例如 `execution/scheduler.ts`、`execution/lease.ts` 等不在任何环上，本次保留原样。后续如果团队希望彻底执行 [05 §4.2](../../architecture/05-Platform-Core-Structure.md)，可以再单开一个小任务把它们逐步改成窄结构类型，并加 `platform-core/domain-no-dependencies-import` 规则（配合只减不增基线）。

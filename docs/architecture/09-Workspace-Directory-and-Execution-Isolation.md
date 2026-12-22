# 09 · 工作空间目录绑定与执行隔离技术方案

> 设计提案 R2（评审修订） · 适用 V1.0（单用户成员、本地优先、Desktop + 本地 Web），兼容后续云上环境
>
> [平台架构](./02-Platform-Architecture.md) · [技术架构](./03-Technical-Architecture.md) · [目录架构](./04-Project-Structure.md) · [Platform Core 结构](./05-Platform-Core-Structure.md) · [数据库设计](../data/01-Database-Schema.md) · [MVP 实现方案](../features/mvp-v0.1/00-Implementation-Plan.md) · [ADR-0004 基础设施评估](../ADR/ADR-0004-Infrastructure-Assessment-and-Application-Modules.md)

本文回答三件事：

1. 如何让工作空间绑定选定目录或平台管理的默认目录，并复用 Desktop 和本地 Web 用例；
2. 如何按任务保留工作副本、按轮隔离执行，并在同目录串行或并发运行时安全回写；
3. 本次改动与现有基础设施（状态机、调度、上下文、任务定义）的边界，评估结论见 [ADR-0004](../ADR/ADR-0004-Infrastructure-Assessment-and-Application-Modules.md)。

---

## 0. 结论摘要

- **现状评估**：状态机、调度与租约、上下文构建与快照、任务领域与策略、幂等受理、存储仓储、Worker 协议都已存在。**不新建通用 `infra`/框架包**，新增两个领域模块（`workspaces/directory` 与 `execution/workspace`）并扩展三处（调度租约作用域、任务/执行快照、宿主能力接口），详见 [ADR-0004](../ADR/ADR-0004-Infrastructure-Assessment-and-Application-Modules.md)。
- **目录绑定**。每设备、每工作空间最多一个当前主目录绑定，历史绑定按版本保存。未选择时使用空间专属目录 `~/.mofang-ai/workspaces/<workspace_id>/`。任务固定其受理时的绑定版本，启动和回写仍复核当前授权。绝对路径仅供本机可信进程使用。
- **任务工作副本与执行隔离**。同一任务的多轮共享工作副本，每次执行单独分配临时目录、只读输入和候选输出。默认 `parallel` 保留同空间两任务并发。可选 `serial` 按物理目录排队，复用相同的副本与回写机制。首先交付 staging，符合条件的 Git 仓库在 P3 接入 detached worktree。
- **文件回写**。一轮一份不可变变更集。默认逐轮确认，发生冲突时需重新预览和决定。持久化记录每个文件操作，回写中断后据此核对实际结果。
- **Web 复用**。P1 交付 Desktop 原生目录选择。P5 接入本地 Web 宿主目录选择，沿用 `DirectoryHost` 和同一套绑定授权规则。未来云端由托管存储提供工作副本。

---

## 1. 与现有基础设施的关系

现有状态机、调度与租约、上下文构建与快照、任务领域与策略、幂等受理、存储仓储、Worker 协议已经是按领域组织的基础设施，本次不新建通用 `infra` 包，而是新增 `workspaces/directory`、`execution/workspace` 两个领域模块，固化 `DirectoryHost`、`ExecutionWorkspaceProvider` 两个端口，并扩展调度租约、任务/执行快照与上下文构建三处。完整评估、已有能力盘点与模块清单见 [ADR-0004](../ADR/ADR-0004-Infrastructure-Assessment-and-Application-Modules.md)。

---

## 2. 需求拆解与产品规则

### 2.1 工作空间目录绑定（R1）

- 创建时可使用默认目录或选择本机目录。默认目录在首次使用时创建，在 POSIX 上使用 `0o700`，在 Windows 上使用仅当前用户及必要系统主体可访问的 ACL。默认工作空间走相同流程。平台核验并初始化自己管理的默认目录后授信；遇到无法验证归属的已有目录时提示重选。
- 选择本机目录时由宿主发放一次性授权凭据，再绑定并确认信任。确认应说明 Mofang 会读取目录内容，回写时可能新增、覆盖或删除条目。绑定状态对外显示为 `trusted`、`untrusted`、`missing` 或 `unavailable`，信任决定和可用性分别记录。
- **重绑**。`workspaces.bindDirectory` 统一处理初绑和改绑，用 `expected_revision` 更新当前绑定指针并撤销旧版本的写入授权。历史任务仍展示原绑定版本和交付物。排队任务在派发前复核原绑定，已运行任务保留已开始的隔离执行并阻止旧绑定回写，后续续聊或重试必须通过相同检查。任务的绑定失效后界面提示在当前绑定上发起新任务，原任务保持可查询。
- **目录恢复**。已信任目录临时掉线后，只有物理身份和授权版本仍一致才恢复可用。同一路径上的目录被替换时，使原授权失效并提示重新选择，用户确认后使用新绑定版本。撤权后重新确认只授权随后受理的任务。
- **同目录多空间**。允许重复绑定，确认前提示占用空间名，以调用者可见范围为限。跨空间对同一目录的修改共用目录锁。首期拒绝不同绑定根互相包含。目录绑定按设备保存；另一台设备尚无本地绑定时显示待绑定，旧客户端仍可读取原工作空间信息。

### 2.2 执行隔离（R2）

- **任务粒度**。首轮建立独立的工作副本，后续轮次沿用。每个任务同一时间至多执行一轮。开始一轮前保留可恢复的副本基线，正常产出的变更成为下一轮的文件基础。
- **执行粒度**。每轮重新分配私有 `HOME`、`TEMP`、配置目录、只读输入区和候选输出区。执行只能写入本任务副本和本轮获准的可写位置，范围由 Worker、引擎和受控工具共同执行，详见 §4.2、§6.5。交付扫描仅使用本轮的候选输出，正式交付物按现有交付链路保存。
- **并发策略**。`isolation_policy: 'parallel' | 'serial'` 默认 `parallel`，沿用 `defaultSlotLimits.workspace = 2`。`serial` 在同一物理目录上一次只放行一轮执行，后续任务以 `directory_busy` 排队。策略按当前绑定在派发时读取，已持有的执行槽位在该轮结算前继续有效。两种策略共用副本与回写流程。
- **续聊**。上一轮待回写时，可以先回写、在副本中继续，或丢弃最早待决轮次后从目标目录重建副本。继续执行允许后续轮次基于尚未回写的内容，回写仍按轮次顺序处理。发生跳过、保留两者、丢弃或目标目录未按已确认计划落地时，后续依赖如何处置见 §3.3。
- **回写资格与清理**。只有执行已确认正常结束、写入进程已退出且本轮交付或澄清结果已结算时，才生成可回写变更集。失败、取消、超时或中断先确认写入者退出，再将已准备的副本恢复至轮前基线；部分改动可在原授权范围内按保留期供只读核查。状态不明时隔离副本，并暂停续聊、回写和清理。上一轮结束且变更集全部结清后，按续聊保留期清理；过期的待确认变更先标记 `expired`。正在回写或待恢复的材料保留至核对结束，正式交付物独立保存。副本因保留期清理后再续聊，须复核原绑定授权并明确提示从当前目标目录重建。

### 2.3 同名与冲突提示（R3）

| 场景 | 触发时机 | 提示与选项 |
|---|---|---|
| 绑定目录已被其他工作空间使用 | 创建/重绑工作空间时 | 显示占用空间名；选项：仍然绑定 / 取消 |
| 默认目录子目录已存在 | 创建默认目录绑定时 | 核对平台归属及目录身份后复用，否则提示重选 |
| 回写遇到同名、目标变化或文件类型变化 | 预览与实际应用前 | 展示目标版本和逐项影响，按可用操作选择覆盖、保留两者（`name (2)`）、跳过或取消确认 |
| 回写包含删除 | 预览与实际应用前 | 明确展示待删除条目；新增或修改冲突可选择保留两者，删除冲突只能明确确认删除或跳过 |
| 上一轮变更尚未回写时用户继续追问 | 受理新一轮前 | 先回写再继续 / 在当前副本继续 / 丢弃待决轮次并重建副本 |
| 目录不可用、授权撤销或绑定变更 | 启动、续聊、重试或回写前复核 | 标明目录阶段和原因，保留历史与待核对记录，提示恢复目录或使用当前绑定发起新任务 |

同名判定遵循目标文件系统的大小写、名称规范化及等价规则。无法确认时保守判冲突。保留两者生成的名称也应在写入前检查，目录删除以逐项列出的内容为限。

### 2.4 Web 复用与云端（R4）

- Desktop 和本地 Web 通过 `DirectoryHost` 接入共享的目录授权用例。执行环境由 `ExecutionWorkspaceProvider` 提供任务副本。
- 本地 Web 已启用。浏览器通过本机 `platform-host` 的回环 HTTP 使用宿主目录选择。服务端只允许从批准的根目录浏览，并返回与当前会话、设备和根目录绑定的短期不透明目录句柄，由宿主重新校验并签发一次性授权凭据。路径和目录身份留在宿主侧。
- 路由启用前须落实回环监听、调用者会话验证、允许的 `Host` 与浏览器来源校验。使用 Cookie 的写入请求须具备 CSRF 防护。凭据签发、绑定和信任确认分别校验调用者权限。目录浏览及授权在真实 Web 入口可验证后开放，Desktop 的 P1 继续使用原生对话框。
- 后续云端由托管存储提供按任务隔离的副本，默认采用 `parallel` 和 `staging`。托管目录的展示与公共契约扩展按云端版本另行评审。

---

## 3. 领域模型与数据设计

### 3.1 聚合与不变量

1. **WorkspaceDirectory（当前绑定）**。每设备、每工作空间最多一条当前指针，持有 `current_directory_version_id`、`isolation_policy` 和并发控制用的 `revision`。改绑和信任决定更新修订。默认目录版本须位于平台管理的默认目录根内。
2. **WorkspaceDirectoryVersion（绑定版本）**。归属工作空间、所有者和设备，固定保存类型、显示名、宿主路径和物理目录身份。由可信宿主从打开的目录取得卷或设备标识与目录对象标识（例如 Windows 文件 ID、POSIX inode）。身份信息必须足以发现同路径换目录，无法可靠核验时拒绝访问。独立的授权记录保留 `trust_revision`、授权状态与审计历史，探测结果单独维护。
3. **DirectoryGrant（目录授权凭据）**。宿主选择目录后签发短期一次性凭据，只保存令牌哈希。凭据关联授权会话、设备、所有者、选中的目录身份和用途。`workspaces.create` 或 `workspaces.bindDirectory` 在提交前复核目录身份，随后在同一数据库事务中验证并消费凭据、写入绑定和命令结果。获授权的相同请求重送时返回原回执。
4. **TaskWorkspace（任务工作副本）**。任务受理时固定 `directory_version_id` 和 `trust_revision`，首轮准备时确定 `mode`（`staging` 或 `worktree`）并创建受控副本。保存 `work_root`、副本起始基线、最新可恢复的轮次基线及准备状态。每轮独立保存轮前基线引用和运行目录，启动前再次核对当前指针、授权版本、目录身份及所在设备。
5. **WorkspaceChangeSet（变更集）**。每次符合回写资格的执行最多生成一份变更集。固定变更集 ID、执行/任务/轮次、绑定和授权版本、前序变更集、受保护的内容清单引用及摘要。清单记录每项变更的相对路径、类型、目标期望基线和变更后的内容引用或删除标记。展示摘要可截断，应用依据完整清单。快照、待回写内容及应用日志由平台保存在 Agent 不可改写的位置。

### 3.2 新增表（示意，实际以 Drizzle schema 与 `pnpm db:generate` 为准）

```sql
CREATE TABLE workspace_directory_versions (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('default','selected')),
  canonical_path TEXT NOT NULL,
  display_name TEXT NOT NULL,
  directory_identity TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (workspace_id, owner_id) REFERENCES workspaces(id, owner_id),
  UNIQUE (id, workspace_id, owner_id, device_id),
  CHECK (length(trim(device_id)) between 1 and 512
    and length(trim(canonical_path)) between 1 and 4096
    and length(trim(display_name)) between 1 and 255
    and length(trim(directory_identity)) between 1 and 1024)
);
CREATE INDEX workspace_directory_versions_by_identity
  ON workspace_directory_versions(device_id, directory_identity);

CREATE TABLE workspace_directories (
  workspace_id TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  current_directory_version_id TEXT NOT NULL,
  isolation_policy TEXT NOT NULL DEFAULT 'parallel' CHECK(isolation_policy IN ('parallel','serial')),
  revision INTEGER NOT NULL DEFAULT 1 CHECK(revision > 0),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (workspace_id, device_id),
  FOREIGN KEY (workspace_id, owner_id) REFERENCES workspaces(id, owner_id),
  FOREIGN KEY (current_directory_version_id, workspace_id, owner_id, device_id)
    REFERENCES workspace_directory_versions(id, workspace_id, owner_id, device_id),
  CHECK (updated_at >= created_at)
);
CREATE INDEX workspace_directories_by_owner ON workspace_directories(owner_id, device_id);

CREATE TABLE workspace_directory_authorizations (
  directory_version_id TEXT PRIMARY KEY REFERENCES workspace_directory_versions(id),
  trust_state TEXT NOT NULL CHECK(trust_state IN ('untrusted','trusted','revoked')),
  trust_revision INTEGER NOT NULL DEFAULT 1 CHECK(trust_revision > 0),
  availability TEXT NOT NULL DEFAULT 'available' CHECK(availability IN ('available','missing','unavailable')),
  updated_at INTEGER NOT NULL
);

CREATE TABLE directory_grants (
  token_hash TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES users(id),
  device_id TEXT NOT NULL,
  session_ref TEXT NOT NULL,
  purpose TEXT NOT NULL CHECK(purpose IN ('create','bind')),
  target_workspace_id TEXT REFERENCES workspaces(id),
  canonical_path TEXT NOT NULL,
  directory_identity TEXT NOT NULL,
  display_name TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  consumed_at INTEGER,
  created_at INTEGER NOT NULL,
  CHECK (length(token_hash) = 64),
  CHECK (expires_at > created_at),
  CHECK (consumed_at IS NULL OR consumed_at >= created_at),
  CHECK ((purpose = 'create' AND target_workspace_id IS NULL) OR
         (purpose = 'bind' AND target_workspace_id IS NOT NULL)),
  CHECK (length(trim(device_id)) between 1 and 512
    and length(trim(session_ref)) between 1 and 1024
    and length(trim(canonical_path)) between 1 and 4096
    and length(trim(display_name)) between 1 and 255
    and length(trim(directory_identity)) between 1 and 1024)
);
CREATE INDEX directory_grants_by_owner ON directory_grants(owner_id, device_id);

CREATE TABLE task_workspaces (
  task_id TEXT PRIMARY KEY REFERENCES tasks(id),
  directory_version_id TEXT NOT NULL REFERENCES workspace_directory_versions(id),
  trust_revision INTEGER NOT NULL DEFAULT 1 CHECK(trust_revision > 0),
  mode TEXT CHECK(mode IS NULL OR mode IN ('worktree','staging')),
  work_root TEXT,
  base_ref TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','provisioning','ready','failed','cleaned')),
  error_code TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  cleaned_at INTEGER,
  CHECK (updated_at >= created_at AND (cleaned_at IS NULL OR cleaned_at >= created_at))
);
CREATE INDEX task_workspaces_by_directory ON task_workspaces(directory_version_id, status);

CREATE TABLE turn_workspaces (
  execution_id TEXT PRIMARY KEY REFERENCES executions(id),
  task_id TEXT NOT NULL,
  turn_id TEXT NOT NULL,
  baseline_ref TEXT NOT NULL,
  work_root TEXT NOT NULL,
  execution_root TEXT NOT NULL,
  inputs_root TEXT NOT NULL,
  output_root TEXT NOT NULL,
  access_mode TEXT NOT NULL CHECK(access_mode IN ('read_only','workspace_write')),
  status TEXT NOT NULL DEFAULT 'preparing' CHECK(status IN ('preparing','prepared','sealed','restored','failed','unknown','cleaned')),
  sealed_ref TEXT,
  sealed_digest TEXT,
  error_code TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  settled_at INTEGER,
  FOREIGN KEY (execution_id, task_id) REFERENCES executions(id, task_id),
  FOREIGN KEY (execution_id, turn_id) REFERENCES executions(id, turn_id),
  FOREIGN KEY (task_id) REFERENCES task_workspaces(task_id),
  FOREIGN KEY (turn_id, task_id) REFERENCES turns(id, task_id),
  CHECK (updated_at >= created_at AND (settled_at IS NULL OR settled_at >= created_at))
);
CREATE INDEX turn_workspaces_by_task ON turn_workspaces(task_id, created_at);

CREATE TABLE workspace_changesets (
  id TEXT PRIMARY KEY,
  execution_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  turn_id TEXT NOT NULL,
  predecessor_id TEXT,
  manifest_ref TEXT,                 -- 旧 0014 行为空；新封存的变更集必填
  manifest_digest TEXT,
  baseline_ref TEXT,
  directory_version_id TEXT REFERENCES workspace_directory_versions(id),
  trust_revision INTEGER CHECK(trust_revision IS NULL OR trust_revision > 0),
  status TEXT NOT NULL CHECK(status IN (
    'pending','conflicted','applying','recovery_required','applied',
    'discarded','superseded','expired','failed'
  )),
  summary_json TEXT NOT NULL,
  conflicts_json TEXT,
  reason_code TEXT,
  revision INTEGER NOT NULL DEFAULT 1 CHECK(revision > 0),
  applied_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (execution_id, task_id) REFERENCES executions(id, task_id),
  FOREIGN KEY (execution_id, turn_id) REFERENCES executions(id, turn_id),
  FOREIGN KEY (task_id) REFERENCES task_workspaces(task_id),
  FOREIGN KEY (turn_id, task_id) REFERENCES turns(id, task_id),
  UNIQUE (id, task_id),
  CHECK (json_valid(summary_json) AND (conflicts_json IS NULL OR json_valid(conflicts_json))),
  CHECK (predecessor_id IS NULL OR predecessor_id <> id)
);
CREATE UNIQUE INDEX workspace_changesets_execution_id_unique ON workspace_changesets(execution_id);
CREATE INDEX workspace_changesets_by_task ON workspace_changesets(task_id, created_at);
CREATE INDEX workspace_changesets_by_predecessor ON workspace_changesets(predecessor_id);

CREATE TABLE workspace_apply_operations (
  id TEXT PRIMARY KEY,
  changeset_id TEXT NOT NULL REFERENCES workspace_changesets(id),
  lease_id TEXT NOT NULL,
  confirmed_revision INTEGER NOT NULL CHECK(confirmed_revision > 0),
  preview_digest TEXT NOT NULL CHECK(length(preview_digest) = 64),
  plan_ref TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('queued','applying','recovery_required','completed','closed')),
  writer_id TEXT NOT NULL,
  writer_released_at INTEGER,
  error_code TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  CHECK (writer_released_at IS NULL OR writer_released_at >= created_at)
);
CREATE INDEX workspace_apply_by_changeset ON workspace_apply_operations(changeset_id, created_at);
CREATE UNIQUE INDEX workspace_apply_one_active
  ON workspace_apply_operations(changeset_id) WHERE status IN ('queued','applying','recovery_required');

CREATE TABLE workspace_apply_steps (
  operation_id TEXT NOT NULL REFERENCES workspace_apply_operations(id),
  step_no INTEGER NOT NULL,
  path TEXT NOT NULL,
  action TEXT NOT NULL CHECK(action IN ('create','overwrite','delete','keep_both','skip')),
  expected_before TEXT,
  expected_after TEXT,
  target_path TEXT,
  actual_digest TEXT,
  status TEXT NOT NULL CHECK(status IN ('ready','writing','applied','skipped','unknown','failed')),
  error_code TEXT,
  PRIMARY KEY (operation_id, step_no)
);
```

迁移 0014 建任务副本与初版变更集/回写表；0016 将旧目录行转为版本与授权行（旧指纹永不匹配实际探查，投影为 `untrusted`），`isolation_policy='direct'` 并入 `parallel`，`task_workspaces.mode='direct'` 置空，旧 5 分钟一次性凭据因缺少会话与用途作用域直接丢弃，并从 `executions.failure_phase` 移除 `workspace`（旧值映射为 `preparation`）；0017 新增 `turn_workspaces`；0018 为 `workspace_changesets` 补前序、清单与授权证据列（旧行为空）并新增回写操作与步骤表。`slot_holds.scope_kind` 增加 `directory`：串行轮与回写独占占用槽 1，并行共享轮从槽 2 起分配最小空槽。回写计划中的前后摘要、冲突裁决、临时文件标识和操作顺序一并持久化。变更集继承任务的不可变绑定版本和授权修订。任务、执行、轮次及前序变更集的归属由组合外键与事务校验保证。执行准入由调度槽位管理，回写加锁与恢复由独立操作管理，详见 §6.6。

### 3.3 目录信任与变更集状态机

- **目录信任**。人工确认后由 `untrusted` 进入 `trusted`。拒绝、撤销或改绑使旧版本授权失效。重新确认递增 `trust_revision`。探测仅更新可用性。若身份改变，使原授权失效并以新版本重新绑定。信任决定和状态变化写入审计。
- **变更集**。轮次封存后进入 `pending`；检查发现冲突进入 `conflicted`。只有任务最早一份待决变更集可以应用。预览摘要绑定变更集版本、目标状态和拟应用操作。接受匹配的确认后，变更集进入 `applying`，同时将应用操作记为 `queued`；操作持锁完成写前复核后才进入 `applying`。实际写入前发现变化则关闭本次操作，目标变化时恢复到 `conflicted`，授权失效时标记 `failed`。写入开始后无法安全完成时进入 `recovery_required`。核对后全部执行了确认计划则标记 `applied`，按实际证据结束未完成的操作则标记 `failed`。只有 `pending` 或 `conflicted` 可丢弃或过期。
- **基线推进**。每轮以轮前副本为差异基线，以源目录基线叠加前序变更的预期结果作为回写基线。前序变更全部按原路径及原内容应用时，下轮仍可按原清单预览并复核。如果前序有跳过、保留两者、丢弃、过期或失败结案，依赖它的待决变更集标记 `superseded`，保留可查看的内容和原因。任务续聊前须按目标目录实际状态重建副本。重建前等待正在运行的轮次结束并封存其结果，该轮如依赖已失效的前序也标记 `superseded`。已完成的交付物仍可按原规则查询。

---

## 4. 契约、API 与宿主能力

### 4.1 公共契约变更（`@mofang/contracts/public`）

- v1 的 `workspaceSchema` 增加可选 `directory`，用于展示当前绑定。未实现目录能力的服务端和当前设备尚未绑定的情况，由目录状态查询区分。

```ts
directory: z.object({
  directory_id: idSchema,
  display_name: z.string(),
  kind: z.enum(['default', 'selected']),
  trust: z.enum(['trusted', 'untrusted', 'missing', 'unavailable']),
  isolation_policy: z.enum(['parallel', 'serial']),
  resolved_mode: z.enum(['worktree', 'staging']),
  revision: revisionSchema,
}).optional()
```

- `workspaces.create` 输入增加可选 `directory: { grant_id } | { mode: 'default' }`。先将 `workspaces.rename` 的输入与创建输入解耦，保持其原有严格字段集合。
- `workspaces.bindDirectory` 接收 `{ workspace_id, expected_revision, grant_id }`，首次绑定使用约定的空修订 `0`。返回当前目录及修订。`workspaces.trustDirectory` 接收 `{ workspace_id, directory_id?, expected_revision, decision: 'trusted' | 'rejected' | 'revoked' }`（`directory_id` 可选，用于防止误操作其他版本）。`workspaces.setIsolationPolicy` 接收 `{ workspace_id, expected_revision, isolation_policy }`。
- `workspaces.directoryStatus` 接收 `{ workspace_id }`，返回 `pending_binding`、可选 `directory` 与调用者有权查看的同路径占用空间 `occupied_workspaces`（最多 16 项）。`executions.workspaceChanges` 按 `execution_id` 查询变更集、当前状态、`operation_id?`、`can_apply`、`allowed_actions`，无变更集时 `changeset: null`。
- `executions.previewWorkspaceChanges` 接收 `{ changeset_id, expected_revision, conflicts? }`，返回 `{ changeset_id, execution_id, revision, preview_digest, items, conflicts }`；`items` 为 `{ path, action: 'create' | 'overwrite' | 'delete' | 'keep_both' | 'skip', target_path? }`，`conflicts` 为 `{ path, kind: 'modified' | 'deleted' | 'type_changed' | 'case_collision' }`，`conflicts` 中每项以相对路径 `path` 与 `choice: 'overwrite' | 'keep_both' | 'skip'` 表达。预览包含新增、覆盖、删除、保留两者的实际名称和跳过项。调用者调整选择后重新预览；确认时冲突未清零或摘要不匹配即拒绝。
- `executions.resolveWorkspaceChanges` 接收 `{ changeset_id, expected_revision, resolution: 'apply' | 'discard', preview_digest?, conflicts? }`。应用必须带预览摘要；`overwrite` 对删除冲突表示确认删除变化后的目标，对已改动目标表示按当前内容覆盖。`discard` 不需要预览摘要，仅允许 `pending` 或 `conflicted` 状态，并把依赖它的待决变更集标记 `superseded`、清理任务副本以便续聊重建。回写开始后的取消请求返回当前操作状态；确认前取消只关闭预览，显式丢弃才改变变更集状态。
- `executions.closeWorkspaceChangesRecovery` 接收 `{ changeset_id, operation_id, expected_revision }`，仅在调用者有权管理该变更集、操作处于 `recovery_required`、原写入者已退出且平台已保全现有记录时结案。结案保留已应用项及无法核实的项，操作与依赖变更集按 §3.3 更新。
- `tasks.continue` 发现有待决变更时提示用户选择。先回写或丢弃使用上面的变更集命令，再重新提交续聊。选择在当前副本继续时，续聊命令显式附带用户所见的最早待决变更集 ID 与修订号，服务端在受理事务中核对。
- 写命令须携带幂等键，沿用 `acceptCommand` 的受理与查重规则。回写回执返回操作 ID，`202` 仅表示受理。响应丢失时查询原结果，重送同一意图沿用幂等键并更新请求 ID。平台通过变更集查询和事件报告最终结果。
- 宿主能力 `DirectoryHost` 与 `HostFiles` 并列。`chooseDirectory` 接收绑定用途及适用的目标工作空间，成功时返回 `DirectoryGrantView`，包含 `grant_id`、`display_name`、`expires_at`。凭据及路径不得出现在事件、日志、诊断或样本。
- 事件覆盖 `workspace.directory_bound`、`workspace.directory_trust_changed`、`workspace.directory_unavailable`、`task.workspace_ready`、`execution.changes_ready`、`execution.conflict_detected`、`execution.changes_applied` 和 `execution.changes_recovery_required`。事件携带资源标识与修订号，按现有版本及回放规则接入。
- 目录操作错误包括 `DIRECTORY_UNTRUSTED`、`DIRECTORY_UNAVAILABLE`、`DIRECTORY_GRANT_INVALID`、`DIRECTORY_BUSY`、`WORKSPACE_CONFLICT` 和 `WORKSPACE_RECOVERY_REQUIRED`。目录准备失败在 v1 的 `failure_phase='preparation'` 下用诊断码区分，回写错误写入变更集。既有执行状态和执行结果保持原语义。
- 本地 Web 已启用 `GET /api/v1/directories`（`directories.browse`）与 `POST /api/v1/directories/select`（`directories.select`）及既有公共操作，具体启用路径以 `pnpm api:export` 导出为准；回环 HTTP 仍不启用 `/executions/:execution_id/changes*` 变更集命令（沿用 Desktop 桥接）。两项目录路由只返回显示信息与短期不透明句柄，路径只在宿主侧。SSE 提示流与 Desktop IPC 的传输口径见 [ADR-0006](../ADR/ADR-0006-Assistant-Event-Boundaries-and-Transport-Clarification.md)。

### 4.2 内部契约与 Worker

- 内部 `startPlanSchema` 增加工作区计划 `workspace: { mode, work_root, execution_root, inputs_root, output_root, access_mode }`。Host 只在可信通道传递这些路径。轮前基线由平台保存，Worker 核验目录和访问模式后启动；旧计划仍使用原来的每轮独立目录。
- `cwd` 指向任务副本，`HOME`、`TEMP` 和配置目录指向本轮私有目录。Worker 对允许读写的根、输入只读属性和链接边界逐项实施约束，并约束子进程；结束时确认写入进程均已退出，平台才封存变更。仅切换目录、环境变量或调整 `allowed_roots` 不能提供这项控制。
- **Codex**。现行适配器按 `read-only` 启动。启用文件编辑前，须在支持的系统和引擎版本上验证沙箱只允许写入任务副本及本轮获准位置，并保留现有审批与网络策略。[Codex 启动实现](../../packages/runtime/src/adapters/codex/codex-execution.ts)
- **Pi**。现行适配器以 `--tools read,write,bash` 声明显式白名单，并注入 `tool-guard.mjs` 扩展：Pi 的 `tool_call` 事件在原生工具执行前经 RPC `extension_ui_request/response` 向宿主申请裁决，拒绝即阻断；启动前须收到闸门就绪通知，否则失败关闭。白名单映射 `fs.read`、`fs.write` 与 `shell.exec`（严格参数形状）；适配器在映射前拒绝的调用（未声明工具或参数形状不符）以 `worker.tool_denial` 回报宿主，只写入 `tool.requested` / `tool.decided` 与审计，不创建审批。受控写入仅对 Pi + staging 任务副本开放：默认预设绑定 `fs.read` 与 `fs.write` 且 `approval_mode=required`，写入经宿主策略复核后进入单次确认；需要写入的任务在 Git 仓库目录上改走 staging 副本，worktree 与 Codex 保持只读。[Pi 启动实现](../../packages/runtime/src/adapters/pi-rpc/pi-probe-rpc.ts)
- 引擎、平台或版本无法实施所需权限时，文件编辑明确标为不可用；要求文件写入的执行在准备阶段拒绝启动。Worker 报告脱敏的工作区准备错误。

### 4.3 兼容性

- 按[契约兼容规则](./08-Schema-and-Contracts-Architecture.md#16-schema-版本管理与兼容策略)，v1 保持新增字段可选，继续接受旧响应。保留上一版固定样本，补新字段和操作的正反例。旧客户端接收新响应时可忽略新增字段，新客户端通过目录状态查询确认能力后才发送新字段。已发布的严格枚举遵循原有兼容策略。
- 当前设备上升级前已有的旧工作空间可补默认绑定，首次使用时实际创建目录。已知属于其他设备且当前设备无绑定的空间提示绑定。投影层在尚无绑定时省略 `directory`。
- 已受理的旧任务和历史执行保留原有执行、交付和查询行为；升级后的新任务固定目录版本。旧回执按原意图和已有记录重放，查询旧数据不触发新的目录写入。

---

## 5. 执行流程

```mermaid
sequenceDiagram
    participant U as 用户
    participant P as Platform
    participant S as Scheduler
    participant E as WorkspaceProvider
    participant W as Worker/Agent
    participant C as Changeset
    U->>P: 提交任务（目录已绑定且 trusted）
    P->>P: 固定绑定版本和授权修订
    P-->>S: Queued
    S->>S: 复核授权，原子领取执行槽位（忙则继续排队）
    S->>E: 首轮准备任务副本，后续轮复用
    S->>E: 准备轮前基线和本轮私有执行目录
    alt 准备失败
        S->>P: Failed，preparation 阶段及目录诊断码
    else 成功
        S->>W: start(plan.workspace)
        W-->>P: 运行事实、本轮候选输出和进程退出证据
        alt 正常结束且符合回写资格
            P->>C: 封存本轮不可变变更集
            U->>C: 预览、处理冲突并确认指定版本
            C->>E: 持独立目录锁复核授权和预览
            alt 授权、预览仍有效
                C->>E: 持久化应用计划后逐项写入
                E-->>C: 已应用或进入恢复
            else 授权或目标已变化
                C-->>U: 回写受阻或刷新预览
            end
        else 异常结束或进程状态待确认
            P->>E: 确认退出后恢复轮前基线，状态不明时隔离
        end
    end
```

任务副本准备纳入 `Preparing`，可用 `provisioning_workspace` 表示进度。执行结算与目录回写各有状态和结果。任务进入下一轮前，应完成上一轮副本封存或恢复。待回写的变更集可以继续等待用户确认；已结算的执行及正式交付不等待用户回写。

---

## 6. 隔离实现细节

### 6.1 工作副本提供者接口（`platform-core` 内部端口）

```ts
export interface ExecutionWorkspaceProvider {
  provision(input: { taskId: string; directoryVersionId: string }): Promise<TaskWorkspaceLocation>
  rebuild(input: { taskId: string; directoryVersionId: string }): Promise<TaskWorkspaceLocation>
  prepareTurn(input: { taskId: string; executionId: string }): Promise<TurnWorkspacePlan>
  sealTurn(input: { taskId: string; executionId: string; baselineRef: string }): Promise<SealedChangeManifest>
  restoreTurn(input: { taskId: string; executionId: string; baselineRef: string }): Promise<void>
  cleanup(input: { taskId: string }): Promise<void>
}
```

- `platform-core` 声明端口与领域规则。`packages/runtime/src/workspace/` 提供 `staging` 与 `git-worktree`，由 `platform-host` 装配。`prepareTurn` 返回轮前基线及 §4.2 的内部执行计划。`sealTurn` 将变更操作、目标基线和内容保存为不可变清单，返回其引用及摘要。
- 回写端口用 `changeset_id` 和持久化操作 ID 读取已确认计划，按绑定版本打开目标并逐项应用。它无需访问任务工作副本，即使后续轮次正在运行，也能读取本轮封存的内容。

### 6.2 Git worktree 模式

- **启用条件**。仅支持 Git 可用、目录为仓库根、且所选引擎沙箱能隔离仓库管理数据的组合。仓库子目录、未产生首个提交的空仓库或不满足隔离条件的组合使用 staging，并说明实际模式。
- **工作副本**。首轮由受控宿主用 detached worktree 固定起始提交，后续轮复用。存在未提交改动时提示用户三选一：仅基于当前提交、使用 staging 包含授权范围内的本地文件、取消。暂存本身不会改变 worktree 的起始提交。
- **轮次引用**。每轮由可信宿主封存提交和可回写文件清单。当前引用为 `refs/mofang/tasks/<task_id>/current`，轮次引用为同一命名空间下的 `turn-<n>-<execution_id>`，避免引用的文件/目录名称冲突。按任务保留期清理引用和 worktree，保留期内的封存材料仍可重放。手动保留为分支属于独立的显式操作；首期回写仅处理文件。
- **仓库边界**。linked worktree 默认共享主仓库对象、引用和配置。Agent 只获准访问工作副本的工作文件和该轮私有目录。仓库管理目录和 worktree 的 `.git` 元数据由宿主控制。宿主管理 Git 时须约束项目配置、hooks 和外部过滤器；不能保证这些约束时选用 staging。
- **文件回写**。使用与 staging 相同的封存清单、预览、逐项裁决和恢复流程。回写保持当前分支、`HEAD` 和索引原状。回写时复核目标版本及仓库状态，冲突由用户重新预览和确认。需覆盖主工作区有未提交改动的情况。
- worktree 默认缺少未跟踪及忽略文件（例如 `node_modules`、`.venv`、`.env`）。界面说明差异。Windows 验证覆盖长路径、文件占用、CRLF、大小写及链接处理。

### 6.3 staging 与回写恢复

- **播种**。任务副本存入平台管理的私有目录，首轮从绑定目录播种。优先用实际提供独立写入语义的 reflink，回退为普通递归复制。两者都应用文件数和总大小上限，超限提示缩小目录或使用符合条件的 Git 仓库。仅允许复制获准的普通文件和目录，共享硬链接及越界链接不进入副本。
- **忽略**。默认跳过 Git 管理数据、`node_modules/`、`.mofang/`、常见构建缓存及已知凭证文件。`.mofangignore` 可进一步缩小播种范围。平台保留路径和禁止回写的条目也应在封存和回写时复核。
- **计划与持久化**。仅在用户确认具体预览后受理。执行应用操作时先获取目录独占锁，校验目录身份、当前授权、变更集版本、执行顺序及目标摘要。将确认的操作清单和逐项日志持久化后再写入。文件 I/O 在短数据库事务之外完成。
- **逐项写入**。每步在落盘前记录 `writing` 及目标的预期前后状态。文件新增或替换使用目标侧临时文件和原子重命名，删除遵循已确认清单，操作落盘后记为 `applied`。每项执行前核对目标身份、父目录和基线。平台目录锁只约束平台写者，外部修改仍须探测；无法在受支持平台保证安全写入的情况按冲突处理。
- **恢复**。启动时查找未结束的回写操作。在有权读取原目录且已持锁时，对比逐项记录与磁盘实况。可证明已落地的步骤补记结果；明确未执行且基线、授权仍符合原计划时可以继续；结果不明、授权失效或目标变化则停在 `recovery_required`。用户可查看已应用、未应用和待核对项，必要时按当前证据结束恢复。结案后如需继续处理剩余文件，在当前授权下从实际目录状态发起新一轮或新任务，产生新的变更集后重新确认。恢复保留已写明细和用户的外部改动。
- **故障覆盖**。DB 与文件系统之间存在中断窗口。验收须注入首项写入后退出、重命名后未登记、进程重启期间再次提交、目标同时被外部修改等情况，并核对已应用副作用次数。

### 6.4 serial 串行副本策略

- `serial` 与 `parallel` 使用相同的任务副本、独立执行目录及回写流程。`serial` 只改变同一物理目录的执行准入，目录忙时排队。
- 直写和一键撤销留待后续评审。启用的前提是能够拦截全部写入、删除和子进程文件操作，保留受修改文件的原始字节及必要元数据，并区分 Agent 改动和用户在执行期间的编辑。恢复演练必须覆盖 Git 未提交内容、文件占用、备份上限和外部修改。

### 6.5 路径与权限安全

- 绑定、播种、封存、回写、恢复和清理各自校验实际操作的目录身份与授权根。撤权后的副本清理由宿主在平台管理目录内执行；关联的 Git 管理数据如需访问已撤权的原目录，则等待用户单独授权。实际 I/O 通过目录句柄或等价安全原语约束路径解析，拒绝越界链接和联接点、路径穿越、UNC 与保留设备名。无法安全处理的条目按不支持或冲突反馈。
- 已绑定的原目录由宿主代表用户读取及回写。引擎仅获准访问本任务副本、本轮私有目录和明确授权的只读输入，访问规则同样适用于子进程。工作区内容、项目配置和脚本均按不可信输入处理，目录信任不改变工具、网络或凭证策略。
- 路径只存在于本机存储与可信进程，公共 DTO、事件、日志、诊断及测试样本仅使用获准标识、显示名或相对路径。

### 6.6 并发控制

- **执行准入**。在调度槽位里加入物理目录作用域，与系统、空间和引擎槽位一并申请。所有活跃轮次都登记目录。`parallel` 轮次可共享目录槽位，`serial` 轮次独占同一目录的执行槽位；跨空间混用两个策略时同样遵守独占。申请失败保持 `Queued` 并标记 `directory_busy`。无法确认旧轮次退出时保留占用，沿用执行恢复规则。
- **回写锁**。由独立的持久化回写操作持有，执行结算后仍可加锁。按设备和物理目录身份互斥，包括同一目录的不同路径表示。目录播种及宿主 Git 管理操作须与回写协调。每个文件的最终写入与撤权或切换绑定互斥，写入前核对持锁代际和授权版本。撤权无需等待其余步骤或人工恢复；撤权生效后不得开始新的写入步骤。
- **失联**。回写租约超时只触发恢复检查。原写入者确定退出，或已由可强制执行的机制阻止继续写入后，恢复者才能接管。仍有未核对操作时阻止后续回写，恢复结束才释放目录。执行槽位回收与回写恢复各自记录结果。

---

## 7. 分阶段实施与验证

| 阶段 | 内容 | 验证 |
|---|---|---|
| P0 设计固化 | 评审 R2；同步 ADR、分任务实施计划、产品验收与数据库设计 | 核对通过条件、文档链接与实施范围 |
| P1 目录绑定 | v1 可选契约扩展、绑定版本与授权、默认目录、Desktop 原生选择与确认 | 旧请求/响应及新契约正反例、授权重放和过期、同路径替换、重绑/撤权后历史可查但旧写入受阻、`pnpm db:generate`、`pnpm check`、桌面端到端 |
| P2 parallel 任务副本与回写 | staging 副本、按轮隔离、不可变变更集、确认与冲突处理、持久化应用计划与恢复 | 用真实 Codex/Pi 验证 `WS-004`、`MVP-17`、并发及子进程范围；验证两轮修改同一文件、跳过/丢弃后的依赖处置、失败轮基线恢复、撤权与回写竞争、部分写入故障恢复；执行 `pnpm test:e2e:desktop` |
| P3 Git worktree | 启用条件、引用命名、共享仓库隔离、同一文件回写流程和清理 | 用真实仓库验证同任务多轮引用共存、并发、未提交改动、只写文件且分支/索引不变、隔离失败回退 staging、Windows 文件语义与清理 |
| P4 serial 串行副本 | 跨空间目录独占准入、`directory_busy` 和共享回写流程 | 混合策略、失联期间目录占用、排队与取消、既有 parallel 并发、桌面冒烟 |
| P5 本地 Web | 宿主选择路由、目录句柄及授权凭据、会话与来源校验 | 用实际 Web 入口验证正常选择、越权和跨会话拒绝、凭据过期与重放、错误 Host/来源、CSRF 与路径脱敏；执行 `pnpm api:export` |
| P6 云端（后续） | `managed-volume` 提供者、设备作用域绑定迁移策略 | 按云上版本另立验收 |

---

## 8. 风险与待决问题

1. **支持矩阵**。v0.2.1.1 已在 Windows 10.0.26300.9974 上以真实 Pi 1.10.0 与 Codex 0.171.0 验证只读隔离（Pi `--no-tools`、Codex `sandbox: read-only`，`cwd` 指向任务副本、`HOME/TEMP` 留在本轮私有目录）。现行受控写入仅对 Pi 1.10 + staging 任务副本开放（`workspaceWriteSupported('pi','staging')=true`）：Pi 以 `--tools read,write,bash` 启动，默认预设绑定 `fs.read` + `fs.write`（`approval_mode=required`），真实 Pi 写入用例验证 `write` 在任务副本内创建父目录并落盘；Codex 与 Git worktree 副本保持只读，要求写入的组合在准备阶段以 `WORKSPACE_EDIT_UNSUPPORTED` 拒绝，Git 仓库目录上的写入任务改走 staging 副本。桌面宿主默认启用受控写入（`MOFANG_WORKSPACE_WRITE=disabled` 可关闭）；POSIX 分支未在 POSIX 环境验证。
2. **播种与保留成本**。实施时确定文件数、容量、轮次基线和变更集保留期限，并与正式交付物保留策略协调。恢复所需材料保留到状态核实结束。
3. **目录识别交互**。公共契约使用显示名和脱敏状态。同名目录由可信宿主选择界面帮助辨认。本地 Web 已通过限定根目录与不透明句柄完成选择（P5），桌面端使用原生目录对话框。
4. **文档同步**。[v0.2.1.1 实施任务](../features/v0.2.1.1/00-Implementation-Plan.md)已按 R2 拆解并全部实施；ADR-0004 已于 2026-12-20 同步到 R2（串行语义与 `workspace` 失败阶段两处矛盾已消除）。[数据库设计](../data/01-Database-Schema.md)、[产品验收方案](../product/05-Test-and-Acceptance.md)、本方案 §3.2/§4.1 与 [版本验收证据](../features/v0.2.1.1/evidence/release-acceptance.md)已随 V211-T09 按交付行为校准；未启用的组合与风险见该证据文档。

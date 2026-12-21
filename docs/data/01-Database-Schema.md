# Multi-Agent Platform 数据库表结构与字段设计

> 2026-12-15 · 设计稿 R2 · 产品 V1.0 · SQLite 参考 DDL
>
> [API 架构与操作目录](../architecture/06-API-Architecture.md) · [平台数据归属与状态](../architecture/02-Platform-Architecture.md) · [技术架构](../architecture/03-Technical-Architecture.md) · [核心包与 Repo](../architecture/05-Platform-Core-Structure.md) · [产品需求](../product/01-Product-Requirements.md) · [业务流程](../product/06-Business-Flows-and-Concepts.md)

成员提交两份 CSV 后，平台需要回答三个独立问题。原任务是否已受理？引擎是否已结束？约定文件是否可下载？本设计分别以 `requests` 和 `tasks`、`executions` 和 `receipts`、`delivery_items` 和 `artifacts` 中的记录回答这些问题。§9 用 `T-17` 演示跨表核对。

## 1. 范围、读法与关系

| 章节 | 所属领域 | 表及主要用途 |
|---|---|---|
| §2 | identity、workspaces | `users`、`platform_state`、`auth_sessions`、`user_roles`、`grants`、`workspaces`、`input_refs` 负责初始化、登录、权限与输入 |
| §3 | catalog、agents | `catalog_entries`、`catalog_versions`、`runtime_probes`、`agents`、`drafts`、`agent_versions`、`agent_bindings` 负责受控能力与不可变版本 |
| §4 | tasks、agents、execution | `requests`、`tasks`、`turn_inputs`、`sessions`、`turns`、`messages`、`executions`、`snapshots` 记录受理及固定配置 |
| §5 | execution、runtime | `commands`、`leases`、`slot_holds`、`instances`、`runtime_session_bindings`、`receipts` 维护投递与证据；§5.1 补充 `task_workspaces`、`turn_workspaces`、`workspace_changesets`、`workspace_apply_operations`、`workspace_apply_steps` |
| §2.1 | workspaces | `workspace_directory_versions`、`workspace_directory_authorizations`、`workspace_directories`、`directory_grants` 负责 v0.2.1.1 的目录绑定版本、授权与一次性凭据 |
| §6 | governance、events | `operations`、`approval_requests`、`events`、`outbox` 维护授权、外部效果、事件和可靠通知 |
| §7 | delivery | `delivery_items`、`delivery_attempts`、`artifacts`、`download_tickets` 记录清单、重传和授权取流 |
| §8 | operations | `policies`、`reviews`、`diagnostics`、`audit_log` 维护限制、核查、诊断与审计 |
| §9–10 | 跨领域 | 事务顺序、查询样例、迁移、恢复与验收 |

```mermaid
erDiagram
    USERS ||--o{ WORKSPACES : owns
    WORKSPACES ||--o{ TASKS : contains
    WORKSPACES ||--o{ INPUT_REFS : scopes
    TURNS ||--o{ TURN_INPUTS : fixes
    INPUT_REFS ||--o{ TURN_INPUTS : referenced
    AGENTS ||--o{ AGENT_VERSIONS : publishes
    AGENT_VERSIONS ||--o{ TASKS : selected
    AGENT_VERSIONS ||--o{ AGENT_BINDINGS : binds
    CATALOG_VERSIONS ||--o{ AGENT_BINDINGS : supplies
    TASKS ||--|| SESSIONS : opens
    SESSIONS ||--|{ TURNS : orders
    TURNS ||--|{ MESSAGES : contains
    TURNS ||--|| EXECUTIONS : runs
    EXECUTIONS ||--o{ COMMANDS : issues
    EXECUTIONS ||--o{ OPERATIONS : requests
    OPERATIONS ||--o{ APPROVAL_REQUESTS : requires
    SESSIONS ||--o{ EVENTS : orders
    EXECUTIONS ||--o{ DELIVERY_ITEMS : checks
    DELIVERY_ITEMS ||--o{ DELIVERY_ATTEMPTS : tracks
    DELIVERY_ITEMS ||--o{ ARTIFACTS : accepts
    EVENTS ||--o{ ARTIFACTS : identifies
```

### 1.1 读表约定

- §2–8 依次给出可在空库执行的 `sql` 块。字段旁的注释是字段字典。`PRIMARY KEY` 标识主键，`REFERENCES` 指向父记录，`NOT NULL` 代表必填，允许空值的业务时点见注释。未声明 `DEFAULT` 的必填值由应用提供。删除默认受外键限制。
- `TEXT` 标识由平台生成，接口视为不透明字符串。时间字段统一为 UTC 毫秒整数，传输时转换为带 `Z` 的时间字符串。大小以字节计，摘要为小写 SHA-256 十六进制。布尔值存 `0/1`。`revision` 从 1 开始，条件更新须匹配原修订并加一，影响零行时重新读取。
- `*_json` 仅保存固定结构、快照或受限摘要。数据库检查 JSON 语法，`packages/contracts` 和应用服务检查字段、版本及大小。常用筛选、归属、幂等和关联字段单列。文件字节、原始密钥、登录口令及可直接使用的令牌不入库。内部对象引用只对存储实现可见。
- Platform 统一写库。所有连接启用外键，应用启动时检查。文件传输、模型请求和人工审批等待均在写事务外。下列 `STRICT`、局部唯一索引和 JSON 函数按实际随包驱动试装。DDL 供设计验证，工程迁移由 `packages/storage` 分版本维护。
- 数据库约束与应用约束分工明确。跨表资源授权、至少一个必交项、当前策略、完整快照集合、三类名额联合领取和终态证据由同一业务事务或受控流程检查。V1.0 每任务一个平台会话，按顺序追加多轮，每轮一次执行。

## 2. 身份、工作空间与输入

`auth_sessions` 保存登录状态，`sessions` 保存任务平台会话。首次初始化由一个写事务创建成员、Admin 角色与唯一实例标记。角色是可组合的，资源权限按当前人员身份判断。授权的 `resource_type + resource_id` 由对应领域验证存在性和范围。

```sql
PRAGMA foreign_keys = ON;

CREATE TABLE users (
  id TEXT PRIMARY KEY,                         -- 平台用户 ID
  login_name TEXT NOT NULL UNIQUE,             -- 规范化登录名
  display_name TEXT NOT NULL,                  -- 展示名
  credential_ref TEXT NOT NULL,                -- 身份提供方或安全凭证引用
  status TEXT NOT NULL CHECK(status IN ('active','disabled')), -- 账号状态
  auth_version INTEGER NOT NULL DEFAULT 1,      -- 撤权或角色改变时递增
  revision INTEGER NOT NULL DEFAULT 1,          -- 成员编辑版本
  created_at INTEGER NOT NULL                  -- 开通时间
) STRICT;
CREATE TABLE platform_state (
  singleton INTEGER PRIMARY KEY CHECK(singleton=1), -- 单实例初始化锁
  instance_id TEXT NOT NULL UNIQUE,            -- 当前平台实例，区别于引擎实例
  first_admin_id TEXT NOT NULL REFERENCES users(id), -- 初始化人
  initialized_at INTEGER NOT NULL,             -- 首次开通时间
  security_epoch INTEGER NOT NULL DEFAULT 1    -- 备份恢复时更换，旧凭据失效
) STRICT;
CREATE TABLE auth_sessions (
  id TEXT PRIMARY KEY,                         -- 登录会话 ID
  user_id TEXT NOT NULL REFERENCES users(id),   -- 实际登录用户
  token_hash TEXT NOT NULL UNIQUE,             -- 高熵凭据的摘要
  auth_version INTEGER NOT NULL,               -- 签发时的用户权限版本
  security_epoch INTEGER NOT NULL,             -- 签发时实例安全代际
  issued_at INTEGER NOT NULL,                  -- 签发时间
  expires_at INTEGER NOT NULL,                 -- 到期时间
  revoked_at INTEGER,                          -- 注销或失效时间
  CHECK(expires_at>issued_at)
) STRICT;
CREATE INDEX auth_by_user ON auth_sessions(user_id,expires_at);
CREATE TABLE user_roles (
  user_id TEXT NOT NULL REFERENCES users(id),  -- 角色持有人
  role TEXT NOT NULL CHECK(role IN ('Admin','Builder','Member','Approver')), -- 产品角色
  assigned_by TEXT NOT NULL REFERENCES users(id), -- 授予者，首管理员可自指
  assigned_at INTEGER NOT NULL,                -- 当前授权时间，回收留审计
  PRIMARY KEY(user_id,role)
) STRICT;
CREATE TABLE grants (
  id TEXT PRIMARY KEY,                         -- 授权记录
  user_id TEXT NOT NULL REFERENCES users(id),  -- 被授权人
  resource_type TEXT NOT NULL,                 -- agent、task、workspace、diagnostic 等
  resource_id TEXT NOT NULL,                   -- 类型对应的资源 ID
  action TEXT NOT NULL,                        -- use、edit、publish、delegate、read、review 等
  granted_by TEXT NOT NULL REFERENCES users(id), -- 委派主体
  created_at INTEGER NOT NULL,                 -- 开始时间
  expires_at INTEGER,                          -- 空表示无预定到期时间
  revoked_at INTEGER,                          -- 显式撤销或替换时间
  revision INTEGER NOT NULL DEFAULT 1          -- 更改授权时比较
) STRICT;
CREATE UNIQUE INDEX grant_current ON grants(user_id,resource_type,resource_id,action) WHERE revoked_at IS NULL;
CREATE TABLE workspaces (
  id TEXT PRIMARY KEY,                         -- 逻辑空间 ID
  owner_id TEXT NOT NULL REFERENCES users(id), -- 私有空间所有者
  name TEXT NOT NULL CHECK(length(trim(name))>0), -- 展示名
  is_default INTEGER NOT NULL DEFAULT 0 CHECK(is_default IN (0,1)), -- 首次登录默认空间
  revision INTEGER NOT NULL DEFAULT 1,          -- 改名版本
  created_at INTEGER NOT NULL,                 -- 创建时间
  UNIQUE(id,owner_id)
) STRICT;
CREATE UNIQUE INDEX one_default ON workspaces(owner_id) WHERE is_default=1;
CREATE TABLE input_refs (
  id TEXT PRIMARY KEY,                         -- 客户端提交的 input_ref
  workspace_id TEXT NOT NULL,                  -- 上传归属空间
  owner_id TEXT NOT NULL,                      -- 本版为私有空间成员
  name TEXT NOT NULL,                          -- 规范化后的展示名
  object_ref TEXT NOT NULL UNIQUE,             -- 受控不可变输入版本
  media_type TEXT NOT NULL,                    -- 探测后的类型
  size_bytes INTEGER NOT NULL CHECK(size_bytes>=0), -- 文件大小
  sha256 TEXT NOT NULL CHECK(length(sha256)=64), -- 原始字节摘要
  created_at INTEGER NOT NULL,                 -- 上传完成时间
  expires_at INTEGER NOT NULL,                 -- 授权引用截止时间
  purged_at INTEGER,                           -- 内容已清理时间，元数据可保留
  FOREIGN KEY(workspace_id,owner_id) REFERENCES workspaces(id,owner_id),
  UNIQUE(id,workspace_id), CHECK(expires_at>created_at)
) STRICT;
CREATE INDEX input_expiry ON input_refs(expires_at) WHERE purged_at IS NULL;
```

`grant_current` 只约束未撤销记录的数量。鉴权还要检查期限。重新授权前，事务内先关闭已经到期的旧行。账号停用、角色或授权变更提升 `auth_version`，写审计和失效通知。首次登录并发创建默认空间时，冲突方读取已有记录。

### 2.1 工作空间目录绑定（v0.2.1.1，迁移 0014/0016）

目录绑定拆为不可变版本、当前指针、独立授权与一次性凭据四张表。宿主路径与 `directory_identity` 只存本机表，公共契约只暴露 `directory_id`、显示名与脱敏状态。指针每设备、每工作空间一条；授权与探测结果分开，`trust_revision` 随信任决定递增；凭据只存 64 位令牌哈希并绑定会话、设备、用途与目标空间。

```sql
CREATE TABLE workspace_directory_versions (
  id TEXT PRIMARY KEY,                          -- 目录版本 ID
  workspace_id TEXT NOT NULL,                   -- 归属空间
  owner_id TEXT NOT NULL,                       -- 归属人
  device_id TEXT NOT NULL,                      -- 绑定设备
  kind TEXT NOT NULL CHECK(kind IN ('default','selected')), -- 平台默认目录或用户选择
  canonical_path TEXT NOT NULL,                 -- 宿主规范路径（仅本机）
  display_name TEXT NOT NULL,                   -- 展示名
  directory_identity TEXT NOT NULL,             -- 卷标识 + 目录对象标识，用于发现同路径替换
  created_at INTEGER NOT NULL,
  FOREIGN KEY(workspace_id,owner_id) REFERENCES workspaces(id,owner_id),
  UNIQUE(id,workspace_id,owner_id,device_id),
  CHECK(length(trim(device_id)) BETWEEN 1 AND 512
    AND length(trim(canonical_path)) BETWEEN 1 AND 4096
    AND length(trim(display_name)) BETWEEN 1 AND 255
    AND length(trim(directory_identity)) BETWEEN 1 AND 1024)
) STRICT;
CREATE INDEX workspace_directory_versions_by_identity
  ON workspace_directory_versions(device_id,directory_identity);
CREATE TABLE workspace_directories (
  workspace_id TEXT NOT NULL,                   -- 当前绑定指针
  owner_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  current_directory_version_id TEXT NOT NULL,   -- 当前版本，改绑后指向新版本
  isolation_policy TEXT NOT NULL DEFAULT 'parallel' CHECK(isolation_policy IN ('parallel','serial')),
  revision INTEGER NOT NULL DEFAULT 1 CHECK(revision > 0), -- 改绑、信任与策略变更的比较版本
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY(workspace_id,device_id),
  FOREIGN KEY(workspace_id,owner_id) REFERENCES workspaces(id,owner_id),
  FOREIGN KEY(current_directory_version_id,workspace_id,owner_id,device_id)
    REFERENCES workspace_directory_versions(id,workspace_id,owner_id,device_id),
  CHECK(updated_at>=created_at)
) STRICT;
CREATE INDEX workspace_directories_by_owner ON workspace_directories(owner_id,device_id);
CREATE TABLE workspace_directory_authorizations (
  directory_version_id TEXT PRIMARY KEY REFERENCES workspace_directory_versions(id),
  trust_state TEXT NOT NULL CHECK(trust_state IN ('untrusted','trusted','revoked')), -- 信任决定
  trust_revision INTEGER NOT NULL DEFAULT 1 CHECK(trust_revision > 0), -- 任务与变更集固定的授权代际
  availability TEXT NOT NULL DEFAULT 'available'
    CHECK(availability IN ('available','missing','unavailable')), -- 探测结果，不改变信任决定
  updated_at INTEGER NOT NULL
) STRICT;
CREATE TABLE directory_grants (
  token_hash TEXT PRIMARY KEY,                  -- 令牌 SHA-256，不存明文
  owner_id TEXT NOT NULL REFERENCES users(id),
  device_id TEXT NOT NULL,
  session_ref TEXT NOT NULL,                    -- 签发会话引用
  purpose TEXT NOT NULL CHECK(purpose IN ('create','bind')), -- 创建新空间或绑定既有空间
  target_workspace_id TEXT REFERENCES workspaces(id), -- bind 必填，create 为空
  canonical_path TEXT NOT NULL,
  directory_identity TEXT NOT NULL,
  display_name TEXT NOT NULL,
  expires_at INTEGER NOT NULL,                  -- 默认 5 分钟
  consumed_at INTEGER,
  created_at INTEGER NOT NULL,
  CHECK(length(token_hash)=64),
  CHECK(expires_at>created_at),
  CHECK(consumed_at IS NULL OR consumed_at>=created_at),
  CHECK((purpose='create' AND target_workspace_id IS NULL)
    OR (purpose='bind' AND target_workspace_id IS NOT NULL)),
  CHECK(length(trim(device_id)) BETWEEN 1 AND 512
    AND length(trim(session_ref)) BETWEEN 1 AND 1024
    AND length(trim(canonical_path)) BETWEEN 1 AND 4096
    AND length(trim(display_name)) BETWEEN 1 AND 255
    AND length(trim(directory_identity)) BETWEEN 1 AND 1024)
) STRICT;
CREATE INDEX directory_grants_by_owner ON directory_grants(owner_id,device_id);
```

迁移 0016 把 0014 的 `workspace_directories` 行转为版本与授权行：旧 `fingerprint` 写入 `directory_identity`（不会匹配实际探查，投影为 `untrusted`，需重新授信或重绑），`isolation_policy='direct'` 并入 `parallel`；0014 的旧一次性凭据无会话/用途作用域而直接丢弃。查询旧数据不触发目录写入，旧工作空间在首次提交任务时惰性补默认绑定。

## 3. 能力目录与 Agent 发布

P12、P13 分别管理 Profile、模型、工具和 Skill，物理存储共用目录及版本表。`kind` 由路由确定。Profile 的 `spec_json` 包含引擎类型、隔离要求和启动配置引用，模型包含别名与凭证引用，工具包含参数模式与风险，Skill 包含受控包引用和内容摘要。运行时能力探测与配置版本分开保存。

```sql
CREATE TABLE catalog_entries (
  id TEXT PRIMARY KEY,                         -- 稳定目录项
  kind TEXT NOT NULL CHECK(kind IN ('profile','model','tool','skill')), -- 资源类别
  name TEXT NOT NULL,                          -- 展示名
  status TEXT NOT NULL CHECK(status IN ('enabled','disabled')), -- 是否允许新绑定
  revision INTEGER NOT NULL DEFAULT 1,          -- 编辑和启停版本
  created_at INTEGER NOT NULL,                 -- 登记时间
  UNIQUE(id,kind)
) STRICT;
CREATE TABLE catalog_versions (
  id TEXT PRIMARY KEY,                         -- 固定版本引用，如 pi-profile@2
  entry_id TEXT NOT NULL,                      -- 目录项
  kind TEXT NOT NULL,                          -- 复合外键保证绑定类别匹配
  version_no INTEGER NOT NULL CHECK(version_no>0), -- 同一条目内递增，最大号为当前配置
  spec_json TEXT NOT NULL CHECK(json_valid(spec_json)), -- 分类配置，无密钥值
  digest TEXT NOT NULL,                        -- 配置或包摘要
  created_by TEXT NOT NULL REFERENCES users(id), -- 登记人
  created_at INTEGER NOT NULL,                 -- 版本生成时间
  FOREIGN KEY(entry_id,kind) REFERENCES catalog_entries(id,kind),
  UNIQUE(entry_id,version_no), UNIQUE(id,kind)
) STRICT;
CREATE TABLE runtime_probes (
  id TEXT PRIMARY KEY,                         -- 一次准入检测
  profile_version_id TEXT NOT NULL REFERENCES catalog_versions(id), -- 被测配置版本
  engine TEXT NOT NULL,                        -- codex_app_server 或 pi_rpc
  engine_version TEXT NOT NULL,                -- 实际版本，无法探明时标记 unknown
  adapter_version TEXT NOT NULL,               -- Adapter 版本
  protocol_version TEXT NOT NULL,              -- 原生协议版本
  environment_json TEXT NOT NULL CHECK(json_valid(environment_json)), -- 系统、架构和沙箱
  capabilities_json TEXT NOT NULL CHECK(json_valid(capabilities_json)), -- 每项 support、机制、限制、证据
  health TEXT NOT NULL CHECK(health IN ('available','degraded','disconnected','unavailable')), -- 健康
  compatible INTEGER NOT NULL CHECK(compatible IN (0,1)), -- 组合准入结论
  checked_at INTEGER NOT NULL                  -- 检验时间
) STRICT;
CREATE INDEX latest_probe ON runtime_probes(profile_version_id,checked_at DESC);
CREATE TABLE agents (
  id TEXT PRIMARY KEY,                         -- 稳定 Agent ID
  owner_id TEXT NOT NULL REFERENCES users(id), -- 维护归属，不能据此读取使用者任务
  status TEXT NOT NULL CHECK(status IN ('draft','active','disabled','archived')), -- 可选性
  current_version_id TEXT,                     -- 未发布为空，指向已发布版
  revision INTEGER NOT NULL DEFAULT 1,          -- 目录状态及活动指针的版本
  created_at INTEGER NOT NULL,                 -- 创建时间
  CHECK(status<>'active' OR current_version_id IS NOT NULL),
  FOREIGN KEY(current_version_id,id) REFERENCES agent_versions(id,agent_id)
) STRICT;
CREATE TABLE drafts (
  agent_id TEXT PRIMARY KEY REFERENCES agents(id), -- 每个 Agent 一份当前草稿
  base_version_id TEXT,                        -- 首份草稿为空
  spec_json TEXT NOT NULL CHECK(json_valid(spec_json)), -- 允许缺业务字段的编辑内容
  revision INTEGER NOT NULL DEFAULT 1,          -- 防止覆盖其他编辑者
  updated_by TEXT NOT NULL REFERENCES users(id), -- 最近编辑人
  updated_at INTEGER NOT NULL,                 -- 最近保存时间
  FOREIGN KEY(base_version_id,agent_id) REFERENCES agent_versions(id,agent_id)
) STRICT;
CREATE TABLE agent_versions (
  id TEXT PRIMARY KEY,                         -- 发布版本 ID，如 table-v3
  agent_id TEXT NOT NULL REFERENCES agents(id), -- 所属 Agent
  version_no INTEGER NOT NULL CHECK(version_no>0), -- 单 Agent 递增
  name TEXT NOT NULL,                          -- 当时名称
  spec_json TEXT NOT NULL CHECK(json_valid(spec_json)), -- 职责、指令、能力要求和执行限制
  delivery_spec_json TEXT NOT NULL CHECK(json_valid(delivery_spec_json)), -- 版本化交付规则
  digest TEXT NOT NULL,                        -- 规则与绑定集合的规范摘要
  published_by TEXT NOT NULL REFERENCES users(id), -- 发布人
  published_at INTEGER NOT NULL,               -- 发布时间
  UNIQUE(agent_id,version_no), UNIQUE(id,agent_id)
) STRICT;
CREATE TABLE agent_bindings (
  agent_version_id TEXT NOT NULL REFERENCES agent_versions(id), -- 发布版
  kind TEXT NOT NULL,                          -- profile、model、tool 或 skill
  catalog_version_id TEXT NOT NULL,            -- 精确目录版本
  PRIMARY KEY(agent_version_id,catalog_version_id),
  FOREIGN KEY(catalog_version_id,kind) REFERENCES catalog_versions(id,kind)
) STRICT;
CREATE UNIQUE INDEX single_binding ON agent_bindings(agent_version_id,kind) WHERE kind IN ('profile','model');
CREATE TRIGGER lock_published_version BEFORE UPDATE ON agent_versions
BEGIN SELECT RAISE(ABORT,'immutable agent version'); END;
CREATE TRIGGER lock_catalog_version BEFORE UPDATE ON catalog_versions
BEGIN SELECT RAISE(ABORT,'immutable catalog version'); END;
```

发布事务先创建或读取 Agent，再插入版本及绑定，核对恰好一份 Profile、一份模型和至少一项必交文件后，按预期修订切换活动指针。初始指针为空，解决双向引用。版本、绑定、快照按追加方式维护，Repo 禁止删改已发布配置。局部索引限制上界，下界与绑定集合摘要由发布用例检查。重新探测时核对 `profile_version_id` 的类别及实际环境。

## 4. 任务受理、会话与执行快照

首次受理创建任务、会话和首轮。续聊在原会话追加轮次。每轮一个执行，同一任务最多有一个未结案执行。`turns.result` 保存该轮业务结果，`tasks.result` 投影最新轮，`executions.state` 和 `runtime_outcome` 分别保存执行状态和引擎事实。更新投影时增加任务修订号，旧轮交付与文件可用性独立保留。

```sql
CREATE TABLE requests (
  id TEXT PRIMARY KEY,                         -- 业务受理请求，区别于单次网络追踪 ID
  actor_id TEXT NOT NULL REFERENCES users(id), -- 认证主体
  operation TEXT NOT NULL,                     -- 稳定操作名，如 tasks.submit
  idempotency_key TEXT NOT NULL,               -- 同一意图重试时保持
  request_hash TEXT NOT NULL,                  -- 规范参数、路径资源与输入摘要
  resource_id TEXT NOT NULL,                   -- 首次成功操作对应的资源 ID
  receipt_json TEXT NOT NULL CHECK(json_valid(receipt_json)), -- 最小回执，不存令牌或正文
  accepted_at INTEGER NOT NULL,                -- 首次成功受理时间
  UNIQUE(actor_id,operation,idempotency_key), UNIQUE(id,actor_id)
) STRICT;
CREATE TABLE tasks (
  id TEXT PRIMARY KEY,                         -- Task ID，如 T-17
  request_id TEXT NOT NULL UNIQUE,             -- 来源提交
  owner_id TEXT NOT NULL,                      -- 首版等于提交主体
  workspace_id TEXT NOT NULL,                  -- 所属私有空间
  agent_version_id TEXT NOT NULL REFERENCES agent_versions(id), -- 固定执行版本
  mission_id TEXT CHECK(mission_id IS NULL),    -- 协作版本预留，MVP 为空
  goal TEXT NOT NULL CHECK(length(trim(goal))>0), -- 用户目标
  instructions TEXT,                           -- 补充说明
  result TEXT NOT NULL DEFAULT 'pending' CHECK(result IN
    ('pending','awaiting_input','cancelled','interrupted','timed_out','execution_failed','delivery_failed','delivered')), -- 当前轮结果投影
  diagnostic_id TEXT NOT NULL UNIQUE,          -- 跨进程诊断关联号
  revision INTEGER NOT NULL DEFAULT 1,         -- 列表与详情使用同一投影版本
  accepted_at INTEGER NOT NULL,                -- 排队及统计起点
  updated_at INTEGER NOT NULL,                 -- 最近投影变更
  delivered_at INTEGER,                        -- 首次达到全部必交条件的时间
  FOREIGN KEY(request_id,owner_id) REFERENCES requests(id,actor_id),
  FOREIGN KEY(workspace_id,owner_id) REFERENCES workspaces(id,owner_id),
  UNIQUE(id,workspace_id), UNIQUE(id,owner_id)
) STRICT;
CREATE INDEX tasks_recent ON tasks(owner_id,workspace_id,updated_at DESC,id DESC);
CREATE INDEX tasks_filter ON tasks(owner_id,result,accepted_at DESC,id DESC);
CREATE INDEX tasks_by_agent ON tasks(agent_version_id,accepted_at DESC);
CREATE TABLE turn_inputs (
  turn_id TEXT NOT NULL,                       -- 所属轮次
  task_id TEXT NOT NULL,                       -- 同一任务归属校验
  workspace_id TEXT NOT NULL,                  -- 防跨空间绑定
  input_id TEXT NOT NULL,                      -- 固定对象引用
  position INTEGER NOT NULL CHECK(position>=0), -- 用户提交顺序
  name_key TEXT NOT NULL,                      -- 规范化名称，重名要求改名
  sha256 TEXT NOT NULL,                        -- 受理时摘要，开跑时复核
  PRIMARY KEY(turn_id,input_id), UNIQUE(turn_id,position), UNIQUE(turn_id,name_key),
  FOREIGN KEY(turn_id,task_id) REFERENCES turns(id,task_id),
  FOREIGN KEY(task_id,workspace_id) REFERENCES tasks(id,workspace_id),
  FOREIGN KEY(input_id,workspace_id) REFERENCES input_refs(id,workspace_id)
) STRICT;
CREATE INDEX input_usage ON turn_inputs(input_id);
CREATE TABLE sessions (
  id TEXT PRIMARY KEY,                         -- 平台会话 S-17
  task_id TEXT NOT NULL UNIQUE REFERENCES tasks(id), -- 所有者、版本及 Profile 经任务关联
  last_sequence INTEGER NOT NULL DEFAULT 0 CHECK(last_sequence>=0), -- 已分配的最大平台序号
  replay_floor INTEGER NOT NULL DEFAULT 1,      -- 保留窗口中可回放的最小序号
  created_at INTEGER NOT NULL,                 -- 创建时间
  UNIQUE(id,task_id)
) STRICT;
CREATE TABLE turns (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  turn_no INTEGER NOT NULL CHECK(turn_no>=1),
  request_id TEXT NOT NULL UNIQUE REFERENCES requests(id),
  result TEXT NOT NULL DEFAULT 'pending' CHECK(result IN
    ('pending','awaiting_input','cancelled','interrupted','timed_out','execution_failed','delivery_failed','delivered')),
  created_at INTEGER NOT NULL,
  FOREIGN KEY(session_id,task_id) REFERENCES sessions(id,task_id),
  UNIQUE(session_id,turn_no), UNIQUE(id,task_id), UNIQUE(id,session_id,task_id)
) STRICT;
CREATE TABLE messages (
  id TEXT PRIMARY KEY,
  turn_id TEXT NOT NULL REFERENCES turns(id),
  role TEXT NOT NULL CHECK(role IN ('user','assistant')),
  body TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE(turn_id,role)
) STRICT;
CREATE TABLE executions (
  id TEXT PRIMARY KEY,                         -- 执行 E-17
  task_id TEXT NOT NULL REFERENCES tasks(id),  -- 多轮共享任务
  session_id TEXT NOT NULL,
  turn_id TEXT NOT NULL,                       -- 本轮执行归属
  attempt_no INTEGER NOT NULL DEFAULT 1 CHECK(attempt_no=1), -- 尝试序号
  state TEXT NOT NULL CHECK(state IN ('Queued','Preparing','Starting','Running','WaitingApproval',
    'Interrupting','Recovering','Unknown','NeedsAttention','Finalizing','Cancelled','Interrupted',
    'TimedOut','Failed','Succeeded')),          -- 平台状态机
  runtime_outcome TEXT CHECK(runtime_outcome IN ('normal','failed','interrupted','unknown')), -- 原生终态
  failure_phase TEXT CHECK(failure_phase IN ('preparation','execution','delivery')), -- 失败阶段
  error_code TEXT,                             -- 安全错误分类
  stop_reason TEXT,                            -- 首个停止原因
  stop_requested_at INTEGER,                   -- 取消与发送竞争依据之一
  revision INTEGER NOT NULL DEFAULT 1,         -- 领取、发送、授权消费和停止共同的条件版本
  created_at INTEGER NOT NULL,                 -- 初始尝试创建时间
  deadline_at INTEGER,                         -- 按时限策略确定的实际截止点
  started_at INTEGER,                          -- 可信接收时间
  runtime_ended_at INTEGER,                    -- 原生运行终止时间
  finished_at INTEGER,                         -- 尝试结案时间，可能晚于引擎终止
  FOREIGN KEY(turn_id,session_id,task_id) REFERENCES turns(id,session_id,task_id),
  UNIQUE(turn_id,attempt_no), UNIQUE(id,session_id), UNIQUE(id,task_id),
  CHECK(state<>'Failed' OR failure_phase IS NOT NULL),
  CHECK(state<>'Cancelled' OR started_at IS NULL)
) STRICT;
CREATE INDEX execution_queue ON executions(state,created_at,id);
CREATE UNIQUE INDEX one_unsettled_execution_per_task ON executions(task_id)
  WHERE state IN ('Queued','Preparing','Starting','Running','WaitingApproval',
    'Interrupting','Recovering','Unknown','NeedsAttention','Finalizing');
CREATE TABLE snapshots (
  id TEXT PRIMARY KEY,                         -- 历史快照引用
  execution_id TEXT NOT NULL REFERENCES executions(id), -- 对应执行
  kind TEXT NOT NULL CHECK(kind IN ('spec','context','policy','environment')), -- 执行规格、输入、策略、实际环境
  sequence INTEGER NOT NULL CHECK(sequence>0), -- 同类序号，重新评估追加
  schema_version INTEGER NOT NULL DEFAULT 1,   -- 读取旧快照时选择解析器
  content_json TEXT NOT NULL CHECK(json_valid(content_json)), -- 引用、版本、限制、摘要或决策依据
  digest TEXT NOT NULL,                        -- 规范内容摘要
  captured_at INTEGER NOT NULL,                -- 固定时间
  UNIQUE(execution_id,kind,sequence), UNIQUE(id,execution_id)
) STRICT;
CREATE UNIQUE INDEX one_fixed_snapshot ON snapshots(execution_id,kind) WHERE kind IN ('spec','context');
```

`spec` 包含 AgentVersion、Profile、模型、工具与 Skill 版本、限制、清单版本。`context` 保存本轮实际使用的指令、历史消息标识、附件及历史产物引用、顺序、版本、摘要和授权依据。可续聊的上一轮取会话中最大 `turn_no`，读视图用同一快照加载并按需投影当前轮。`policy` 每次记录主体、规则版本、授权范围、结果和依据。`environment` 在领取后追加实例、探测、租约和实际隔离信息。历史授权不可代替当前授权。

## 5. 命令、名额与运行证据

```sql
CREATE TABLE leases (
  id TEXT PRIMARY KEY,                         -- 租约 ID
  execution_id TEXT NOT NULL REFERENCES executions(id), -- 持有对象
  worker_id TEXT NOT NULL,                     -- Worker 启动身份
  epoch INTEGER NOT NULL CHECK(epoch>0),       -- 同执行单调递增代际
  claimed_at INTEGER NOT NULL,                 -- 领取时间
  heartbeat_at INTEGER NOT NULL,               -- 最后一次可信续租
  expires_at INTEGER NOT NULL,                 -- 过期触发核查
  released_at INTEGER,                         -- 核实后实际归还时间
  UNIQUE(execution_id,epoch), UNIQUE(id,execution_id)
) STRICT;
CREATE UNIQUE INDEX one_live_lease ON leases(execution_id) WHERE released_at IS NULL;
CREATE INDEX stale_leases ON leases(expires_at) WHERE released_at IS NULL;
CREATE TABLE slot_holds (
  lease_id TEXT NOT NULL REFERENCES leases(id), -- 同一租约持有四类名额
  scope_kind TEXT NOT NULL CHECK(scope_kind IN ('system','workspace','engine','directory')), -- 限额维度；directory 按设备与物理目录身份
  scope_id TEXT NOT NULL,                      -- 全局常量、空间 ID、引擎类别或目录作用域 ID
  slot_no INTEGER NOT NULL CHECK(slot_no>=1),  -- 当前策略范围内的编号；directory 槽 1 为独占
  released_at INTEGER,                         -- 未释放为空
  PRIMARY KEY(lease_id,scope_kind)
) STRICT;
CREATE UNIQUE INDEX occupied_slot ON slot_holds(scope_kind,scope_id,slot_no) WHERE released_at IS NULL;
CREATE TABLE instances (
  id TEXT PRIMARY KEY,                         -- 运行实例 ID，与登录实例区分
  worker_id TEXT NOT NULL,                     -- 归属 Worker
  probe_id TEXT NOT NULL REFERENCES runtime_probes(id), -- 本次实际版本组合
  generation INTEGER NOT NULL,                 -- 实例启动代际
  process_ref TEXT NOT NULL,                   -- 受控进程身份，包含启动标记
  connection_state TEXT NOT NULL CHECK(connection_state IN
    ('connecting','connected','suspect','disconnected','closed')), -- 与执行结果分开
  started_at INTEGER NOT NULL,                 -- 实例启动时间
  last_seen_at INTEGER NOT NULL,               -- 最近心跳
  closed_at INTEGER                            -- 确认关闭时间
) STRICT;
CREATE TABLE runtime_session_bindings (
  id TEXT PRIMARY KEY,                         -- 绑定历史编号
  execution_id TEXT NOT NULL REFERENCES executions(id), -- 经执行关联平台会话和轮次
  instance_id TEXT NOT NULL REFERENCES instances(id), -- 通过实例取得引擎、代际和适配器版本
  native_session_id TEXT NOT NULL,             -- Codex Thread 或 Pi 原生会话
  bound_at INTEGER NOT NULL,                   -- 生效时间
  ended_at INTEGER                             -- 失效时间，空表示当前绑定
) STRICT;
CREATE UNIQUE INDEX current_binding ON runtime_session_bindings(execution_id) WHERE ended_at IS NULL;
CREATE UNIQUE INDEX native_binding ON runtime_session_bindings(instance_id,native_session_id) WHERE ended_at IS NULL;
CREATE TABLE commands (
  id TEXT PRIMARY KEY,                         -- 持久化命令编号
  execution_id TEXT NOT NULL REFERENCES executions(id), -- 执行对象
  kind TEXT NOT NULL CHECK(kind IN ('start','interrupt','inspect','resolve_approval','close')), -- 指令类型
  dedupe_key TEXT NOT NULL,                    -- 执行内语义去重键
  phase TEXT NOT NULL CHECK(phase IN ('pending','claimed','sending','accepted','uncertain','voided','rejected','settled')), -- 投递阶段
  lease_id TEXT,                               -- 领取前为空
  instance_id TEXT REFERENCES instances(id),   -- 建立实例前为空
  payload_json TEXT NOT NULL CHECK(json_valid(payload_json)), -- 版本化命令参数，仅含引用
  revision INTEGER NOT NULL DEFAULT 1,         -- 阶段条件更新
  created_at INTEGER NOT NULL,                 -- 命令登记时间
  sent_at INTEGER,                             -- 取得发送权并记录发送意图时间
  accepted_at INTEGER,                         -- 取得接收证明时间
  FOREIGN KEY(lease_id,execution_id) REFERENCES leases(id,execution_id),
  UNIQUE(execution_id,kind,dedupe_key), UNIQUE(id,execution_id)
) STRICT;
CREATE UNIQUE INDEX once_per_execution ON commands(execution_id,kind) WHERE kind IN ('start','interrupt');
CREATE INDEX pending_commands ON commands(phase,created_at,id);
CREATE TABLE receipts (
  id TEXT PRIMARY KEY,                         -- 回执或核查证据引用
  command_id TEXT NOT NULL,                    -- 原命令
  execution_id TEXT NOT NULL,                  -- 命令所属执行
  instance_id TEXT NOT NULL REFERENCES instances(id), -- 证据来源实例
  source_key TEXT NOT NULL,                    -- 原生回执 ID 或稳定来源键
  epoch INTEGER NOT NULL,                      -- 发生时的租约代际
  accepted INTEGER CHECK(accepted IN (0,1)),   -- 空表示回执未给出接收结论
  mode TEXT,                                   -- 中断方式等原生差异
  confirmed_stopped INTEGER CHECK(confirmed_stopped IN (0,1)), -- 空表示停止情况未知
  evidence_json TEXT NOT NULL CHECK(json_valid(evidence_json)), -- 原生关联与受限证据摘要
  received_at INTEGER NOT NULL,                -- 平台接收时间
  FOREIGN KEY(command_id,execution_id) REFERENCES commands(id,execution_id),
  UNIQUE(command_id,source_key)
) STRICT;
```

一条 `start` 在受理阶段没有运行实例。领取后才登记租约，发送前绑定实例并复核当前执行修订。`sent_at` 表示已跨过可靠取消边界。重复停止关联原 `interrupt`，后续原因追加事件。回执先按命令和来源键去重，再核验执行、实例及代际。迟到记录可作为核查依据，不能覆盖更新的终态。

### 5.1 任务副本、每轮工作区与变更集（v0.2.1.1，迁移 0014/0016/0017/0018）

任务受理时固定目录版本与信任修订，首轮确定副本模式并持有 `work_root` 与基线；每轮记录隔离执行根与封存摘要。正常结算轮次最多生成一份不可变变更集，回写操作独立持目录锁并逐项记录证据。`executions.failure_phase` 自 0016 起只允许 `preparation`、`execution`、`delivery`，旧 `workspace` 值在升级时映射为 `preparation`。

```sql
CREATE TABLE task_workspaces (
  task_id TEXT PRIMARY KEY REFERENCES tasks(id), -- 每任务一份复用副本
  directory_version_id TEXT NOT NULL REFERENCES workspace_directory_versions(id),
  trust_revision INTEGER NOT NULL DEFAULT 1 CHECK(trust_revision > 0), -- 受理时固定的授权代际
  mode TEXT CHECK(mode IS NULL OR mode IN ('worktree','staging')), -- 首轮准备后确定；空表示尚未决定
  work_root TEXT,                              -- 任务副本根（仅本机）
  base_ref TEXT,                               -- 最新可恢复基线引用
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','provisioning','ready','failed','cleaned')),
  error_code TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  cleaned_at INTEGER,
  CHECK(updated_at>=created_at AND (cleaned_at IS NULL OR cleaned_at>=created_at))
) STRICT;
CREATE INDEX task_workspaces_by_directory ON task_workspaces(directory_version_id,status);
CREATE TABLE turn_workspaces (
  execution_id TEXT PRIMARY KEY REFERENCES executions(id), -- 每轮私有运行根与封存证据
  task_id TEXT NOT NULL,
  turn_id TEXT NOT NULL,
  baseline_ref TEXT NOT NULL,                  -- 轮前基线引用或提交
  work_root TEXT NOT NULL,
  execution_root TEXT NOT NULL,                -- 本轮私有 HOME/TEMP/配置根
  inputs_root TEXT NOT NULL,
  output_root TEXT NOT NULL,                   -- 本轮候选输出
  access_mode TEXT NOT NULL CHECK(access_mode IN ('read_only','workspace_write')),
  status TEXT NOT NULL DEFAULT 'preparing'
    CHECK(status IN ('preparing','prepared','sealed','restored','failed','unknown','cleaned')),
  sealed_ref TEXT,                             -- 封存清单引用
  sealed_digest TEXT,                          -- 清单摘要，64 位十六进制
  error_code TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  settled_at INTEGER,
  FOREIGN KEY(execution_id,task_id) REFERENCES executions(id,task_id),
  FOREIGN KEY(execution_id,turn_id) REFERENCES executions(id,turn_id),
  FOREIGN KEY(task_id) REFERENCES task_workspaces(task_id),
  FOREIGN KEY(turn_id,task_id) REFERENCES turns(id,task_id),
  CHECK(updated_at>=created_at AND (settled_at IS NULL OR settled_at>=created_at))
) STRICT;
CREATE INDEX turn_workspaces_by_task ON turn_workspaces(task_id,created_at);
CREATE TABLE workspace_changesets (
  id TEXT PRIMARY KEY,
  execution_id TEXT NOT NULL UNIQUE,           -- 每执行最多一份变更集
  task_id TEXT NOT NULL REFERENCES task_workspaces(task_id),
  turn_id TEXT NOT NULL,
  predecessor_id TEXT,                         -- 前序变更集；依赖失效时标 superseded
  manifest_ref TEXT,                           -- 封存清单引用；旧 0014 行为空
  manifest_digest TEXT,
  baseline_ref TEXT,
  directory_version_id TEXT REFERENCES workspace_directory_versions(id), -- 回写目标版本
  trust_revision INTEGER CHECK(trust_revision IS NULL OR trust_revision>0),
  status TEXT NOT NULL CHECK(status IN ('pending','conflicted','applying','recovery_required',
    'applied','discarded','superseded','expired','failed')),
  summary_json TEXT NOT NULL CHECK(json_valid(summary_json)), -- 新增/修改/删除计数
  conflicts_json TEXT CHECK(conflicts_json IS NULL OR json_valid(conflicts_json)),
  reason_code TEXT,                            -- superseded/failed 等原因
  revision INTEGER NOT NULL DEFAULT 1 CHECK(revision>0),
  applied_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY(execution_id,task_id) REFERENCES executions(id,task_id),
  FOREIGN KEY(execution_id,turn_id) REFERENCES executions(id,turn_id),
  FOREIGN KEY(turn_id,task_id) REFERENCES turns(id,task_id),
  UNIQUE(id,task_id),
  CHECK(predecessor_id IS NULL OR predecessor_id<>id)
) STRICT;
CREATE UNIQUE INDEX workspace_changesets_execution_id_unique ON workspace_changesets(execution_id);
CREATE INDEX workspace_changesets_by_task ON workspace_changesets(task_id,created_at);
CREATE INDEX workspace_changesets_by_predecessor ON workspace_changesets(predecessor_id);
```

0014 的旧变更集在 0018 以可空新列（清单、基线、目标版本、授权代际与原因码为空）保留；0016 把 `task_workspaces.mode='direct'` 置空，并将 `task_workspaces.workspace_dir_id` 迁为 `directory_version_id`、补默认 `trust_revision=1`。

| 表 | 用途与约束 |
|---|---|
| `workspace_apply_operations` | 一次确认回写；独立持有 `slot_holds.scope_kind='directory'` 的槽 1 目录锁。字段含 `changeset_id`、`lease_id`、`confirmed_revision`、`preview_digest`（64 位十六进制）、`plan_ref`、`status`（`queued`、`applying`、`recovery_required`、`completed`、`closed`）、`writer_id`、`writer_released_at`、`error_code`、时间戳。`workspace_apply_one_active` 唯一索引保证每变更集至多一个活动操作。 |
| `workspace_apply_steps` | 逐文件计划与证据；主键 `(operation_id, step_no)`。字段含 `path`、`action`（`create`、`overwrite`、`delete`、`keep_both`、`skip`）、`target_path`、`expected_before`、`expected_after`、`actual_digest`、`status`（`ready`、`writing`、`applied`、`skipped`、`unknown`、`failed`）、`error_code`。 |

## 6. 工具调用、审批与事件

```sql
CREATE TABLE operations (
  id TEXT PRIMARY KEY,                         -- 单次真实操作编号
  execution_id TEXT NOT NULL REFERENCES executions(id), -- 所属执行
  initiator_id TEXT NOT NULL REFERENCES users(id), -- 发起任务的实际用户
  binding_id TEXT NOT NULL REFERENCES runtime_session_bindings(id), -- 原生请求作用域
  native_request_id TEXT NOT NULL,             -- 原生请求或受控工具调用标识
  tool_version_id TEXT REFERENCES catalog_versions(id), -- 文件操作可无工具绑定
  action TEXT NOT NULL,                        -- 具体动作
  resource_ref TEXT NOT NULL,                  -- 目标逻辑引用
  resource_version TEXT NOT NULL,              -- 目标版本或存在性前置条件
  arguments_hash TEXT NOT NULL,                -- 规范化参数摘要
  policy_snapshot_id TEXT NOT NULL,            -- 本次评估依据
  decision TEXT NOT NULL CHECK(decision IN ('allow','deny','confirm')), -- 策略决定
  effect TEXT NOT NULL DEFAULT 'NotSent' CHECK(effect IN ('NotSent','Sent','Confirmed','Failed','Unknown')), -- 外部效果
  evidence_ref TEXT,                           -- 结果或核查证据
  created_at INTEGER NOT NULL,                 -- 收到工具请求
  sent_at INTEGER,                             -- 调用发出时间
  finished_at INTEGER,                         -- 已核对效果时间，耗时由此计算
  FOREIGN KEY(policy_snapshot_id,execution_id) REFERENCES snapshots(id,execution_id),
  UNIQUE(binding_id,native_request_id), UNIQUE(id,initiator_id)
) STRICT;
CREATE INDEX effects_for_review ON operations(execution_id,effect);
CREATE TABLE approval_requests (
  id TEXT PRIMARY KEY,                         -- 审批请求编号
  operation_id TEXT NOT NULL,                  -- 绑定唯一操作与参数摘要
  initiator_id TEXT NOT NULL,                  -- 与操作实际发起人一致
  assignee_id TEXT NOT NULL REFERENCES users(id), -- 指定决策人
  independent INTEGER NOT NULL CHECK(independent IN (0,1)), -- 高风险必须置 1
  summary_json TEXT NOT NULL CHECK(json_valid(summary_json)), -- 裁剪后的风险、影响和参数摘要
  status TEXT NOT NULL DEFAULT 'Pending' CHECK(status IN
    ('Pending','Approved','Rejected','Expired','Cancelled','Superseded')), -- 决定状态
  consumption TEXT NOT NULL DEFAULT 'Unused' CHECK(consumption IN ('Unused','Claimed','Invalidated')), -- 消费状态
  revision INTEGER NOT NULL DEFAULT 1,         -- 相反决定、取消及消费竞争版本
  requested_at INTEGER NOT NULL,               -- 请求时间
  expires_at INTEGER NOT NULL,                 -- 决定及消费截止点
  decided_by TEXT REFERENCES users(id),        -- 人工决定者
  decided_at INTEGER,                          -- 人工决定时间
  reason TEXT,                                 -- 决定说明
  claimed_at INTEGER,                          -- 领取一次性执行权的时间
  invalid_reason TEXT,                         -- 撤权、变参、取消等失效原因
  FOREIGN KEY(operation_id,initiator_id) REFERENCES operations(id,initiator_id),
  CHECK(expires_at>requested_at), CHECK(independent=0 OR assignee_id<>initiator_id),
  CHECK(decided_by IS NULL OR decided_by=assignee_id),
  CHECK(status NOT IN ('Approved','Rejected') OR (decided_by IS NOT NULL AND decided_at IS NOT NULL AND decided_at<expires_at)),
  CHECK(consumption<>'Claimed' OR (status='Approved' AND claimed_at IS NOT NULL AND claimed_at<expires_at))
) STRICT;
CREATE UNIQUE INDEX approval_pending ON approval_requests(operation_id) WHERE status='Pending';
CREATE UNIQUE INDEX approval_once ON approval_requests(operation_id) WHERE consumption='Claimed';
CREATE INDEX approval_inbox ON approval_requests(assignee_id,status,expires_at);
CREATE TABLE events (
  id TEXT PRIMARY KEY,                         -- 公共 event_id，亦为 Last-Event-ID
  session_id TEXT NOT NULL,                    -- 排序范围
  execution_id TEXT NOT NULL,                  -- 可追溯到任务和固定版本
  sequence INTEGER NOT NULL CHECK(sequence>0), -- 会话平台序号
  task_revision INTEGER NOT NULL CHECK(task_revision>0), -- 事件提交时的任务修订号，回放时保持不变
  event_version INTEGER NOT NULL DEFAULT 1,    -- 事件契约版本
  event_type TEXT NOT NULL,                    -- 规范类型
  source TEXT NOT NULL,                        -- platform、adapter 或 collector
  source_key TEXT NOT NULL,                    -- 来源去重键，重送保持不变
  payload_json TEXT NOT NULL CHECK(json_valid(payload_json)), -- 受控展示或来源摘要
  occurred_at INTEGER NOT NULL,                -- 发生时间
  received_at INTEGER NOT NULL,                -- 平台接收时间
  FOREIGN KEY(execution_id,session_id) REFERENCES executions(id,session_id),
  UNIQUE(session_id,sequence), UNIQUE(session_id,source,source_key), UNIQUE(id,execution_id)
) STRICT;
CREATE TABLE outbox (
  id TEXT PRIMARY KEY,                         -- 通知编号，消费端去重
  topic TEXT NOT NULL,                         -- 通知类别，含权限失效与事件已提交
  aggregate_id TEXT NOT NULL,                  -- 用户、会话或资源标识
  payload_json TEXT NOT NULL CHECK(json_valid(payload_json)), -- 最小通知，仅带标识、版本和范围
  created_at INTEGER NOT NULL,                 -- 事务登记时间
  next_attempt_at INTEGER NOT NULL,            -- 下次尝试时间
  attempts INTEGER NOT NULL DEFAULT 0,         -- 已尝试次数
  published_at INTEGER                         -- 已投递时间
) STRICT;
CREATE INDEX notifications_due ON outbox(next_attempt_at) WHERE published_at IS NULL;
```

`operations` 是任务内工具或文件操作，`requests` 是客户端意图，两者独立去重。`approval_requests.status` 保留人的决定，取消或撤权后通过 `consumption='Invalidated'` 和失效原因解释旧批准为何不可用。高风险分级取自策略，实际身份取自任务所有者，服务端验证绑定所属会话。领取后出现崩溃时走效果核查，禁止将已领取改回未使用。

## 7. 交付、来源与下载

任务首发时固定交付要求，执行确定进入交付后按本轮复制清单项和规则。`delivery_items` 记录本轮逐项质量与传输结果。澄清轮保留最终消息和 `awaiting_input` 结果。`delivery_attempts` 每行记录一个候选文件的一次传输。重传沿用原尝试的来源事件、文件身份和摘要，应用事务另行核对前次失败原因及尝试序号。最终对象与尝试、清单项、来源事件必须属于同一次执行。缺件只更新清单项，不伪造文件或来源事件。

```sql
CREATE TABLE delivery_items (
  id TEXT PRIMARY KEY,                         -- 清单项编号
  execution_id TEXT NOT NULL REFERENCES executions(id), -- 交付所属执行
  item_key TEXT NOT NULL,                      -- 发布清单内稳定键，如 summary
  required INTEGER NOT NULL CHECK(required IN (0,1)), -- 是否必交
  min_count INTEGER NOT NULL CHECK(min_count>=0), -- 合格文件数下限
  max_count INTEGER NOT NULL,                  -- 允许数量上限
  rule_json TEXT NOT NULL CHECK(json_valid(rule_json)), -- 清单版本、名称或匹配规则、格式、大小范围
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN
    ('pending','checking','missing','invalid','transferring','transfer_failed','verified')), -- 项目结果
  reason_code TEXT,                            -- 缺件、格式、安全或传输原因
  revision INTEGER NOT NULL DEFAULT 1,         -- 多份文件并发汇总版本
  CHECK(max_count>=min_count AND max_count>=1), CHECK(required=0 OR min_count>=1),
  UNIQUE(execution_id,item_key), UNIQUE(id,execution_id)
) STRICT;
CREATE TABLE delivery_attempts (
  id TEXT PRIMARY KEY,                         -- 传输尝试编号
  task_id TEXT NOT NULL,                       -- 连接清单与执行
  item_id TEXT NOT NULL,                       -- 目标清单项
  execution_id TEXT NOT NULL,                  -- 来源执行
  source_event_id TEXT NOT NULL,               -- 引擎文件事件或收集器发现事件
  source_file_id TEXT NOT NULL,                -- 冻结后的源身份，跨重传保持一致
  source_ref TEXT NOT NULL,                    -- 内部封存对象引用
  sha256 TEXT NOT NULL CHECK(length(sha256)=64), -- 已复核的源摘要
  attempt_no INTEGER NOT NULL CHECK(attempt_no>0), -- 同一源递增序号
  retry_of TEXT,                               -- 第一次传输为空，重传指向上一尝试
  trigger_kind TEXT NOT NULL CHECK(trigger_kind IN ('initial','automatic','manual')), -- 发起方式
  status TEXT NOT NULL CHECK(status IN ('queued','uploading','failed','verified')), -- 尝试状态
  error_code TEXT,                             -- 失败分类，仅传输故障可重传
  protected_until INTEGER,                     -- 可恢复期间保护，未知效果另行阻塞清理
  source_purged_at INTEGER,                    -- 源文件清理确认
  created_at INTEGER NOT NULL,                 -- 尝试登记时间
  finished_at INTEGER,                         -- 决定时间
  FOREIGN KEY(item_id,execution_id) REFERENCES delivery_items(id,execution_id),
  FOREIGN KEY(execution_id,task_id) REFERENCES executions(id,task_id),
  FOREIGN KEY(source_event_id,execution_id) REFERENCES events(id,execution_id),
  UNIQUE(execution_id,source_file_id,attempt_no),
  UNIQUE(id,execution_id,item_id,source_file_id,sha256),
  UNIQUE(id,execution_id,item_id,source_file_id,sha256,source_event_id),
  FOREIGN KEY(retry_of,execution_id,item_id,source_file_id,sha256,source_event_id)
    REFERENCES delivery_attempts(id,execution_id,item_id,source_file_id,sha256,source_event_id),
  CHECK((trigger_kind='initial' AND retry_of IS NULL AND attempt_no=1) OR
        (trigger_kind<>'initial' AND retry_of IS NOT NULL AND retry_of<>id AND attempt_no>1))
) STRICT;
CREATE UNIQUE INDEX one_upload ON delivery_attempts(execution_id,source_file_id) WHERE status IN ('queued','uploading');
CREATE INDEX delivery_history ON delivery_attempts(item_id,created_at DESC);
CREATE TABLE artifacts (
  id TEXT PRIMARY KEY,                         -- 正式文件编号，下载依据
  attempt_id TEXT NOT NULL UNIQUE,             -- 成功的尝试，来源事件经此关联
  execution_id TEXT NOT NULL,                  -- 原执行
  item_id TEXT NOT NULL,                       -- 已匹配清单项
  source_file_id TEXT NOT NULL,                -- 同源文件只能登记一次
  sha256 TEXT NOT NULL,                        -- 落存复读摘要，必须与尝试一致
  name TEXT NOT NULL,                          -- 展示与另存建议名
  media_type TEXT NOT NULL,                    -- 实际格式
  size_bytes INTEGER NOT NULL CHECK(size_bytes>=0), -- 落存后实际大小
  object_ref TEXT NOT NULL UNIQUE,             -- 不可覆盖的内部对象版本
  validation_json TEXT NOT NULL CHECK(json_valid(validation_json)), -- 基础和安全校验结果
  availability TEXT NOT NULL CHECK(availability IN ('available','expired','unavailable','quarantined')), -- 当前可取回性
  registered_at INTEGER NOT NULL,              -- 登记时间
  expires_at INTEGER,                          -- 正式内容保留截止
  purged_at INTEGER,                           -- 仅内容清除，保留来源
  FOREIGN KEY(attempt_id,execution_id,item_id,source_file_id,sha256)
    REFERENCES delivery_attempts(id,execution_id,item_id,source_file_id,sha256),
  UNIQUE(execution_id,source_file_id)
) STRICT;
CREATE INDEX artifacts_by_item ON artifacts(item_id,availability);
CREATE INDEX artifacts_expiry ON artifacts(expires_at) WHERE purged_at IS NULL;
CREATE TABLE download_tickets (
  token_hash TEXT PRIMARY KEY,                 -- 仅存随机取流凭据摘要
  artifact_id TEXT NOT NULL REFERENCES artifacts(id), -- 单文件
  auth_session_id TEXT NOT NULL REFERENCES auth_sessions(id), -- 绑定登录会话和主体
  auth_version INTEGER NOT NULL,               -- 签发时权限版本
  issued_at INTEGER NOT NULL,                  -- 签发时间
  expires_at INTEGER NOT NULL,                 -- 短效期限
  revoked_at INTEGER,                          -- 撤权失效
  consumed_at INTEGER,                         -- 首次开始取流，重复下载重新签发
  CHECK(expires_at>issued_at)
) STRICT;
```

## 8. 配置、诊断和审计

```sql
CREATE TABLE policies (
  id TEXT PRIMARY KEY,                         -- 固定规则版本引用
  scope_kind TEXT NOT NULL CHECK(scope_kind IN ('system','workspace','engine')), -- 生效维度
  scope_id TEXT NOT NULL,                      -- 与 slot_holds 对应的范围
  revision INTEGER NOT NULL CHECK(revision>=1), -- 范围内版本
  limits_json TEXT NOT NULL CHECK(json_valid(limits_json)), -- 并发、时限、大小、次数、保留和授权规则
  effective_at INTEGER NOT NULL,               -- 生效时间，取已生效的最高版本
  changed_by TEXT NOT NULL REFERENCES users(id), -- 操作管理员
  reason TEXT NOT NULL,                        -- 变更原因
  UNIQUE(scope_kind,scope_id,revision)
) STRICT;
CREATE TABLE reviews (
  id TEXT PRIMARY KEY,                         -- 人工核查记录 ID
  execution_id TEXT NOT NULL REFERENCES executions(id), -- 待核查执行
  reviewer_id TEXT NOT NULL REFERENCES users(id), -- 有核查权限的操作人
  expected_revision INTEGER NOT NULL,          -- 所依据执行修订号
  evidence_json TEXT NOT NULL CHECK(json_valid(evidence_json)), -- 最近可信事实、时间、回执引用
  conclusion TEXT NOT NULL CHECK(conclusion IN ('unresolved','running','not_sent','stopped','timed_out','failed','normal')), -- 证据结论
  reason TEXT NOT NULL,                        -- 判定依据
  created_at INTEGER NOT NULL                  -- 核查时间
) STRICT;
CREATE INDEX review_history ON reviews(execution_id,created_at DESC);
CREATE TABLE diagnostics (
  id TEXT PRIMARY KEY,                         -- 单条脱敏片段 ID
  diagnostic_id TEXT NOT NULL,                 -- 诊断关联号，可供多进程共用
  trace_id TEXT NOT NULL,                      -- 请求或进程链路 ID
  execution_id TEXT REFERENCES executions(id), -- 提交前错误可空
  component TEXT NOT NULL,                     -- platform、worker、adapter、storage 等
  code TEXT NOT NULL,                          -- 分类码
  evidence_json TEXT NOT NULL CHECK(json_valid(evidence_json)), -- 限长、脱敏证据及协议版本
  created_at INTEGER NOT NULL,                 -- 采集时间
  expires_at INTEGER NOT NULL                  -- 诊断内容的保留期限
) STRICT;
CREATE INDEX diag_lookup ON diagnostics(diagnostic_id,created_at);
CREATE TABLE audit_log (
  id TEXT PRIMARY KEY,                         -- 追加式审计记录
  actor_id TEXT REFERENCES users(id),          -- 用户动作必填，系统动作可空
  actor_kind TEXT NOT NULL CHECK(actor_kind IN ('user','system','worker')), -- 实际操作主体类型
  action TEXT NOT NULL,                        -- 变更或敏感读取动作
  resource_type TEXT NOT NULL,                 -- 目标类型
  resource_id TEXT NOT NULL,                   -- 目标编号
  outcome TEXT NOT NULL,                       -- 允许、拒绝、失败及原因分类
  reason TEXT,                                 -- 受控原因，紧急操作必填
  trace_id TEXT NOT NULL,                      -- 请求关联
  changes_json TEXT NOT NULL CHECK(json_valid(changes_json)), -- 脱敏前后版本和受影响范围
  created_at INTEGER NOT NULL,                 -- 时间
  CHECK(actor_kind<>'user' OR actor_id IS NOT NULL)
) STRICT;
CREATE INDEX audit_resource ON audit_log(resource_type,resource_id,created_at DESC);
CREATE INDEX audit_actor ON audit_log(actor_id,created_at DESC);
```

策略变更追加版本，由服务比较预期版本。不同范围的并发上限同时满足，敏感动作授权取允许范围的交集。诊断正文过期后仅保留允许的核查摘要与审计关联。审计查询按资源和字段权限过滤，审计写入失败时敏感变更不能独立提交。

## 9. 事务与查询实例

| API 操作或内部事件 | 同一短写事务内的动作 | 提交后与竞争处理 |
|---|---|---|
| `tasks.submit` | 按受理键查重，校验归属、版本、授权和摘要。写请求、任务、会话、首轮、用户消息、输入关联、执行、快照、首事件、启动命令和通知 | 竞争方重读已提交回执，同键改内容报冲突。失败回滚后 Worker 无工作可领 |
| `tasks.continue` | 校验原任务和会话权、幂等键、上一轮及结案状态。追加消息、轮次、输入快照、执行和启动意图 | 同键查回原轮。不同键竞争仅受理一个意图。不存在由受理失败生成的 `start` 命令 |
| `worker.claim` | 按受理时间选可运行项，重查命令阶段、执行修订、取消与当前限额。插入一条租约及三条名额占用，再更新执行、命令和投影 | 冲突整体回滚，检查其他可运行任务。租约过期仅触发核查 |
| `worker.prepareSend` 与 `tasks.cancel` | 验证预期执行属于当前轮，比较执行修订与命令阶段，先提交者取得发送权或作废启动命令。取消使待决和未消费批准失效 | 进入 `sending` 后按可能已发送处理。核实进程及关联调用结束后一次归还租约和三类名额 |
| `approvals.approve` 与 `worker.consume` | 人的决定和实际消费分两次提交。消费核对授权、有效期、参数、资源、策略与取消标记，按操作编号条件领取 | 提交领取后只调用一次。发送未确认时保留现场核实效果 |
| `worker.report` | 验证来源并去重，递增 `sessions.last_sequence`，插入事件，更新所属执行、所属轮、任务修订和通知。仅当前轮事件能改变当前轮结果投影 | SSE 与 IPC 仅发布已提交事件。任务查询用同一读快照取高水位 |
| `deliveries.retry` | 验证同一源文件身份、摘要与失败分类，先登记新尝试。如已在传则返回现有编号 | 文件 I/O 完成后另开短事务，登记正式对象、尝试、清单结果和事件。中途崩溃按尝试编号核对孤立对象 |

SQLite 建议由 Platform 统一排队写入，竞争路径使用 `BEGIN IMMEDIATE` 和带预期版本的条件更新。任何预期写入影响零行都应回滚并重读。外部调用不在数据库事务内等待。

### 9.1 由任务查清单与来源

以下参数化查询在授权通过后用于 P05、P08。`:task_id` 传 `T-17`，`:actor_id` 传任务所有者。`LEFT JOIN` 保留尚未生成任何文件的必交项。获得运维核查权时使用独立裁剪查询。

```sql
SELECT t.id AS task_id,u.id AS turn_id,u.turn_no,u.result AS turn_result,t.agent_version_id,
       x.id AS execution_id,x.state AS execution_state,x.runtime_outcome,x.failure_phase,
       i.item_key,i.required,i.status AS item_status,a.id AS artifact_id,
       a.name,a.sha256,a.availability,e.id AS source_event_id,e.sequence
FROM tasks t
JOIN executions x ON x.task_id=t.id
JOIN turns u ON u.id=x.turn_id
JOIN delivery_items i ON i.execution_id=x.id
LEFT JOIN artifacts a ON a.item_id=i.id AND a.execution_id=x.id
LEFT JOIN delivery_attempts d ON d.id=a.attempt_id
LEFT JOIN events e ON e.id=d.source_event_id AND e.execution_id=x.id
WHERE t.id=:task_id AND t.owner_id=:actor_id
ORDER BY u.turn_no DESC,i.item_key,a.id;
```

`T-17` 的首次传输 `DA-1` 失败时，`summary` 仍出现在列表，`artifact_id` 为空。重传 `DA-2` 核验成功后，正式文件 `AR-17` 指向 `DA-2`，后者沿用发现事件 `EV-43`。原轮交付结果更新为 `delivered`。只有该轮仍为当前轮时同步 `tasks.result`，Execution 保留 `Failed` 和 `failure_phase='delivery'`，引擎记录为 `normal`。保留期到达后，改变文件可用性并保留原交付事实。

### 9.2 会话回放

```sql
SELECT e.id AS event_id,e.session_id,x.task_id,x.turn_id,e.execution_id,e.sequence,
       e.task_revision,e.event_version,e.event_type,e.source,
       e.occurred_at,e.received_at,e.payload_json
FROM events e JOIN executions x ON x.id=e.execution_id
WHERE e.session_id=:session_id AND e.sequence>:after_seq AND e.sequence<=:high_watermark
ORDER BY e.sequence LIMIT :page_size;
```

客户端提交事件 ID，服务验证其会话归属后再换算为序号。上面的查询只在读取权有效时执行，结果仍需按字段权限裁剪。超出窗口返回缺口及可信快照。清理时保留正式文件引用的来源事件和必要去重键，可单独过期受限内容。

## 10. 迁移、恢复与验证

为历史单轮记录回填首轮和用户消息，沿用任务、会话、执行、事件及文件标识。仅在有可信已存正文时回填最终回复。按原交付尝试归属迁移清单。平台恢复在途执行事实与名额占用后，再开放续聊和调度。验证旧单轮记录能继续对话，且旧文件校验值和来源保持一致。

1. 建议按身份与空间、目录与发布、受理与执行、治理与事件、交付和运维分批维护迁移。应用版本、迁移序号及 SQL 摘要进入迁移清单。原生驱动配置、建表与升级验证在平台启动阶段完成。已发布迁移通过新版本修正。
2. 备份记录数据库一致性恢复点、对象清单和摘要。恢复时暂停调度和授权消费，核对当前授权并使旧登录、下载凭据和旧 Worker 代际失效。确认外部效果和文件可读性后逐步开放安全范围。核查中、收集中和待重传的数据禁止提前回收。
3. 服务侧切换 PostgreSQL 时保留逻辑键和事务行为，另行映射时间、JSON、布尔值及锁策略。移除单次执行限制须与 EX-011、目录隔离和唯一有效尝试约束同时迁移。多 Agent 生命周期、组织及预算表按产品路线图立项。
4. 验证空库建表、旧库升级、外键完整性、重复受理、并发占用、审批竞争、跨空间输入、跨执行来源、重复重传及备份恢复。静态 DDL 无法替代驱动、事务并发、授权和文件系统集成测试。v0.2.1.1 交付后迁移序列为 `0000`–`0018` 共 19 个、业务表 43 张，测试由 `tests/support/migration-schema.mjs` 从迁移 SQL 推导表数与迁移数，并覆盖从 0015 升级的目录行转运、旧凭据丢弃与历史数据保留。验收依据见[测试方案](../product/05-Test-and-Acceptance.md)、[架构评审 J01–J08](../architecture/01-Architecture-Review.md) 与 [v0.2.1.1 发布验收](../features/v0.2.1.1/evidence/release-acceptance.md)。

SQLite 语法参考 [外键约束](https://www.sqlite.org/foreignkeys.html)、[局部索引](https://www.sqlite.org/partialindex.html) 和 [STRICT 表](https://www.sqlite.org/stricttables.html)。

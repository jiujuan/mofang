# V01-T03 建立本机身份、SQLite 迁移与事务边界

> 计划日期 2026-12-14 · 状态 已实现并验证 · [MVP v0.1 实现方案](../00-Implementation-Plan.md) · [任务索引](../README.md)
>
> 前置任务为 [V01-T02](02-public-and-worker-contracts.md)。
> 追踪需求 IAM-001、WS-001、WS-004、EX-004、CT-005。对应 A01、A02、A07。

## 1. 任务目标

在新的桌面数据目录中安全建立唯一的本机主体和默认空间，准备后续任务所需的业务表、约束以及可回滚的事务接口。

## 2. 背景与当前问题

当前 SQLite 只包含 `users` 和 `platform_state`。`users.credential_ref` 必填，初始化记录必须关联真实首位管理员。直接把 `initialized` 设为真会让主体和数据所有权失去依据。

## 3. 要实现的功能

- Main 在桌面专属数据目录内保护本机凭据。Host 绑定实例、校验主体和权限，每次启动恢复受信会话。
- 新增方案 §7.2 所列业务迁移及关键唯一性约束，提供短事务接口、身份与默认空间仓储。
- 建立数据库和成果存储根目录，确保临时测试配置与开发、正式实例相互隔离。

数据范围按[数据库设计](../../../data/01-Database-Schema.md)选取。业务表由此任务统一迁移，各领域仓储随对应业务任务落地。

## 4. 不在本任务范围与功能边界约束

本机模式用于受信 Desktop，不开放远程登录或自动接管已有账户。不建立假密码或通用管理员令牌，不修改 `0000_identity.sql`，不在 Core 中导入 SQLite 或 Electron。

## 5. 实现步骤

主要落点为 `apps/desktop/src/main/`、`apps/platform-host/src/embedded.ts`、`packages/platform-core/src/identity/`、`packages/platform-core/src/dependencies.ts`、`packages/storage/src/sqlite/{schema,migrations}/` 及 `tests/integration/local-storage.test.mjs`。

1. Main 确认单实例和可信数据根。空库首启生成随机本机凭据，使用 `safeStorage` 加密保存，独立保存与实例关联的验证材料。Host 在私有连接内验证，Renderer 只拿到授权后的业务能力。
2. 设计初始化的中断恢复。先保存可校验的待初始化凭据，再由一个事务写用户、角色、实例和默认空间，最后确认绑定。若文件与库无法对应则停止访问，不能静默重建已初始化身份。
3. 在 `schema/` 按身份、空间、目录、任务、执行、事件和交付分文件。核对复合外键顺序、索引和循环依赖，允许先插入未激活 Agent，再创建发布版本并激活。
4. 为每个所有者的默认空间、受理键、任务初始执行、会话序号、命令去重和成果来源添加数据库约束。对占用名额的执行状态建立常量表达式部分唯一索引，覆盖恢复和未知阶段。
5. 生成并审查增量 SQL，核对实际引用表均已创建。提供同步事务上下文，禁止跨 `await` 持有写事务。启动时检查外键与迁移失败路径，关闭时释放连接。

## 6. 测试要求

- 全新空库、只有 0000 的空库、重复启动、两个初始化请求并发及中途崩溃。最终只有一个绑定主体和一个默认空间。
- 已有身份无法验证、系统加密不可用、主体停用和实例 ID 不一致时，业务读取均失败且原数据保留。
- 验证 `foreign_key_check` 无错误。手动注入跨所有者任务、第二个初始执行、双名额及重复事件，数据库必须拒绝。事务最后一步失败时整笔回滚。

## 7. 完成标准(DoD)

- [x] 新安装与升级迁移可重复验证，未改写旧迁移，数据目录互不污染。
- [x] 真实本机凭据绑定可在重启时恢复，错误主体和旧实例无法越权。
- [x] 测试可通过注入临时库验证约束，不依赖开发者现有数据。

## 8. 验收方式

```powershell
pnpm db:generate
pnpm build
node --test tests/integration/local-storage.test.mjs
pnpm test:e2e:desktop
```

复查生成 SQL、迁移日志与重启前后的数量断言，记录故障注入结果。证据不含凭据文件、数据库或本机目录。

## 9. 实现记录

| 记录项 | 实施结果 |
|---|---|
| 实施日期、分支和提交 | 2026-12-14，`main`，基于 `f26d7dc`。提交标题为 `feat(storage): establish local identity and SQLite storage for V01-T03`。 |
| 实际修改与关键决策 | Main 先用 Electron `safeStorage` 加密 Ed25519 私钥，通过临时文件原子替换保存待绑定记录。Host 在私有 IPC 校验一次性挑战，使用同步 `BEGIN IMMEDIATE` 事务绑定实例、管理员和成员角色以及默认空间，再由 Main 确认。每次状态读取复核会话身份与成员权限。正式、开发和冒烟使用独立配置根。 |
| 数据库迁移 | `0001_local_identity_and_storage.sql` 新增 19 张 `STRICT` 表。对照了 `0000_identity.sql` 和旧快照。外键覆盖任务所有者及成果来源，唯一约束覆盖任务初始执行、全局执行名额、去重键与默认空间。 |
| 验证命令、结果与证据 | `pnpm db:generate` 无待生成变更。`pnpm check` 的构建及 50 项测试通过。`node --test tests/integration/local-storage.test.mjs` 的 8 项用例通过，覆盖旧库升级、并发绑定、两处提交边界恢复、权限失效、回滚和关系约束。`pnpm test:e2e:desktop` 使用 Windows Electron 的系统凭据保护验证首启、同一身份重启及凭据缺失时拒绝启动。 |
| 偏差、未验证项及后续处理 | 触发系统加密不可用和初始化中断的场景通过测试注入覆盖。打包产物、非 Windows 环境和实际断电恢复未实测。 |

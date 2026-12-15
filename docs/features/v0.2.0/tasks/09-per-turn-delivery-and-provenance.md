# V02-T09 按轮交付清单、重传与来源链

> 计划日期 2026-12-15 · 状态 待开始 · [v0.2.0 实现任务计划](../00-Implementation-Plan.md) · [任务索引](../README.md)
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

- [ ] 按轮交付清单与独立登记可用，同名文件不覆盖。
- [ ] 重传不触发模型执行，旧版在失败后仍可用。
- [ ] 来源链可追溯，下载与预览按身份授权。

## 8. 验收方式

```powershell
pnpm build
node --test tests/integration/result-delivery.test.mjs
pnpm check
```

保留同名文件、旧版保留、重传调用计数与来源链测试证据。

## 9. 实现记录

待实施。完成后按实际结果填写实施日期、分支与提交、实际修改与关键决策、验证命令与结果、偏差与未验证项。

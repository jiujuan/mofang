# Mofang React + TypeScript 编码规范

供开发者和 AI 编码助手编写、评审 Mofang 的共享 React 应用、桌面渲染进程和客户端代码时使用。本文件只约定**代码写法**：违反某条规则，看一行代码或一个组件即可判定。系统分层、目录结构、协议语义和视觉规则各有其文档，下表给出位置，本文件只做链接不复述。

**必须** 与“禁止”用于正确性、安全性和项目边界；**推荐** 是团队默认写法，允许按上下文调整；**参考** 是示例与说明。`pnpm lint` 与 `pnpm check:boundaries` 已经强制的规则不在这里逐条展开，命令与覆盖范围见 [DEVELOPMENT.md](../../DEVELOPMENT.md)，其余规则由代码评审和人工验证确认。

| 想查什么 | 看哪里 |
|---|---|
| 包职责、目录结构、依赖方向、客户端状态归属、会话清理 | [工程目录](../architecture/04-Project-Structure.md)、[platform-core 目录](../architecture/05-Platform-Core-Structure.md) |
| 操作目录、传输信封、幂等键与重送、错误码与恢复动作、时间线游标与事件处理顺序 | [API 架构](../architecture/06-API-Architecture.md) |
| Zod 契约分层、类型推导、IPC 校验 | [Schema 与契约](../architecture/08-Schema-and-Contracts-Architecture.md) |
| 视觉、布局、控件选型与交互状态 | [DESIGN.md](../../DESIGN.md) |
| 测试分层与命令、引擎接入、构建与迁移 | [DEVELOPMENT.md](../../DEVELOPMENT.md) |

## 1. 适用范围与代码红线

适用于 `packages/react-app`、`apps/desktop/src/renderer`、`packages/client` 中的前端代码，以及后续的 `apps/web`。`apps/desktop` 的 Main 与 Preload、`packages/platform-core`、`packages/contracts` 等按各自架构文档执行。

以下几条在任何改动中都必须成立：

- **业务状态由平台裁决。** 按钮点击、传输成功、连接中断都不能替代业务证据（受理回执、执行事实、交付校验）。
- **跨边界数据只信契约。** 不在 React 中另写同名 DTO，不直接消费数据库行、Worker 消息或未解析的响应。
- **页面只经注入的能力访问平台。** 通过 `PlatformClient`、`HostFiles` 访问；禁止直接调用 Electron、Node、数据库、引擎或任意宿主通道；撤权后立即停止展示受限内容。
- **写操作保留幂等键。** 结果未知先核对，禁止换键盲重发、自动重跑或切换目标实例补交；规则见 [06 §2.3](../architecture/06-API-Architecture.md#23-幂等并发与列表)。
- **异步有主。** 每个 Promise 都有明确的失败处理方；每个订阅、计时器、外部监听都有明确的释放时机。

**推荐** 按变化原因拆分代码。一个组件同时管理网络协议、表单编辑和展示时，先把协议移到客户端，再考虑抽取视图；文件行数、参数个数和 Props 数量只用于提示可读性问题。

## 2. 命名与文件

| 对象 | 约定 | 示例 |
|---|---|---|
| 目录、组件、Hook、普通模块文件 | `kebab-case`，含 JSX 用 `.tsx` | `task-detail/`、`agent-card.tsx`、`use-agent-list.ts` |
| 组件、类、接口、类型别名 | PascalCase，名称表达用途 | `AgentCard`、`AgentCardProps`、`PlatformClient` |
| 变量、函数、方法、Hook | camelCase，Hook 以 `use` 开头 | `taskId`、`loadHttpUrl`、`useAgentList` |
| 布尔值与事件 | 布尔值表达判断；外部回调用 `on`，内部处理函数用 `handle` | `canSubmit`、`onRetry`、`handleRetry` |
| Zod Schema 与推导类型 | 同一概念用一致词根，新增 Schema 带 `Schema` 后缀 | `agentSchema` → `Agent`；已有 `platformStatus` → `PlatformStatus` |
| 传输字段 | 保留公共契约的 `snake_case` | `agent_id`、`auth_version`、`event_cursor` |

- **必须** 保留工具指定文件名、外部协议字段和已有公共导出。UI 需要不同表示时，在明确的映射函数中转换，不能给原始 DTO 批量改名。
- **推荐** 避免 `I` 前缀、`Type` 后缀和泛泛的 `data`、`info`。模块级固定配置用 `UPPER_SNAKE_CASE`，普通 `const` 沿用 camelCase。
- 仓储文件、目录层级等其他命名约定见 [工程目录](../architecture/04-Project-Structure.md)。

## 3. TypeScript 类型与函数

### 3.1 严格检查与类型推断

**必须** 继承[共享 TS 配置](../../tsconfig.base.json)，保留 `strict`、`noUncheckedIndexedAccess`、`exactOptionalPropertyTypes`、`verbatimModuleSyntax`、`erasableSyntaxOnly`、`noUnusedLocals`、`noUnusedParameters`。运行环境不同的入口分别配置 `lib`、`types` 和模块解析。

- `erasableSyntaxOnly` 禁止枚举、命名空间和参数属性：测试与冒烟靠 Node 的类型擦除直接加载 `.ts` 源码，这些语法无法被擦除。需要只读字段时显式声明，再在构造函数里赋值。
- 未知输入和捕获的异常先按 `unknown` 处理，通过 Schema 或类型守卫收窄。禁止用 `any`、双重断言或 `!` 掩盖未验证的值。
- 数组索引、字典查询和 DOM 查询都可能取不到值，先处理缺失分支再访问成员。根节点缺失时可抛出不带敏感数据的启动错误。
- 禁止 `@ts-ignore`。受限于上游声明或负向类型测试时可局部使用 `@ts-expect-error`，注明预期错误及移除条件。
- 跨包服务方法、稳定的公共函数明确标注输入与返回类型；组件、局部辅助函数、Query 结果、Zod 推导和 Drizzle 查询优先保留推断。
- **推荐** 客户端接口和 Props 用 `interface`，联合、元组、映射或推导类型用 `type`。使用 `string`、`number`、`boolean`，只读输入用 `readonly`，泛型名称说明类型之间的关系。

### 3.2 缺省、空值与更新语义

- `title?: string` 可省略，出现时必须是字符串，不能显式赋 `undefined`；`title: string | null` 表示属性必须存在且允许显式空值；`title?: string | null` 的具体含义由契约定义。
- **必须** 让 PATCH 只发送允许修改且用户实际变更的字段：缺省保留原值，只有契约允许清除时才发 `null`，不要用 `undefined` 表示清除指令。
- 默认值保留有效的 `0`、`false` 和空字符串，回退用 `??` 而不是 `||`。

### 3.3 互斥状态与穷尽检查

**推荐** 多个布尔值可能相互矛盾时改用判别联合，并在 `default` 分支用 `never` 兜底。下面的类型只管理本地编辑状态，平台响应仍由公共契约推导。

```ts
type DraftState =
  | { kind: 'empty' }
  | { kind: 'editing', text: string }
  | { kind: 'invalid', text: string, reason: string }

export function draftHint(draft: DraftState): string {
  switch (draft.kind) {
    case 'empty': return '请输入任务目标'
    case 'editing': return `已输入 ${draft.text.length} 个字符`
    case 'invalid': return draft.reason
    default: {
      const unreachable: never = draft
      return unreachable
    }
  }
}
```

`as const` 用于保留字面量和只读元组，`satisfies` 用于检查映射覆盖范围；两者都不能替代外部数据的运行时校验。

### 3.4 函数、Promise 与注释

- 默认用 `const`，确需重新赋值才用 `let`。严格相等比较，优先提前返回，不原地修改调用方传入的数据。
- 顶层用具名函数，回调用简短箭头函数；多个同类型参数易混淆或可选参数较多时改用具名选项对象。
- **必须** `await` 并在合适的边界处理异常、返回 Promise 交给调用方，或显式附加失败处理。`void` 只丢弃返回值，无法捕获拒绝。
- 事件回调不能指望 React 接管异步异常。同步回调可写 `void save().catch(handleFailure)`，`handleFailure` 负责安全展示恢复动作且自身不能再抛出异常。
- 公共方法的失败条件、幂等性、资源所有权和安全约束用 JSDoc 说明。保留有原因和移除条件的临时说明，删除失效注释和注释掉的实现。

### 3.5 类的适用范围

**推荐** 默认用函数和组合。需要管理连接生命周期、封装有状态客户端、定义自定义错误或实现 Error Boundary 时才用类；持有资源的类要明确由谁释放，并允许安全重复清理。业务组件一律用函数组件。

## 4. 模块导入与导出

**必须** 跨包通过包名和已声明的 `exports` 子路径导入；共享包不得反向导入 `apps/`，源码不得从其他包的 `src/`、`dist/` 或相对路径绕过公开入口；禁止循环依赖。各包允许的依赖白名单见[工程目录 §2](../architecture/04-Project-Structure.md)。

- 仅用于类型的符号使用 `import type`、内联 `type` 或 `export type`；调用 `.parse()` 的 Schema 需要作为运行时值导入。
- NodeNext ESM 的本地相对导入写运行时扩展名，例如 `../bridge/public-api.js`；共享 React 包沿用 `.js` 写法。
- `@/*` 只在本包 TS 配置映射到自身 `src/` 的范围内使用（目前是 `packages/react-app`），不能当作全仓别名。
- 默认具名导出。包入口显式列出公开符号，内部模块直接引用实现，避免绕回入口。
- **推荐** 导入按第三方库、工作区包、本包模块、样式和资源分组，保留有副作用导入的必要顺序。

## 5. React 组件与 Hooks

### 5.1 组件职责与 Props

- **必须** 保持渲染纯净：渲染期间禁止发出业务命令、写缓存、注册监听或修改传入对象。组件定义放在模块作用域，避免每次渲染重建组件类型。
- 具名函数组件，Props 只接收所需的最少数据和意图回调。基础控件可复用 `ComponentProps<'button'>` 等原生类型，过滤内部专用属性后再传给 DOM。
- React 19 函数组件可将 `ref` 作为 prop 接收，仅在聚焦、测量等明确用途时传递；保留现有第三方组件要求的转发方式。
- 同一输入在组件生命周期内保持受控或非受控。编辑草稿与平台快照分开，明确“开始编辑”“放弃修改”“确认保存”各自何时重置草稿。
- 先调用所有常规 Hook，再对加载、失败和空状态提前返回。数量判断写 `items.length > 0`，避免 JSX 输出多余的 `0`。

### 5.2 列表

**必须** 对会排序、增删或流式更新的列表使用同级唯一且稳定的业务标识作为 `key`；禁止用随机值、当前时间或数组位置充当此类列表的键。只在确实复用列表行为时引入泛型 `List`，由调用方同时提供键和渲染函数，类型从 `items` 推导。

### 5.3 选择执行位置

| 需求 | 写法 |
|---|---|
| 展示已筛选列表、剩余数量 | 渲染时从现有输入计算，不用 Effect 同步第二份状态 |
| 根据前值更新选择项 | `setState(previous => ...)`；关联状态与转换复杂时用 `useReducer` |
| 保存 DOM 引用、计时器或不参与渲染的句柄 | `useRef`；需要触发更新的值放状态 |
| 用户确认提交、取消或审批 | 事件处理函数触发 mutation，不挂载或随依赖变化重复写入 |
| 获取平台快照 | 封装了 `useQuery` 的功能 Hook |
| 同步外部监听、计时器和实时订阅 | `useEffect` 负责建立和释放资源 |

**必须** 在函数组件或自定义 Hook 顶层调用 `useState`、`useEffect`、`useQuery` 等常规 Hook，禁止放进条件、循环、普通回调或提前返回之后。条件查询用 `enabled` 或拆子组件处理，查询函数仍需具备有效输入。

### 5.4 Hooks 规则

`eslint-plugin-react-hooks` 推荐配置对 `packages/react-app/src` 与 `apps/desktop/src/renderer` 强制执行，**必须** 以 lint 结果为准（Rules of Hooks、依赖完整性，以及不可变性、纯度、ref 使用、Effect 内 `setState` 等编译器规则）。高频踩点：

- Effect 只同步外部系统。能从现有输入算出的值在渲染时派生；随 prop 变化而重置的状态在渲染期间对照上一次值调整；由用户操作触发的更新放进事件处理函数。
- 不在渲染期间读写 ref；回调需要读取最新值时，在 Effect 里更新 ref。
- Effect 与 `useMemo` 的依赖写全。仅供 Effect 使用的函数用 `useCallback` 或 `useEffectEvent` 保持稳定。
- 父组件响应用户操作触发子组件行为时，让子组件用 `useImperativeHandle` 暴露方法并在事件处理函数里调用，不用自增计数 prop 配合 Effect 中转。

### 5.5 外部同步的建立与清理

- Effect 依赖写全需要随之重新同步的值（当前实例、会话 ID 等）。`useEffectEvent` 只处理 Effect 内不触发重新同步的逻辑，在本地 Effect 或其注册的回调内调用，不能用它隐藏真实依赖或传给其他组件。
- **必须** 支持 StrictMode 的“建立 → 清理 → 再建立”：释放本次注册的同一监听器、计时器或订阅句柄，不用 `hasRun` 一类标记跳过清理验证。
- 不把 Effect 回调声明为 `async`。内部启动的异步工作要处理拒绝；清理时取消可取消的请求，并通过失效标记或会话代际拒绝迟到结果。
- **推荐** 自定义 Hook 用业务语义命名；返回值有多个独立含义时返回具名对象。只有测量确认重复计算昂贵或下游依赖稳定引用时，才引入 `useMemo`、`useCallback` 或 `memo`。

## 6. 样式、控件与可访问性

### 6.1 样式与组件选用

- **必须** 遵循 [DESIGN.md](../../DESIGN.md) 的应用框架、布局、字体和交互约定。优先复用 `ui/` 的控件；跨功能组合放 `components/`，携带业务语义的控件归属 `features/`。
- 按 [components.json](../../packages/react-app/components.json) 的 Base UI 方案引入 shadcn/ui 组件，审查纳入仓库的源文件、依赖、别名、键盘行为和默认样式，避免覆盖已有定制。
- 使用[共享样式](../../packages/react-app/src/styles/app.css)中的语义变量（`bg-background`、`text-foreground`、`border-border`、`text-muted-foreground` 等）；新增设计变量先在共享样式中定义并接入主题。
- 合并条件类名用 [`cn()`](../../packages/react-app/src/lib/utils.ts)；多种可复用尺寸和外观组合用 `cva`，单一条件不必建立变体系统。
- Tailwind 使用完整静态类名或有限映射，禁止运行时拼接 `bg-${color}-500`；连续进度等动态数值用受约束的 CSS 变量。新增扫描目录时检查 `@source` 和生产构建。
- 复用契约类型生成展示映射时，用 `satisfies Record<..., ...>` 让编译器提示缺失的状态分支。
- 图标按名称从 `lucide-react` 导入，同类操作保持尺寸、线宽和颜色一致；装饰图标加 `aria-hidden`，纯图标按钮提供 `aria-label`。

### 6.2 可访问性与状态呈现

**必须** 让用户仅用键盘完成主要流程，并能理解每一步的状态和恢复动作。

| 场景 | 实现要点 |
|---|---|
| 操作与导航 | 操作用按钮，导航用链接；保留可见的 `focus-visible` 样式和合理 Tab 顺序；表单内明确按钮 `type` |
| 输入与校验 | 关联可见 `label`；错误提示通过 `aria-describedby` 关联字段，非法输入标 `aria-invalid`；提交失败后保留可恢复的输入 |
| 对话框与菜单 | 优先用 Base UI 交互原语；核对标题、初始焦点、键盘操作、关闭行为，焦点回到触发控件或合理后继位置 |
| 加载与空状态 | 区分首次加载、后台刷新、无数据、无权限、失败和成功；刷新时保留仍有权查看的内容，撤权立即清除 |
| 状态与图像 | 颜色之外提供文字或等价说明；信息图像有合适 `alt`，装饰图像用空 `alt` |
| 流式时间线 | 用独立的 `aria-live="polite"` 区域播报有意义的阶段变化，不逐字播报、不强制滚动打断历史阅读，提供返回最新位置的操作 |
| 审批和停止 | 明示对象、范围、影响与当前状态；等待回执时防重复操作，结果待确认时提供查询入口 |

## 7. 页面代码边界速查

每条规则的完整语义在对应架构文档，这里只列写页面代码时最容易越界的形态。

| 规则 | 写法 | 完整规则 |
|---|---|---|
| 契约与 DTO | DTO 类型只从 `@mofang/contracts/public` 导入，不在页面另写同名接口；UI 专用的草稿、筛选和展示模型自行定义并明确映射到契约；`z.input` 是解析前输入，`z.output` 是解析后结果 | [08 §9–10](../architecture/08-Schema-and-Contracts-Architecture.md) |
| 只经注入调用 | 通过注入的 `PlatformClient`、`HostFiles` 读取和提交；不拼 URL、不裸 `fetch`、不解析传输信封、不持有传输层状态 | [06 §1–2](../architecture/06-API-Architecture.md) |
| Query 缓存 | `QueryClient` 在应用入口用 `useState(createQueryClient)` 创建一次；查询键从 `state/query-keys.ts` 的 `queryKeys` 工厂读，不手写数组字面量；不把缓存复制进 state、Context 或全局 store，编辑草稿保留基准修订；默认查询和写操作都不自动重试 | [工程目录 §4.2](../architecture/04-Project-Structure.md#42-客户端状态放在哪里) |
| 写操作 | 提交、发布、批准、拒绝、取消、重传统一经 `hooks/use-command-flow.ts`（状态机在 `state/command-flow.ts`）：同一意图保留幂等键、丢响应先核对、未命中才换 `request_id` 重发、结果未知保留未决意图；写入期间只显示“正在提交”，不提前标“已交付”“已停止”；新快照写缓存前检查当前会话与资源修订，拒绝旧响应覆盖新视图 | [06 §2.3](../architecture/06-API-Architecture.md#23-幂等并发与列表) |
| 错误呈现 | 区分业务错误、传输失败、协议校验失败和用户主动取消；按 `code`、`phase`、`field_errors`、`next_action` 选择文案与动作，禁止匹配文案分支；不展示 `error.message`、堆栈或未知响应的序列化内容；渲染异常交给最近的 Error Boundary | [06 §7](../architecture/06-API-Architecture.md#7-错误和恢复动作) |
| 不可信内容 | 用户输入、Agent 输出、Markdown、文件名、工具结果默认按文本渲染；渲染 Markdown 禁用原始 HTML、限制链接与图片来源；禁止直接 `dangerouslySetInnerHTML`，确需 HTML 先按审核白名单净化；不执行生成的脚本、命令或宿主动作 | [技术架构 §6.1](../architecture/03-Technical-Architecture.md#61-最小权限) |
| 日志与样本 | 按白名单记录操作名、阶段、错误码、诊断标识；排除 Cookie、令牌、授权头、下载凭据、宿主路径、SQL、附件、任务正文、模型原文及未授权身份信息；排查用脱敏样本，不把完整请求、缓存、剪贴板或私有运行记录写入调试输出、快照和提交说明 | [AGENTS.md](../../AGENTS.md) |
| 会话与订阅 | 退出、切换实例、撤权按[工程目录 §4.2](../architecture/04-Project-Structure.md#42-客户端状态放在哪里)的四步清理；页面不持久化业务缓存、令牌或文件字节；订阅生命周期与事件处理顺序见 [06 §5](../architecture/06-API-Architecture.md#5-时间线与持续授权)；渲染进程不直接访问 `window.desktop` 或 Node，由入口注入类型化客户端 | [工程目录 §3.1](../architecture/04-Project-Structure.md#31-desktop) |

---

维护本文件时只收“看一行代码就能判定”的规则；跨文件、跨进程或要对照协议的规则写进 `docs/architecture/`，实现进度不写进规范。

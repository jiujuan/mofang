# Mofang React + TypeScript 编码规范

供开发者和 AI 编码助手编写、评审 Mofang 的共享 React 应用、桌面入口和客户端代码时使用。涉及契约、平台或存储的变更，同步核对对应包的职责。

**必须**与“禁止”用于检查正确性、安全性和项目边界。**推荐**用于团队默认写法，允许根据上下文调整。**参考**用于说明现状、示例和后续方案。自动检查的实际覆盖范围见[第 17 章](#17-工程质量检查与提交规范)，其余规则由代码评审和测试确认。

## 目录

1. [适用范围与技术栈](#1-适用范围与技术栈)
2. [核心编码原则与项目红线](#2-核心编码原则与项目红线)
3. [Monorepo 工程与依赖边界](#3-monorepo-工程与依赖边界)
4. [文件、目录与标识符命名](#4-文件目录与标识符命名)
5. [TypeScript 类型与函数规范](#5-typescript-类型与函数规范)
6. [模块导入与导出](#6-模块导入与导出)
7. [React 组件规范](#7-react-组件规范)
8. [Hooks 与副作用管理](#8-hooks-与副作用管理)
9. [状态管理与 TanStack Query](#9-状态管理与-tanstack-query)
10. [Zod 契约与 API 调用](#10-zod-契约与-api-调用)
11. [实时事件与订阅管理](#11-实时事件与订阅管理)
12. [Electron 与宿主能力](#12-electron-与宿主能力)
13. [Tailwind CSS 与 UI 组件体系](#13-tailwind-css-与-ui-组件体系)
14. [可访问性与交互规范](#14-可访问性与交互规范)
15. [错误处理与敏感信息保护](#15-错误处理与敏感信息保护)
16. [测试规范](#16-测试规范)
17. [工程质量检查与提交规范](#17-工程质量检查与提交规范)
18. [AI 编码与 Code Review 清单](#18-ai-编码与-code-review-清单)

## 1. 适用范围与技术栈

**当前工程处于 W00 基础工程阶段。** Desktop 已通过 Electron IPC 查询启动状态。[PlatformClient](../../packages/client/src/index.ts) 目前只声明 `getStatus()`。任务、审批、交付、实时订阅、`HostFiles` 和 Web 入口均为后续接入范围。文中的业务操作名来自设计文档，不能直接当作已导出的方法调用。

| 范围 | 当前选型与依据 |
|---|---|
| 工程 | TypeScript strict、pnpm workspace、Turborepo。运行环境和命令见[开发指南](../../DEVELOPMENT.md)及[根包配置](../../package.json) |
| 共享前端 | React 19、TanStack Query 5、Tailwind CSS 4、Base UI、shadcn/ui 组件配置、Lucide React。依赖见[共享应用清单](../../packages/react-app/package.json) |
| 桌面 | Electron 的 Main、Preload、Renderer 分开构建。Renderer 使用 Vite 和 Tailwind 插件，见[Vite 配置](../../apps/desktop/vite.config.ts) |
| 平台边界 | Zod 4 描述跨边界数据，Fastify 5 提供 HTTP 工厂，Drizzle 管理持久层。启动本机应用无需监听 HTTP 端口 |

**参考** 实现前按变更类型查阅对应文档。

- 页面职责和业务概念见[产品模块与功能](../product/07-Product-Modules-and-Features.md)与[业务流程与核心概念](../product/06-Business-Flows-and-Concepts.md)。视觉和交互遵循 [DESIGN.md](../../DESIGN.md)。
- 进程、包与依赖方向见[技术架构](../architecture/03-Technical-Architecture.md)和[工程目录](../architecture/04-Project-Structure.md)。核心包按较新的 [platform-core 目录设计](../architecture/05-Platform-Core-Structure.md)执行。
- 操作、字段和错误语义见 [API 架构](../architecture/06-API-Architecture.md)。[技术栈选型](../architecture/07-Technology-Stack.md)补充 WebSocket 通知分工。[数据库设计](../data/01-Database-Schema.md)约束物理存储。

## 2. 核心编码原则与项目红线

以下规则必须在涉及相应行为的变更中成立。

| 关注点 | 评审时要能确认的事实 |
|---|---|
| 业务状态 | Platform 裁决任务、执行、审批和交付结果。按钮点击、传输成功、连接中断均不能替代业务证据 |
| 契约 | 跨边界数据由 Zod 定义和验证。禁止在 React 中另写同名 DTO 或直接消费数据库行、Worker 消息 |
| 权限 | 页面按已授权视图渲染，平台在每次操作时复核。撤权后立即停止展示受限内容 |
| 写入 | 同一业务意图保留幂等键。结果未知时先核对，禁止换键盲重发、自动重跑或切换目标实例补交 |
| 隔离 | 共享 UI 通过注入的能力访问平台。禁止直接调用 Electron、Node、数据库、引擎或任意宿主通道 |
| 异步 | 每个 Promise 都有明确的失败处理方。每个订阅、计时器和外部监听都有明确的释放时机 |

**推荐** 按变化原因拆分代码。一个组件同时管理网络协议、表单编辑和展示时，先把协议移到客户端，再考虑抽取视图。文件行数、参数个数和 Props 数量只用于提示可读性问题。

## 3. Monorepo 工程与依赖边界

### 3.1 应用与共享包

**必须** 在实际使用依赖的包中声明依赖。内部依赖使用 `workspace:*`，按需维护 `exports`、项目引用和[依赖检查脚本](../../tooling/boundaries/check.mjs)。不要依赖工作区偶然提升的模块。

| 位置 | 职责与允许的协作方式 |
|---|---|
| `apps/desktop` | Main 管理窗口、宿主能力及进程，Preload 暴露受限桥接，Renderer 装配共享 React 应用 |
| `apps/platform-host` | 组装核心、存储及传输适配，建立可信身份，隔离公共请求和 Worker 协议 |
| `apps/worker` | 通过内部协议与 `@mofang/runtime/runner` 执行工作，不能直连平台数据库 |
| `packages/contracts` | 暴露 `/public` 与 `/internal` 两组契约，保持独立，禁止依赖业务实现 |
| `packages/client` | 面向页面提供 `PlatformClient`，依赖公共契约。后续负责传输适配、错误归一和订阅恢复 |
| `packages/react-app` | 共享 UI、查询与交互，工作区依赖限于 `@mofang/client`、`@mofang/contracts/public` |
| `packages/platform-core` | 业务规则和应用编排。通过依赖接口使用存储等能力，禁止引入框架、数据库驱动或宿主库 |
| `packages/storage` | 实现 `@mofang/platform-core/dependencies` 的存储接口，向 Host 提供 `@mofang/storage/sqlite` |
| `packages/runtime` | 隔离引擎运行细节，向 Worker 提供运行入口，禁止把原生句柄传给页面 |

未来 `apps/web` 复用共享应用和客户端。现阶段无需预建空应用或为不同入口维护两份状态机。

核心包的十个领域目录直接位于 `src/` 下。`kernel/` 只容纳跨领域稳定概念，`application/` 编排跨领域流程。宿主从 `@mofang/platform-core` 获取公共入口，存储从 `/dependencies` 获取依赖接口。不要把前端工具函数移入 `kernel/`。

### 3.2 共享应用内部

[共享应用入口](../../packages/react-app/src/index.ts)目前使用 `app/`、`ui/`、`lib/` 和 `styles/`。下表给出新增功能的放置规则，按实际需要建目录。

| 相对 `packages/react-app/src/` | 放置内容 |
|---|---|
| `app/` | 应用装配、Provider、入口级错误边界和后续路由 |
| `layouts/` | 工作台框架、导航和页面插槽 |
| `features/<feature>/` | 任务创建、详情、时间线、审批等业务页面、查询、领域交互及专用组件 |
| `components/` | 多个功能复用且不依赖具体业务的组合组件，如空状态面板 |
| `ui/` | Button、Dialog 等基础控件及样式变体，不访问业务 API |
| `hooks/`、`state/` | 经确认跨功能复用的 Hook、会话和窗口级 UI 状态。功能独有的逻辑留在功能目录 |
| `lib/`、`styles/` | `cn()` 等通用辅助函数、全局样式和设计变量 |

**推荐** 小功能从组件和公开入口开始。查询和交互变复杂时再拆 `queries/`、`model/`、`components/`。跨功能从对方的 `index.ts` 组合，例如任务详情组合时间线与交付清单。底层控件不得反向依赖页面。

## 4. 文件、目录与标识符命名

| 对象 | 约定 | 示例 |
|---|---|---|
| 目录、组件、Hook、普通模块文件 | `kebab-case`，含 JSX 用 `.tsx` | `task-detail/`、`agent-card.tsx`、`use-agent-list.ts` |
| 仓储实现 | `-repo.ts` | `catalog-repo.ts`、`agent-repo.ts` |
| 组件、类、接口、类型别名 | PascalCase，名称表达用途 | `AgentCard`、`AgentCardProps`、`PlatformClient` |
| 变量、函数、方法、Hook | camelCase，Hook 以 `use` 开头 | `taskId`、`loadHttpUrl`、`useAgentList` |
| 布尔值与事件 | 布尔值表达判断，回调用 `on`，内部处理函数用 `handle` | `canSubmit`、`onRetry`、`handleRetry` |
| Zod Schema 与推导类型 | 同一概念使用一致的词根，新增 Schema 推荐带 `Schema` 后缀 | `agentSchema` → `Agent`，已有 `platformStatus` → `PlatformStatus` |
| 传输字段 | 保留公共契约的 `snake_case` | `agent_id`、`auth_version`、`event_cursor` |

**必须** 保留工具指定文件名、外部协议字段和已有公共导出。UI 需要不同表示时，在明确的映射函数中转换，不能给原始 DTO 批量改名。

**推荐** 避免无意义的 `I` 前缀、`Type` 后缀和泛泛的 `data`、`info`。模块级固定配置可用 `UPPER_SNAKE_CASE`，普通 `const` 沿用 camelCase。

## 5. TypeScript 类型与函数规范

### 5.1 严格检查与类型推断

**必须** 继承[共享 TS 配置](../../tsconfig.base.json)，保留 `strict`、`noUncheckedIndexedAccess`、`exactOptionalPropertyTypes`、`verbatimModuleSyntax`、`erasableSyntaxOnly`、`noUnusedLocals` 和 `noUnusedParameters`。运行环境不同的入口分别配置 `lib`、`types` 和模块解析。

- `erasableSyntaxOnly` 禁止枚举、命名空间和参数属性：测试与冒烟靠 Node 的类型擦除直接加载 `.ts` 源码，这些语法无法被擦除。需要只读字段时显式声明，再在构造函数里赋值。

- 未知输入和捕获的异常先按 `unknown` 处理，通过 Schema 或类型守卫收窄。禁止用 `any`、双重断言或 `!` 掩盖未验证的值。
- 数组索引、字典查询和 DOM 查询都可能取不到值。先处理缺失分支，再访问成员。根节点缺失时可抛出不带敏感数据的启动错误。
- 禁止用 `@ts-ignore` 跳过错误。受限于上游声明或负向类型测试时可局部使用 `@ts-expect-error`，注明预期错误及移除条件。
- 跨包服务方法、稳定的公共函数明确标注输入与返回类型。组件、局部辅助函数、Query 结果、Zod 推导和 Drizzle 查询优先保留推断。

**推荐** 客户端接口和组件 Props 可用 `interface`，联合、元组、映射或推导类型用 `type`。使用原始类型 `string`、`number`、`boolean`。只读输入用 `readonly`，泛型名称应说明类型之间的关系。

### 5.2 缺省、空值和更新语义

| 类型 | 对象赋值时允许的形状 |
|---|---|
| `title?: string` | 可省略。出现时必须是字符串，不能显式赋 `undefined` |
| `title: string \| undefined` | 属性必须存在，值可为 `undefined`。适合进程内状态 |
| `title: string \| null` | 属性必须存在，允许显式空值 |
| `title?: string \| null` | 可省略、给出字符串或显式传 `null`，具体含义由契约定义 |

PATCH 只发送允许修改且用户实际变更的字段。缺省保留原值，只有契约允许清除时才发 `null`。不要用 `undefined` 表示 API 清除指令。默认值应保留有效的 `0`、`false` 和空字符串，可用 `??`。

### 5.3 互斥状态与穷尽检查

**推荐** 多个布尔值可能相互矛盾时，改用判别联合。下面的类型只管理本地编辑状态，平台响应仍由公共契约推导。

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

`as const` 用于保留字面量和只读元组，`satisfies` 用于检查映射覆盖范围。两者都不能替代外部数据的运行时校验。

### 5.4 函数、Promise 与注释

- 默认用 `const`，确需重新赋值用 `let`。使用严格相等比较，优先提前返回。不要原地修改调用方传入的数据。
- 推荐顶层具名函数和简短箭头回调。多个同类型参数易混淆或可选参数较多时改用具名选项对象。
- **必须** `await` 并在合适的边界处理异常、返回 Promise 交给调用方，或显式附加失败处理。`void` 只丢弃返回值，无法捕获拒绝。
- 事件回调不能指望 React 接管异步异常。可由同步回调调用 `void save().catch(handleFailure)`，其中 `handleFailure` 应安全展示恢复动作，且自身不能再抛出异常。
- 对公共方法的失败条件、幂等性、资源所有权和安全约束用 JSDoc 说明。简单导出无需逐项重复类型。保留有原因和移除条件的临时说明，删除失效注释和注释掉的实现。

### 5.5 类的适用范围

**推荐** 默认用函数和组合。需要管理连接生命周期、封装有状态客户端、定义自定义错误或实现 React Error Boundary 时可以用类。持有资源的类要明确由谁释放，并允许安全地重复清理。普通业务组件使用函数组件。

## 6. 模块导入与导出

**必须** 跨包通过包名和已声明的 `exports` 子路径导入。应用可以装配共享包，共享包不得反向导入 `apps/`。源码不得从其他包的 `src/`、`dist/` 或相对路径绕过公开入口。禁止循环依赖。

- 仅用于类型的符号使用 `import type`、内联 `type` 或 `export type`。调用 `.parse()` 的 Schema 需要作为运行时值导入。
- NodeNext ESM 的本地相对导入写运行时扩展名，例如 `../bridge/public-api.js`。共享 React 包已有相对导入沿用 `.js` 写法。
- `@/*` 只在已配置解析的范围内使用。当前[共享应用 TS 配置](../../packages/react-app/tsconfig.json)将它映射到自己的 `src/`。引入别名还需核对打包器和产物解析，不能当作全仓别名。
- 默认使用具名导出。工具配置、惰性加载或外部协议要求默认导出时遵循相应约定。包入口显式列出公开符号，内部模块直接引用实现，避免绕回入口。

**推荐** 导入按第三方库、工作区包、本包模块、样式和资源分组。保留有副作用导入的必要顺序。目前没有自动排序规则。

## 7. React 组件规范

### 7.1 组件职责与 Props

- **必须** 保持渲染纯净。渲染期间禁止发出业务命令、写缓存、注册监听或修改传入对象。组件定义放在模块作用域，避免每次渲染重建组件类型。
- 默认使用具名函数组件。Props 接收所需的最少数据和意图回调。基础控件可复用 `ComponentProps<'button'>` 等原生类型，过滤内部专用属性后再传给 DOM。
- React 19 函数组件可将 `ref` 作为 prop 接收。仅在需要聚焦、测量等明确用途时传递，保留现有第三方组件要求的转发方式。
- 同一输入在组件生命周期内保持受控或非受控。编辑草稿与平台快照分开，明确“开始编辑”“放弃修改”和“确认保存”何时重置草稿。
- 先调用所有常规 Hook，再对加载、失败和空状态提前返回。数量判断写 `items.length > 0`，避免 JSX 输出多余的 `0`。

### 7.2 列表和泛型

**必须** 对会排序、增删或流式更新的列表使用同级唯一且稳定的业务标识。禁止用随机值、当前时间或数组位置充当此类列表的键。

**参考** 只在需要复用列表行为时引入泛型。调用方同时提供键和渲染函数，类型由 `items` 推导。

```tsx
import type { Key, ReactNode } from 'react'

interface ListProps<T> {
  items: readonly T[]
  getKey: (item: T) => Key
  renderItem: (item: T) => ReactNode
}

function List<T>({ items, getKey, renderItem }: ListProps<T>) {
  return (
    <ul>
      {items.map(item => <li key={getKey(item)}>{renderItem(item)}</li>)}
    </ul>
  )
}

export function ServiceList() {
  const services = [
    { id: 'database', label: '本地数据库' },
    { id: 'worker', label: '执行进程' },
  ]

  return (
    <List
      items={services}
      getKey={service => service.id}
      renderItem={service => <span>{service.label}</span>}
    />
  )
}
```

## 8. Hooks 与副作用管理

### 8.1 选择合适的执行位置

| 需求 | 推荐写法 |
|---|---|
| 展示已筛选列表、剩余数量 | 渲染时从现有输入计算，不通过 Effect 同步第二份状态 |
| 根据前值更新选择项 | `setState(previous => ...)`，关联状态和转换复杂时使用 `useReducer` |
| 保存 DOM 引用、计时器或不参与渲染的句柄 | `useRef`。需要触发更新的值放入状态 |
| 用户确认提交、取消或审批 | 事件处理函数触发 mutation，避免挂载或依赖变化重复写入 |
| 获取平台快照 | 使用封装了 `useQuery` 的功能 Hook，详见[第 9 章](#9-状态管理与-tanstack-query) |
| 同步外部监听、计时器和实时订阅 | `useEffect` 负责建立和释放资源 |

**必须** 在函数组件或自定义 Hook 顶层调用 `useState`、`useEffect`、`useQuery` 等常规 Hook。禁止放入条件、循环、普通回调或提前返回之后。条件查询可通过 `enabled` 或拆分子组件处理，查询函数仍需具备有效输入。

**必须** 遵守 `eslint-plugin-react-hooks` 的推荐规则，它对 `packages/react-app/src` 与 `apps/desktop/src/renderer` 强制执行：

- 不在 Effect 里同步调用 `setState`。能从现有输入算出的值在渲染时派生；随 prop 变化而重置的状态在渲染期间对照上一次的值调整；由用户操作触发的更新放进事件处理函数。Effect 只负责同步外部系统。
- 不在渲染期间读写 ref。回调需要读取最新值时，在 Effect 里更新 ref。
- Effect 与 `useMemo` 的依赖必须写全。仅供 Effect 使用的函数用 `useCallback` 或 `useEffectEvent` 保持稳定，避免每次渲染都重新订阅。
- 父组件响应用户操作去触发子组件的行为时，让子组件用 `useImperativeHandle` 暴露方法并在事件处理函数里调用，不用自增的计数属性配合 Effect 中转。

### 8.2 建立和清理外部同步

**参考** 下面的 Hook 只关注页面可见性。业务调用方可在页面重新可见时请求刷新，并负责处理刷新失败。

```ts
import { useEffect, useEffectEvent } from 'react'

export function useOnVisible(onVisible: () => void) {
  const notify = useEffectEvent(onVisible)

  useEffect(() => {
    function handleVisibilityChange() {
      if (document.visibilityState === 'visible') notify()
    }

    document.addEventListener('visibilitychange', handleVisibilityChange)
    return () => document.removeEventListener('visibilitychange', handleVisibilityChange)
  }, [])
}
```

- Effect 需要随之重新同步的值都放入依赖列表，例如当前实例和会话 ID。`useEffectEvent` 只处理 Effect 内不触发重新同步的逻辑，在本地 Effect 或其注册的回调内调用，不能用它隐藏真实依赖或传给其他组件。
- **必须** 支持 StrictMode 下的“建立 → 清理 → 再建立”。释放本次注册的同一监听器、计时器或订阅句柄，不用 `hasRun` 一类标记跳过清理验证。
- 不将 Effect 回调声明为 `async`。在内部启动的异步工作要处理拒绝。清理时取消可取消的请求，并通过失效标记或会话代际拒绝迟到结果。
- **推荐** 自定义 Hook 用业务语义命名。返回值有多个独立含义时优先返回具名对象。只有测量发现重复计算昂贵或下游依赖稳定引用时再引入 `useMemo`、`useCallback` 或 `memo`。

## 9. 状态管理与 TanStack Query

### 9.1 状态归属

| 数据 | 持有者 | 生命周期 |
|---|---|---|
| 任务、执行、审批、文件可用性 | Platform 持有业务事实，Query 缓存获准的视图 | 按资源、权限范围和修订刷新 |
| 输入、筛选、展开状态、未提交草稿 | 功能组件的 state 或 reducer | 按编辑对象和当前会话重置 |
| `PlatformClient`、后续的 `HostFiles`、界面偏好 | 应用入口注入，必要时通过 Context 传递 | 依赖或身份变化时重新装配 |
| 实时连接、缓冲、已应用游标 | 客户端订阅模块 | 按会话共享，最后一个观察者释放时关闭 |

**必须** 直接从 Query 读取已缓存的业务视图，不将其复制到组件 state、Context 或全局 store 中独立维护。编辑场景可以初始化独立草稿，保留其基准修订，后台刷新不得覆盖用户已修改的字段。

**参考** Zustand、TanStack Router、React Hook Form 均未作为当前工程依赖。遇到跨页面交互、导航或复杂表单需求时单独评估，确认选型后再引入。

### 9.2 查询键与读取

在每个应用根或独立会话范围稳定创建 `QueryClient`：[应用入口](../../packages/react-app/src/app/app.tsx)用 `useState(createQueryClient)` 创建 [state/query-client.ts](../../packages/react-app/src/state/query-client.ts) 的实例，默认查询与写操作都不自动重试。禁止在每次渲染时重建缓存或让多个登录会话共享无隔离的全局缓存。

**参考** 当前启动状态没有用户业务数据。下面展示最小读取写法，键取自统一的查询键工厂，重试和轮询由调用场景决定。

```ts
import { useQuery } from '@tanstack/react-query'
import type { PlatformClient } from '@mofang/client'
import { queryKeys } from '../state/query-keys.js'

export function usePlatformStatus(client: PlatformClient) {
  return useQuery({
    queryKey: queryKeys.platformStatus,
    queryFn: () => client.getStatus(),
  })
}
```

**必须** 查询键统一从 [state/query-keys.ts](../../packages/react-app/src/state/query-keys.ts) 的 `queryKeys` 工厂读取，调用方不手写数组字面量。当前本机单账户会话在角色切换时默认清空缓存（只保留 `identity` 与 `platform` 根），多账户视图接入后把 `[instanceId, userId, authVersion]` 前缀加进工厂即可。键中禁止放入令牌、下载凭据、原始正文或文件字节。

**参考** 工厂按资源分组给出基础前缀与带筛选的键，普通分页包含页码，无限查询的续页参数交由 `pageParam` 管理。

```ts
// packages/react-app/src/state/query-keys.ts（节选）
export const queryKeys = {
  identity: ['identity', 'current'] as const,
  workspacesList: ['workspaces', 'list'] as const,
  tasks: {
    listBase: (workspace: string | undefined) => ['tasks', 'list', workspace] as const,
    list: (workspace: string | undefined, query?: string) =>
      ['tasks', 'list', workspace, query] as const,
    detail: (id: string | undefined) => ['tasks', 'detail', id] as const,
  },
  deliveries: {
    list: (taskId: string | undefined) => ['deliveries', taskId] as const,
  },
} as const
```

提交受理后按 `queryKeys.tasks.listBase(workspaceId)` 前缀失效相关列表，通过 `queryKeys.tasks.detail(taskId)` 读取详情。审批变化刷新对应待办，文件重传后刷新任务详情和交付清单。避免让一次更新触发所有页面重查。

### 9.3 写入、重试与失效

- 查询函数通过注入的客户端读取，失败要向 Query 返回拒绝。只对明确可恢复的读取故障做有限重试，遵守平台等待提示。鉴权失败、输入错误、版本冲突先处理原因。
- **必须** 提交、发布、批准、拒绝、取消、重传等写入统一经 [hooks/use-command-flow.ts](../../packages/react-app/src/hooks/use-command-flow.ts)（状态机在 [state/command-flow.ts](../../packages/react-app/src/state/command-flow.ts)）：同一意图保留幂等键、丢失响应先核对、核对未命中才换 `request_id` 重发、结果未知时保留未决意图；`createQueryClient` 已统一关闭查询与写操作的自动重试。客户端和传输适配层同样不得静默重放。离线时阻止新提交，恢复连接后先核对已有意图。
- `mutate` 适用于由 `onError` 或 mutation 状态显示失败的交互。后续动作依赖回执时用 `await mutateAsync(...)`，在 `try/catch` 中处理失败或明确交给上层。禁止 `await mutate(...)` 等待结果。
- 防重复点击仅改善交互。平台幂等规则见[第 10 章](#10-zod-契约与-api-调用)。写入期间可以显示“正在提交”，禁止提前标记“已交付”“已停止”或“审批已执行”。
- 新快照写缓存前检查当前会话和资源修订。拒绝旧响应覆盖新视图。只有事件携带完整且仍获授权的新视图时才可直接更新，否则失效并重查。

### 9.4 退出、切换实例与撤权

1. 立即隐藏受限视图，将旧会话代际标记为失效，阻止旧查询和回调继续发布结果。
2. 释放订阅、计时器、文件句柄和待处理缓冲，取消在途查询。中止网络等待不能证明平台已取消写入。
3. 清除受影响的 Query 和 mutation 缓存、敏感草稿及临时引用。首期不持久化业务缓存，不把原始文件、下载凭据写入缓存或浏览器存储。
4. 重新确认身份、实例和 `auth_version` 后建立新范围。即使再次登录相同账号也要拒绝前一会话的迟到响应。

## 10. Zod 契约与 API 调用

### 10.1 从契约到页面

**必须** 以 Zod 作为跨边界数据契约的唯一来源。业务接口的输入、成功结果、错误、事件帧在 `@mofang/contracts/public` 中定义。Host、Worker 等私有协议放入 `@mofang/contracts/internal`，不能经公共包转出。

| 所在层 | 如何使用契约 |
|---|---|
| Contracts | 定义 Schema，使用 `z.input<typeof schema>` 表示解析前输入，`z.output<typeof schema>` 表示解析后结果。带默认值或转换时分别检查两者 |
| Platform Host | Fastify 路由以 `fastify-type-provider-zod` 绑定 Schema，配合校验器、序列化器和 Swagger 转换导出 OpenAPI。IPC 适配使用相同业务 Schema |
| Client 与 Preload | 在各自负责的信任边界解析未知响应和帧，解析失败转为安全的协议错误，避免将未校验数据透传给 React |
| React | 从公共契约导入 DTO 类型，通过 `PlatformClient` 调用。可定义 UI 专用的草稿、筛选和展示模型，明确映射到契约 |
| Storage | Drizzle 类型只描述物理读写。按权限提取字段并转换时间、标识等表示后构造公共结果 |

**参考** 以下示例复用[现有启动状态 Schema](../../packages/contracts/src/public/index.ts)，适用于拥有 Zod 依赖的契约包。其他包直接导入已有的 `PlatformStatus`。

```ts
import type { z } from 'zod/v4'
import { platformStatus } from './public/index.js'

type StatusInput = z.input<typeof platformStatus>

export const sampleStatus = {
  database: 'ready',
  worker: 'starting',
  initialized: false,
} satisfies StatusInput

export function parseStatus(value: unknown): z.output<typeof platformStatus> {
  return platformStatus.parse(value)
}
```

- 对未知写入字段明确拒绝。公共读取协议要为新增可选字段保留兼容性，接收端只消费已知字段。启动状态的 `platformStatus` 使用 `z.strictObject`，扩展时需要同步验证两端兼容性。其他读接口应按自身版本策略选择未知字段的处理方式。
- 输出只允许已授权字段。ID 作为不透明字符串处理，传输时间使用带 `Z` 的 UTC 字符串。输入解析通过后仍要校验权限、修订和业务前置条件。
- 更新 Schema 时同步检查所有传输适配、客户端和契约测试。OpenAPI 由[HTTP 工厂](../../apps/platform-host/src/transports/http/index.ts)导出，不手改生成文件，也不从生成文件反向维护第二套类型。

### 10.2 传输形式与返回语义

下表适用于[业务 API 设计](../architecture/06-API-Architecture.md)。现有启动 IPC 直接返回 `PlatformStatus`，尚未实现完整业务信封。

| 通道 | 请求与响应 |
|---|---|
| HTTP | 常规 JSON 写入将 `input` 放入正文，资源 ID 按操作放在路径中。`X-Request-Id` 和 `Idempotency-Key` 分别承载尝试标识和业务键。成功直接返回业务 DTO，`204` 无正文，失败返回标准错误对象 |
| IPC | 受限桥接按固定操作构造请求。成功返回 `{request_id, trace_id, ok: true, data}`，失败返回 `{request_id, trace_id, ok: false, error}` |
| 订阅与文件传输 | 使用专用帧或受控字节流，按独立协议处理断开、取消、背压和结束 |

`trace_id` 由平台产生。HTTP 可通过 `X-Trace-Id` 返回。客户端负责解码和归一化，页面不解析传输信封，不自行拼接 URL 或调用裸 `fetch` 访问平台。

### 10.3 同一提交，两个请求

**必须** 在用户确认业务意图时生成 `idempotency_key`，将其与目标实例、操作、固定版本和有序输入一起保留。组件重渲染、请求拦截器和重送逻辑均不能替换该幂等键。每次发起请求时单独生成新的 `request_id`。

首次提交的请求如下。示例使用可读标识，实际标识应满足契约的唯一性要求。受控适配层构造信封，禁止向 Renderer 暴露允许任意指定 `operation` 的通用入口。

```json
{
  "schema_version": 1,
  "operation": "tasks.submit",
  "request_id": "req-17-1",
  "idempotency_key": "submit-17",
  "input": {
    "workspace_id": "W-3",
    "agent_id": "table",
    "expected_agent_version_id": "table-v3",
    "goal": "合并两份表格，输出 summary.csv",
    "input_refs": ["input-a", "input-b"]
  }
}
```

若响应丢失，有原任务编号时先查该任务。没有回执且需按原键核实时，确认当前身份和目标实例仍匹配，重送相同意图。下面仅改变 `request_id`。

```json
{
  "schema_version": 1,
  "operation": "tasks.submit",
  "request_id": "req-17-2",
  "idempotency_key": "submit-17",
  "input": {
    "workspace_id": "W-3",
    "agent_id": "table",
    "expected_agent_version_id": "table-v3",
    "goal": "合并两份表格，输出 summary.csv",
    "input_refs": ["input-a", "input-b"]
  }
}
```

- 平台在鉴权后按 `(actor_id, operation, idempotency_key)` 去重。同键同义返回原资源及当前允许的视图，同键异义返回 `KEY_CONFLICT`。不能自动生成新键绕过冲突。
- 修改目标、指令、版本、附件顺序等影响结果的字段，需让用户确认新意图后再生成新键。用户明确要求再执行一次同样的任务也属于新意图。
- HTTP `202` 仅表示受理。提交后凭 `task_id` 查询，凭 `session_id` 观察时间线，凭 `execution_id` 核对运行和交付。停止请求获受理后仍需等待实际停止证据。
- 幂等键防止同一意图重复生效。`expected_revision` 防止覆盖他人变更。按各操作约定提交版本，遇到冲突先刷新并重新确认，不能静默套用新版本。
- 登录、一次性初始化、上传与短效凭据遵循各自协议。禁止把认证凭据或文件内容作为普通命令保留或重放。

## 11. 实时事件与订阅管理

### 11.1 按数据用途选择通道

下表描述后续业务功能的接入方式。本机和远端共享业务语义，一条任务时间线在同一客户端内只保留一个实时来源。

| 用途 | 本机 Desktop | 团队服务及后续 Web | 客户端动作 |
|---|---|---|---|
| 命令与查询 | 固定 IPC 操作 | REST | 读取授权快照、提交意图、核对回执 |
| P06 单会话时间线 | `sessions.watch` 与 MessagePort | SSE | 按会话顺序回放、续传，保留缺口提示 |
| 首页、列表、待审批变化 | 受控通知端口 | WebSocket | 合并失效提示，重查对应获准资源 |

WebSocket 只订阅获准主题。订阅确认或重连后重查快照，合并查询期间的提示。通知不能确认业务成功或替代时间线。通知通道不可用时允许限频刷新。

### 11.2 分清游标、顺序和修订

| 字段 | 作用 |
|---|---|
| `event_cursor` | 快照的事件高水位，包含 `event_id` 和 `sequence`。仅在成功采用对应快照后作为续传基准 |
| `event_id` | 事件去重标识，SSE 的 `id` 使用该值。重连时 `Last-Event-ID` 指向最后成功应用的事件 |
| `sequence` | 同一 `session_id` 内的顺序。禁止跨会话比较或按收包时间排序 |
| `revision`、`task_revision` | 前者是资源快照修订，后者是事件提交时的任务修订。历史回放允许补齐时间线，不能回退任务视图 |
| `schema_version`、`event_version` | 分别用于协议结构和事件内容的兼容判断，不能用作先后顺序 |

**必须** 客户端按以下顺序处理事件。

1. 确认会话代际和授权范围，按 `kind` 解析帧。先处理 `access_revoked`，停止展示并执行[会话清理](#94-退出切换实例与撤权)。`heartbeat` 只说明连接存活。
2. 对 `event` 按 `event_id` 去重，检查 `session_id` 与期望 `sequence`。乱序帧进入有界缓冲，缺号时从已确认位置补读 `sessions.events`，传 `after_event_id`。
3. 连续应用事件，最终消息替换对应草稿。处理成功后再推进游标。若缺少完整视图，触发快照重查。未知事件版本保留受限诊断并重新同步，禁止猜测终态。
4. 收到 `gap`、游标过期或缓冲溢出时，优先补读。无法补齐时展示缺失区间，按可信 `snapshot` 和高水位恢复，保留不可恢复的历史缺口。旧修订不得覆盖新快照。

**参考** 已应用 `EV-42` 后先收到序号 44，保留 44 并从 `EV-42` 补读。依次应用 43、44 后才能推进到 `EV-44`。期间若连接断开，仍从最后成功应用的位置续传。断线只影响观察状态。

### 11.3 订阅生命周期

- 后续在 `packages/client/src/subscriptions/` 按授权范围与会话共享连接。订阅调用立即返回可重复调用的释放函数，即使仍在握手也能取消。
- Hook 清理时移除当前观察者，最后一个观察者退出才关闭对应连接。窗口关闭时不影响其他窗口。撤权时立即清空缓冲并停止重连。
- 重连前复核实例、身份和权限，采用有上限的退避。跨会话游标不可复用。审批权限只允许读取审批摘要，不能借此订阅完整任务时间线。

## 12. Electron 与宿主能力

### 12.1 三个入口的职责

| 入口 | 必须遵守的边界 |
|---|---|
| [Renderer](../../apps/desktop/src/renderer/main.tsx) | 在入口读取受限的 `window.desktop`，把类型化客户端注入 `App`。共享组件不直接访问该全局对象 |
| [Preload](../../apps/desktop/src/preload/index.ts) | 使用 `contextBridge` 暴露[明确的方法](../../apps/desktop/src/bridge/public-api.ts)。固定通道，校验参数和返回值，不暴露 `ipcRenderer`、任意 `invoke` 或原始事件对象 |
| [Main](../../apps/desktop/src/main/index.ts) | 核对发送窗口、主框架和来源。涉及登录、文件或订阅时还需核对会话代际、授权和句柄归属，再委托 Host 或执行受控宿主操作 |

**必须** 保留 `contextIsolation: true`、`sandbox: true`、`nodeIntegration: false` 和 `webSecurity: true`。默认拒绝未获准导航、新窗口和权限请求。开发期 Vite 地址仅用于加载页面，本机生产入口不依赖常驻 HTTP 服务。

### 12.2 文件、外链与凭据

- 后续将 `HostFiles` 作为独立能力注入。当前桥接只有 `getStatus()`。能力缺失时提供可理解的禁用原因，禁止回退到 Node 文件系统或让页面提交任意本机路径。
- 选择和另存由宿主控制。上传完成后页面持有受控引用，提交使用有序 `input_refs`。按实际字节、大小、类型、授权和有效期校验，取消、失败或退出时释放临时资源。
- 下载和另存前重新核对文件可用性和权限。把用户另存结果与平台交付结果分开显示。宿主绝对路径、内部端口、原生句柄和凭据不得返回页面。
- 外部 URL 在宿主侧解析并核对协议、目标和用户动作。默认拒绝任意本地文件、脚本协议及未获准的系统调用。模型生成的链接不能直接交给系统打开。
- 桌面远端凭据由 Main 保管。后续 Web 按服务端认证方案处理 Cookie 和写请求来源校验，禁止在共享组件中持久化令牌。

## 13. Tailwind CSS 与 UI 组件体系

### 13.1 组件选用与样式

- **必须** 遵循 [DESIGN.md](../../DESIGN.md) 的应用框架、布局、字体和交互约定。优先复用 `ui/` 的控件。跨功能组合放 `components/`，携带业务语义的控件归属 `features/`。
- 按 [components.json](../../packages/react-app/components.json) 的 Base UI 方案引入 shadcn/ui 组件。审查纳入仓库的源文件、依赖、别名、键盘行为和默认样式，避免覆盖已有定制。
- 使用[共享样式](../../packages/react-app/src/styles/app.css)中的语义变量，如 `bg-background`、`text-foreground`、`border-border`、`text-muted-foreground`。新增设计变量先在共享样式中定义并接入主题。
- 合并条件类名用现有的 [`cn()`](../../packages/react-app/src/lib/utils.ts)。多种可复用尺寸和外观组合可用 `class-variance-authority` 的 `cva`。单一条件不必建立变体系统。
- Tailwind 使用完整静态类名或有限映射，禁止运行时拼接 `bg-${color}-500`。新增扫描目录时检查 `@source` 和生产构建。连续进度等动态数值可用受约束的 CSS 变量。

**参考** 复用公共契约的 `worker` 类型，新增状态时让编译器提示缺失的展示映射。

```tsx
import type { PlatformStatus } from '@mofang/contracts/public'

const workerView = {
  starting: { label: '正在启动', className: 'text-muted-foreground' },
  ready: { label: '已连接', className: 'text-primary' },
  offline: { label: '未连接', className: 'text-foreground' },
} satisfies Record<PlatformStatus['worker'], { label: string, className: string }>

export function WorkerState({ worker }: Pick<PlatformStatus, 'worker'>) {
  const view = workerView[worker]
  return <span className={view.className}>{view.label}</span>
}
```

### 13.2 图标与操作

按名称导入 `lucide-react` 图标，同类操作保持尺寸、线宽和颜色一致。装饰图标使用 `aria-hidden`。纯图标按钮提供可访问名称，悬停提示仅作补充。

下例位于 `packages/react-app/src/app/`，复用[已有 Button](../../packages/react-app/src/ui/button.tsx)。调用方负责处理检查结果和失败反馈。

```tsx
import { RefreshCw } from 'lucide-react'
import { Button } from '../ui/button.js'

interface RefreshButtonProps {
  isFetching: boolean
  onRefresh: () => void
}

export function RefreshButton({ isFetching, onRefresh }: RefreshButtonProps) {
  return (
    <Button
      type="button"
      aria-label="重新检查连接"
      disabled={isFetching}
      onClick={onRefresh}
    >
      <RefreshCw size={16} aria-hidden />
    </Button>
  )
}
```

## 14. 可访问性与交互规范

**必须** 让用户通过键盘完成主要流程，并能理解每一步的状态和恢复动作。

| 场景 | 实现与验收要点 |
|---|---|
| 操作与导航 | 操作用按钮，导航用链接。保留可见的 `focus-visible` 样式和合理的 Tab 顺序。表单内明确按钮 `type` |
| 输入与校验 | 关联可见 `label`，错误提示通过 `aria-describedby` 关联字段，非法输入标记 `aria-invalid`。提交失败后保留可恢复的输入 |
| 对话框与菜单 | 优先使用 Base UI 的交互原语。核对标题、初始焦点、键盘操作、关闭行为及焦点回到触发控件或合理后继位置 |
| 加载与空状态 | 区分首次加载、后台刷新、无数据、无权限、失败和成功。刷新时保留仍有权查看的内容，撤权立即清除 |
| 状态与图像 | 颜色之外提供文字或等价说明。信息图像有合适的 `alt`，装饰图像使用空 `alt` |
| 流式时间线 | 用独立的 `aria-live="polite"` 区域播报有意义的阶段变化。避免逐字播报或强制滚动打断历史阅读，提供返回最新位置的操作 |
| 审批和停止 | 明示对象、范围、影响与当前状态。等待回执时防止重复操作，结果待确认时提供查询入口 |

## 15. 错误处理与敏感信息保护

### 15.1 业务错误与恢复

客户端区分平台业务错误、传输失败、协议校验失败和用户主动取消。按公开错误对象的 `code`、`phase`、`field_errors`、`next_action` 选择文案与动作，可提供 `diagnostic_id` 供支持人员定位。禁止通过匹配错误文案驱动业务分支。

| 场景或错误码 | 页面动作 |
|---|---|
| `INPUT_INVALID`、`SPEC_INVALID` | 定位字段，保留用户可继续编辑的输入 |
| `VERSION_CHANGED`、`REVISION_CONFLICT` | 重读获准摘要，说明变化并请用户确认 |
| `KEY_CONFLICT`、`DECISION_CONFLICT` | 核对原意图或读取已生效的决定，停止自动重试 |
| `SESSION_EXPIRED`、`ACCESS_DENIED` | 停止受限操作，清理失效范围，按需重新认证，不泄露资源是否存在 |
| `RATE_LIMITED`、`PLATFORM_UNAVAILABLE` | 遵守等待提示。读操作允许有限恢复，写入按原键核对 |
| `RECEIPT_UNKNOWN`、`EFFECT_UNKNOWN` | 显示待核查，使用原任务或操作编号查询，禁止重启执行 |
| `SOURCE_UNAVAILABLE`、`ARTIFACT_EXPIRED` | 关闭无效重传或下载入口，保留已获准的历史结果 |

渲染异常由最近的 Error Boundary 提供受控回退界面。事件处理函数和异步任务自行处理失败。未知异常使用安全兜底文案，禁止直接展示 `error.message`、堆栈或未知响应的序列化内容。

### 15.2 不可信内容与日志

- **必须** 将用户输入、Agent 输出、Markdown、文件名和工具结果视为不可信内容。默认按文本显示。渲染 Markdown 时默认禁用原始 HTML，限制链接、图片来源和协议。确需支持 HTML 时，必须先按经过审核的白名单进行净化。
- 禁止直接将不可信内容交给 `dangerouslySetInnerHTML`，禁止执行生成的脚本、命令或自动触发宿主动作。审批视图只显示平台授权摘要。
- 日志和遥测按白名单记录操作名、阶段、错误码及获准的诊断标识。排除 Cookie、令牌、授权头、下载凭据、宿主路径、SQL、附件、任务正文、模型原文及未授权身份信息。
- 排查问题使用脱敏样本。不得把完整请求、Query 缓存、剪贴板内容或私有运行记录写入调试输出、测试快照和提交说明。

## 16. 测试规范

### 16.1 当前测试入口

当前通过 `node:test` 运行 `*.test.mjs`。测试直接使用构建产物，单独运行套件前确保产物已更新。`pnpm test` 会先构建再依次运行前三组。

| 层级 | 根目录命令 | 现有示例与关注点 |
|---|---|---|
| 单元 | `pnpm test:unit` | [平台状态](../../tests/unit/status.test.mjs)验证各项状态独立、存储异常不泄露路径 |
| 契约 | `pnpm test:contracts` | [Worker 契约](../../tests/contracts/worker.test.mjs)验证版本、代际和敏感字段拒绝 |
| 集成 | `pnpm test:integration` | [启动集成](../../tests/integration/bootstrap.test.mjs)使用临时 SQLite 和 Fastify `inject`，检查迁移及 HTTP 行为 |
| 桌面冒烟 | `pnpm test:e2e:desktop` | [启动检查](../../apps/desktop/smoke.mjs)使用临时数据目录和隐藏窗口确认就绪，单独执行 |

**推荐** 测试名称描述可观察的行为。使用独立的临时资源，结束后关闭连接、进程和订阅。修复缺陷时补能复现失败的用例，避免依赖任意延时或只断言内部调用次数。

### 16.2 新功能接入时的重点用例

下列用例随对应功能实现，当前启动冒烟不能覆盖这些业务场景。业务验收范围见[测试验收方案](../product/05-Test-and-Acceptance.md)。

- **契约与幂等**　拒绝未知写字段，旧客户端容忍新增可选输出。丢失提交回执后用原键恢复只产生一个任务，同键异义报冲突。`202` 不显示完成。
- **查询与权限**　同一资源在不同实例、账号和权限版本的缓存互不命中。退出后的旧响应不能重新填充页面，后台刷新不覆盖用户草稿。
- **事件恢复**　覆盖重复、乱序、断开、缺口、未知版本、快照倒退、握手中取消和最后一个观察者退出。验证心跳不推进游标、断线不触发重跑。
- **桌面边界**　拒绝非目标窗口或子框架调用。文件选择取消、引用过期、未获准链接和非法数据不会触发越权操作或泄露真实路径。
- **交付与交互**　传输失败后只重传可核验的原文件，保留原执行结果。验证键盘提交、错误定位、焦点恢复及流式播报。

**参考** 当前未配置 Vitest、React Testing Library、MSW 或 Playwright。组件测试运行器接入前记录必要的人工验证步骤和结果。确定运行器及发现规则后再采用就近的 `*.test.ts`、`*.test.tsx`。

## 17. 工程质量检查与提交规范

### 17.1 实际执行的检查

从仓库根目录执行。脚本定义以 [package.json](../../package.json) 为准。

| 命令 | 已有覆盖 | 仍需另行确认 |
|---|---|---|
| `pnpm lint` | [ESLint 配置](../../eslint.config.mjs)对 TS、TSX、JS、JSX、MJS 与 CJS 启用 JS 和 TypeScript 推荐规则、显式 `any` 限制、类型导入和未使用变量检查；`packages/react-app/src` 与 `apps/desktop/src/renderer` 另启用 `eslint-plugin-react-hooks` 推荐配置（Rules of Hooks、依赖完整性，以及不可变性、纯度、ref 使用、Effect 内 `setState` 等编译器规则），写法要求见[第 8 章](#8-hooks-与副作用管理) | hooks 规则只覆盖渲染进程的两个目录；未启用 JSX 可访问性、浮动 Promise、Promise 误用和非空断言专项规则。`docs/` 被忽略 |
| `pnpm check:boundaries` | [边界脚本](../../tooling/boundaries/check.mjs)检查应用与包 `src/` 下 TS、TSX、JS 与 MJS 的导入、再导出、`import()`、`require()` 与 `createRequire`：工作区白名单、相对路径越界、契约分层、浏览器侧禁用内建模块，以及包内结构（领域层不导入应用层、`kernel/` 不导入领域与应用层、存储对依赖入口只做类型导入、feature 之间只经 `index.ts`、`ui/` 不导入 feature）。已有违例登记在 [baseline.json](../../tooling/boundaries/baseline.json)，只减不增；规则由 [tests/unit/boundaries.test.mjs](../../tests/unit/boundaries.test.mjs) 覆盖 | 不覆盖 `src/` 之外的脚本与测试、路径别名、间接依赖、循环依赖或运行时授权；基线内的违例由 AR-T07、AR-T08、AR-T14 清零 |
| `pnpm typecheck` | 执行 `tsc -b`，沿[根项目引用](../../tsconfig.json)检查各包和入口 | 新包要加入引用图。根配置为 `files: []`，直接在根运行 `tsc --noEmit` 可能检查零个源码文件 |
| `pnpm check` | 依次执行 `lint` → `check:boundaries` → `typecheck` → `test`，其中 `test` 含构建 | 不含桌面冒烟、OpenAPI 导出、格式检查和文档示例编译 |

- 修改桌面入口、IPC 或进程启动时补跑 `pnpm test:e2e:desktop`。核对[Renderer 配置](../../apps/desktop/tsconfig.renderer.json)，避免浏览器代码隐式获得 Node 类型。
- 修改 HTTP 契约时运行 `pnpm api:export` 并审阅差异。当前导出仅含 `GET /health`，业务目录和实时帧要随实现分别验证。
- 仅改文档时检查目录锚点、相对链接、代码围栏、示例和实际脚本。编译仓库源码不会验证 Markdown 中的 TypeScript。

### 17.2 格式与提交

- [EditorConfig](../../.editorconfig) 约定 UTF-8、LF、两空格缩进和文件末尾换行。沿用项目的无行尾分号、TS 单引号、JSX 属性双引号和多行尾逗号风格。避免引入可能被自动分号插入误解的语句边界。
- 当前没有配置 Prettier、Husky 或 lint-staged。格式、导入顺序、Hook 依赖和异步失败路径由评审补充确认。后续启用工具时同时更新依赖、配置、脚本和本节覆盖范围。
- 只提交本次需求相关的变更，检查生成物、锁文件、调试日志和敏感内容。提交说明写明行为变化、影响范围、已执行的检查及未验证项。不要把手动检查描述为 CI 已强制执行。

## 18. AI 编码与 Code Review 清单

按实际改动逐项核对。未涉及的条目可以略过，未验证的行为要说明原因和风险。

### 开始修改前

- [ ] 明确页面、业务操作、目标包和运行环境，已查阅对应设计及现有导出。
- [ ] 区分已实现接口与后续设计，没有假设客户端方法、目录、依赖或脚本已经存在。
- [ ] 优先复用现有组件、客户端和 Schema，新增依赖有具体用途，未混入无关重构。

### 实现与评审

- [ ] 依赖方向和公开入口正确，严格检查未被绕过，外部数据已验证，Props 和 DTO 各司其职。
- [ ] 渲染纯净，键稳定，Hook 调用顺序和依赖正确，副作用能重复清理，Promise 拒绝有处理方。
- [ ] 平台事实没有多份可写副本，查询键隔离权限范围，撤权后无敏感残留或迟到响应回填。
- [ ] 写入关闭自动重试，区分尝试标识与幂等键。受理、执行、交付和另存分别展示。
- [ ] 时间线按序应用后推进游标，缺口可恢复，失效通知不直接更改业务结论。
- [ ] 宿主桥接、文件、外链及不可信内容符合权限边界，错误提示和日志已脱敏。
- [ ] 加载、空态、失败、恢复、键盘路径和可访问名称已覆盖，视觉遵循项目设计。

### 交付前

- [ ] 对关键行为补充相应测试或人工验证，核实实际运行的脚本和输出。
- [ ] 检查变更范围，保留用户已有修改，说明未运行的检查、未实现的能力和剩余风险。

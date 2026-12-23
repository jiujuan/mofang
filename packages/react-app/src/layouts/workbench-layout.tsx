import { useEffect, useId, useImperativeHandle, useRef, useState, useSyncExternalStore } from 'react'
import type { CSSProperties, ReactNode, Ref } from 'react'
import { Boxes, ChevronDown, ChevronRight, FolderPlusCorner, PanelLeft, PanelRight, X } from 'lucide-react'
import type { Workspace } from '@mofang/contracts/public'
import { cn } from '../lib/utils.js'
import { Button } from '../ui/button.js'
import { MofangLogo } from '../ui/mofang-logo.js'
import { Modal } from '../ui/modal.js'
import { AppRail } from './app-rail.js'
import { ResizeGrip } from './resize-grip.js'

const sidebarMedia = '(max-width: 768px)'
const contextMedia = '(max-width: 960px)'
const compactIcon = 'size-8 shrink-0 px-0 py-0'

// 栏宽边界与 grip 尺寸和 app.css 的 grid 列保持一致；中栏至少留出 composer 的空间。
const WIDTH_STORAGE_KEY = 'mofang:panel-widths'
const SIDEBAR_STATE_KEY = 'mofang:sidebar-collapsed'
const GRIP_SIZE = 8
const RAIL_WIDTH = 58
const MAIN_MIN = 400
const SIDEBAR_MIN = 160
const SIDEBAR_MAX = 360
const CONTEXT_MIN = 240
const CONTEXT_MAX = 480
const DOCUMENT_MIN = 420

interface PanelWidths {
  sidebar: number | undefined
  context: number | undefined
}

const emptyWidths: PanelWidths = { sidebar: undefined, context: undefined }

function clamp(value: number, min: number, max: number) {
  return Math.min(Math.max(value, min), Math.max(min, max))
}

function readWidths(): PanelWidths {
  try {
    const raw = window.localStorage.getItem(WIDTH_STORAGE_KEY)
    if (!raw) return emptyWidths
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') return emptyWidths
    const record = parsed as Record<string, unknown>
    return {
      sidebar: typeof record.sidebar === 'number' && Number.isFinite(record.sidebar) ? record.sidebar : undefined,
      context: typeof record.context === 'number' && Number.isFinite(record.context) ? record.context : undefined,
    }
  } catch {
    return emptyWidths
  }
}

function readSidebarCollapsed() {
  try {
    return window.localStorage.getItem(SIDEBAR_STATE_KEY) === 'true'
  } catch {
    return false
  }
}

function useViewportWidth() {
  return useSyncExternalStore(
    callback => {
      window.addEventListener('resize', callback)
      return () => window.removeEventListener('resize', callback)
    },
    () => window.innerWidth,
    () => 0,
  )
}

function useCompactPanel(query: string) {
  return useSyncExternalStore(
    callback => {
      const media = window.matchMedia(query)
      media.addEventListener('change', callback)
      return () => media.removeEventListener('change', callback)
    },
    () => window.matchMedia(query).matches,
    () => false,
  )
}

// 父组件通过 ref 触发的操作：在事件处理函数里调用，不必借 state 和 effect 中转。
export interface WorkbenchLayoutHandle {
  revealContext(): void
}

interface WorkbenchLayoutProps {
  ready: boolean
  view: 'overview' | 'workspace'
  workspace: Workspace | undefined
  taskTitle?: string | undefined
  workspaceDrawer: boolean
  onWorkspaceDrawer(open: boolean): void
  onCreateWorkspace: (() => void) | undefined
  workspacesCollapsed?: boolean
  onToggleWorkspaces?(): void
  sidebarLabel?: string
  workspaceCount: number | undefined
  onOverview(): void
  onWorkspace(): void
  sidebar: ReactNode
  status: ReactNode
  children: ReactNode
  composer?: ReactNode
  historyRef?: Ref<HTMLDivElement>
  context: ReactNode
  contextTitle?: string
  documentOpen?: boolean
  ref?: Ref<WorkbenchLayoutHandle>
  canAdmin: boolean
  onAdmin(): void
  roleSwitcher: ReactNode
}

export function WorkbenchLayout({
  ready, view, workspace, taskTitle, workspaceDrawer, onWorkspaceDrawer, onCreateWorkspace,
  workspacesCollapsed = false, onToggleWorkspaces, sidebarLabel = '工作空间', workspaceCount,
  onOverview, onWorkspace, sidebar, children, status, composer, historyRef,
  context, contextTitle = '任务详情', documentOpen = false, ref, canAdmin, onAdmin, roleSwitcher,
}: WorkbenchLayoutProps) {
  const sidebarCompact = useCompactPanel(sidebarMedia)
  const contextCompact = useCompactPanel(contextMedia)
  const viewportWidth = useViewportWidth()
  const [widths, setWidths] = useState<PanelWidths>(readWidths)
  const [sidebarCollapsed, setSidebarCollapsed] = useState(readSidebarCollapsed)
  const [contextHidden, setContextHidden] = useState(false)
  const [contextDrawer, setContextDrawer] = useState(false)
  const contextButton = useRef<HTMLButtonElement>(null)
  const contextCloseButton = useRef<HTMLButtonElement>(null)
  const railWorkspaceButton = useRef<HTMLButtonElement>(null)
  const sidebarCollapseButton = useRef<HTMLButtonElement>(null)
  const previousSidebarCollapsed = useRef(sidebarCollapsed)
  const sidebarTitle = useId()
  const contextTitleId = useId()
  const showSidebar = !sidebarCompact && !sidebarCollapsed
  const showContext = !contextCompact && !contextHidden

  // 默认宽度随断点变化（对齐原 app.css 的 1440px 规则），用户拖过的栏位优先。
  const wide = viewportWidth >= 1440
  const defaultSidebar = wide ? 252 : 220
  const defaultContext = wide ? 320 : 292
  const contextMin = documentOpen && viewportWidth >= 1280 ? DOCUMENT_MIN : CONTEXT_MIN
  const railWidth = sidebarCompact ? 48 : RAIL_WIDTH
  const gripCount = (showSidebar ? 1 : 0) + (showContext ? 1 : 0)
  const budget = viewportWidth - railWidth - gripCount * GRIP_SIZE - MAIN_MIN
  // 先定右栏再定左栏，避免两者互相挤占时用上一帧的值造成抖动。
  const contextMax = Math.max(contextMin, Math.min(CONTEXT_MAX, budget - (widths.sidebar ?? defaultSidebar)))
  const contextWidth = clamp(widths.context ?? defaultContext, contextMin, contextMax)
  const sidebarMax = Math.max(SIDEBAR_MIN, Math.min(SIDEBAR_MAX, budget - contextWidth))
  const sidebarWidth = clamp(widths.sidebar ?? defaultSidebar, SIDEBAR_MIN, sidebarMax)

  function resizeSidebar(next: number) {
    setWidths(previous => ({ ...previous, sidebar: next }))
  }

  function resizeContext(next: number) {
    setWidths(previous => ({ ...previous, context: next }))
  }

  function resetWidths() {
    setWidths(emptyWidths)
  }

  useEffect(() => {
    try {
      window.localStorage.setItem(WIDTH_STORAGE_KEY, JSON.stringify(widths))
    } catch {
      // 存储不可用时仅保留本次会话内的宽度。
    }
  }, [widths])

  useEffect(() => {
    try {
      window.localStorage.setItem(SIDEBAR_STATE_KEY, String(sidebarCollapsed))
    } catch {
      // 存储不可用时仅保留本次会话内的折叠状态。
    }
  }, [sidebarCollapsed])

  // 折叠后两个按钮分别只在对应状态渲染，必须等 state 提交、ref 就位后再移动焦点。
  // 以下一次提交的状态为准，避免 StrictMode 重放 effect 时把首次挂载误判成折叠状态变化，
  // 导致启动后折叠按钮无故获得焦点并显示 focus-visible 蓝框。
  useEffect(() => {
    if (previousSidebarCollapsed.current === sidebarCollapsed) return
    previousSidebarCollapsed.current = sidebarCollapsed
    const target = sidebarCollapsed ? railWorkspaceButton.current : sidebarCollapseButton.current
    target?.focus()
  }, [sidebarCollapsed])

  function collapseSidebar() {
    setSidebarCollapsed(true)
  }

  function expandSidebar() {
    setSidebarCollapsed(false)
  }

  const panelStyle = {
    '--sidebar-width': `${sidebarWidth}px`,
    '--context-width': `${contextWidth}px`,
  } as CSSProperties
  const heading = view === 'overview' ? '项目总览'
    : workspace ? `${workspace.name}${taskTitle ? ` / ${taskTitle}` : ''}` : '工作台'

  function closeContext() {
    if (contextCompact) setContextDrawer(false)
    else {
      setContextHidden(true)
      requestAnimationFrame(() => contextButton.current?.focus())
    }
  }

  function openContext() {
    if (contextCompact) setContextDrawer(true)
    else {
      setContextHidden(false)
      requestAnimationFrame(() => contextCloseButton.current?.focus())
    }
  }

  useImperativeHandle(ref, () => ({ revealContext: openContext }))

  const sidebarPanel = (
    <>
      <header className="workbench-header workbench-sidebar-header relative px-1">
        <h2 id={sidebarTitle} className="min-w-0 flex-1">
          {onToggleWorkspaces ? (
            <button
              type="button"
              aria-expanded={!workspacesCollapsed}
              aria-controls="workspace-list"
              className="flex h-7 w-full items-center gap-1 rounded-lg px-1.5 text-[10px] font-semibold hover:bg-hover focus-visible:outline-2 focus-visible:outline-primary"
              onClick={onToggleWorkspaces}
            >
              <span className="truncate">{sidebarLabel}</span>
              {workspacesCollapsed
                ? <ChevronRight size={14} className="shrink-0 text-muted-foreground" aria-hidden />
                : <ChevronDown size={14} className="shrink-0 text-muted-foreground" aria-hidden />}
            </button>
          ) : (
            <span className="block truncate px-1.5 text-[10px] font-semibold">{sidebarLabel}</span>
          )}
        </h2>
        <div className="absolute inset-y-0 end-1 flex items-center gap-2">
          {workspacesCollapsed && workspaceCount !== undefined && (
            <span className="text-xs text-muted-foreground" aria-label={`${workspaceCount} 个工作空间`}>{workspaceCount}</span>
          )}
          {onCreateWorkspace && (
            <Button type="button" className="size-7 shrink-0 border-transparent bg-transparent px-0 py-0 text-muted-foreground hover:bg-hover hover:text-foreground"
              aria-label="新建工作空间" title="新建工作空间" onClick={onCreateWorkspace}>
              <FolderPlusCorner size={14} aria-hidden />
            </Button>
          )}
          {!sidebarCompact && (
            <Button ref={sidebarCollapseButton} type="button" className="size-7 shrink-0 border-transparent bg-transparent px-0 py-0 text-muted-foreground hover:bg-hover hover:text-foreground"
              aria-label="折叠工作空间栏" title="折叠工作空间栏" onClick={collapseSidebar}>
              <PanelRight size={14} aria-hidden />
            </Button>
          )}
          {sidebarCompact && (
            <Button type="button" className={compactIcon} data-initial-focus aria-label="关闭工作空间" title="关闭工作空间"
              onClick={() => onWorkspaceDrawer(false)}>
              <X size={16} aria-hidden />
            </Button>
          )}
        </div>
      </header>
      {sidebar}
    </>
  )

  const contextPanel = (
    <>
      <header className="workbench-header px-4">
        <h2 id={contextTitleId} className="min-w-0 flex-1 text-sm font-semibold">{contextTitle}</h2>
        <Button ref={contextCloseButton} type="button" data-context-close className={compactIcon} data-initial-focus
          aria-label={`关闭${contextTitle}`} title={`关闭${contextTitle}`} onClick={closeContext}>
          <X size={16} aria-hidden />
        </Button>
      </header>
      {context}
    </>
  )

  // 总导航顶部「工作台」指向项目总览；「工作空间」在非总览态保留侧栏折叠/抽屉行为。
  const workspaceRail = (
    <>
      <button
        type="button"
        className={cn('grid size-9 place-items-center rounded-lg focus-visible:outline-2 focus-visible:outline-primary',
          view === 'overview' ? 'bg-selected text-primary' : 'text-muted-foreground hover:bg-hover hover:text-foreground')}
        aria-label="工作台" title="工作台" aria-current={view === 'overview' ? 'page' : undefined}
        onClick={onOverview}
      >
        <MofangLogo size={24} /><span className="sr-only">工作台</span>
      </button>
      {sidebarCompact ? (
        <button type="button" className={cn('grid size-9 place-items-center rounded-lg focus-visible:outline-2 focus-visible:outline-primary',
          view === 'workspace' && workspaceDrawer ? 'bg-selected text-primary' : 'text-muted-foreground hover:bg-hover hover:text-foreground')}
          aria-label="工作空间" title="工作空间" aria-haspopup="dialog"
          onClick={() => view === 'overview' ? onWorkspace() : onWorkspaceDrawer(true)}>
          <Boxes size={20} aria-hidden />
        </button>
      ) : (
        <button ref={railWorkspaceButton} type="button"
          className={cn('grid size-9 place-items-center rounded-lg focus-visible:outline-2 focus-visible:outline-primary',
            view === 'workspace' ? 'bg-selected text-primary hover:bg-hover' : 'text-muted-foreground hover:bg-hover hover:text-foreground')}
          aria-label="工作空间" title={view === 'overview' ? '工作空间' : (sidebarCollapsed ? '展开工作空间栏' : '折叠工作空间栏')}
          aria-expanded={view === 'workspace' ? !sidebarCollapsed : undefined}
          aria-controls={view === 'workspace' ? 'workbench-sidebar-panel' : undefined}
          onClick={() => {
            if (view === 'overview') onWorkspace()
            else if (sidebarCollapsed) expandSidebar()
            else collapseSidebar()
          }}>
          <Boxes size={20} aria-hidden />
        </button>
      )}
    </>
  )

  return (
    <div className="workbench" data-ready={ready} data-sidebar-collapsed={!sidebarCompact && sidebarCollapsed} data-context-visible={showContext} data-document-open={documentOpen} style={panelStyle}>
      <AppRail mode="workbench" canAdmin={canAdmin} onAdmin={onAdmin} roleSwitcher={roleSwitcher}>
        {workspaceRail}
      </AppRail>
      {showSidebar && <aside id="workbench-sidebar-panel" className="workbench-sidebar" aria-labelledby={sidebarTitle}>{sidebarPanel}</aside>}
      {showSidebar && (
        <ResizeGrip
          label="调整工作空间栏宽度"
          value={sidebarWidth}
          min={SIDEBAR_MIN}
          max={sidebarMax}
          direction={1}
          onResize={resizeSidebar}
          onReset={resetWidths}
        />
      )}
      <main className="workbench-main">
        <header className="workbench-header px-3 sm:px-5">
          {sidebarCompact && (
            <Button type="button" className={compactIcon} aria-haspopup="dialog" aria-label="打开工作空间" title="打开工作空间"
              onClick={() => onWorkspaceDrawer(true)}>
              <PanelLeft size={16} aria-hidden />
            </Button>
          )}
          <h1 className="flex min-w-0 flex-1 items-center gap-1.5 text-sm font-semibold" title={heading}>
            {view === 'overview' ? '工作台 / 项目总览' : workspace ? (
              <>
                <span className="max-w-[40%] shrink-0 truncate" data-current-workspace={workspace.workspace_id}>{workspace.name}</span>
                {taskTitle && (
                  <>
                    <span className="shrink-0 text-muted-foreground" aria-hidden>/</span>
                    <span className="min-w-0 flex-1 truncate" data-current-task-title>{taskTitle}</span>
                  </>
                )}
              </>
            ) : '工作空间'}
          </h1>
          {!showContext && (
            <Button ref={contextButton} type="button" data-context-toggle className={compactIcon} aria-haspopup={contextCompact ? 'dialog' : undefined}
              aria-label="打开任务详情" title="打开任务详情"
              onClick={openContext}>
              <PanelRight size={16} aria-hidden />
            </Button>
          )}
        </header>
        <div className="workbench-history" ref={historyRef}>
          {status}
          {children}
        </div>
        {composer}
      </main>
      {showContext && (
        <ResizeGrip
          label="调整任务详情栏宽度"
          value={contextWidth}
          min={contextMin}
          max={contextMax}
          direction={-1}
          onResize={resizeContext}
          onReset={resetWidths}
        />
      )}
      {showContext && <aside className="workbench-context" aria-labelledby={contextTitleId}>{contextPanel}</aside>}
      {sidebarCompact && workspaceDrawer && (
        <Modal labelId={sidebarTitle} className="workbench-drawer workbench-sidebar" onClose={() => onWorkspaceDrawer(false)}>
          {sidebarPanel}
        </Modal>
      )}
      {contextCompact && contextDrawer && (
        <Modal labelId={contextTitleId} className="workbench-drawer workbench-context" onClose={closeContext}>
          {contextPanel}
        </Modal>
      )}
    </div>
  )
}

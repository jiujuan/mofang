import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react'
import type { ReactNode } from 'react'
import { Box, ChevronDown, ChevronRight, PanelLeft, PanelRight, Plus, X } from 'lucide-react'
import type { Workspace } from '@mofang/contracts/public'
import { Button } from '../ui/button.js'
import { Modal } from '../ui/modal.js'

const sidebarMedia = '(max-width: 768px)'
const contextMedia = '(max-width: 960px)'
const compactIcon = 'size-8 shrink-0 px-0 py-0'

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

interface WorkbenchLayoutProps {
  ready: boolean
  workspace: Workspace | undefined
  workspaceDrawer: boolean
  onWorkspaceDrawer(open: boolean): void
  onCreateWorkspace: (() => void) | undefined
  workspacesCollapsed: boolean
  onToggleWorkspaces(): void
  workspaceCount: number | undefined
  sidebar: ReactNode
  status: ReactNode
  children: ReactNode
  composer: ReactNode
  context: ReactNode
  contextTitle?: string
  documentOpen?: boolean
  revealContextSignal?: number
}

export function WorkbenchLayout({
  ready, workspace, workspaceDrawer, onWorkspaceDrawer, onCreateWorkspace, workspacesCollapsed, onToggleWorkspaces,
  workspaceCount, sidebar, children, status, composer, context, contextTitle = '任务详情', documentOpen = false,
  revealContextSignal = 0,
}: WorkbenchLayoutProps) {
  const sidebarCompact = useCompactPanel(sidebarMedia)
  const contextCompact = useCompactPanel(contextMedia)
  const [contextHidden, setContextHidden] = useState(false)
  const [contextDrawer, setContextDrawer] = useState(false)
  const contextButton = useRef<HTMLButtonElement>(null)
  const contextCloseButton = useRef<HTMLButtonElement>(null)
  const sidebarTitle = useId()
  const contextTitleId = useId()
  const showContext = !contextCompact && !contextHidden

  useEffect(() => {
    if (!revealContextSignal) return
    if (contextCompact) setContextDrawer(true)
    else {
      setContextHidden(false)
      requestAnimationFrame(() => contextCloseButton.current?.focus())
    }
  }, [revealContextSignal, contextCompact])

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

  const sidebarPanel = (
    <>
      <header className="workbench-header px-2">
        <h2 id={sidebarTitle} className="min-w-0 flex-1">
          <button
            type="button"
            aria-expanded={!workspacesCollapsed}
            aria-controls="workspace-list"
            className="inline-flex h-7 max-w-full items-center gap-1 rounded-md px-1.5 text-sm font-semibold hover:bg-hover focus-visible:outline-2 focus-visible:outline-primary"
            onClick={onToggleWorkspaces}
          >
            <span className="truncate">工作空间</span>
            {workspacesCollapsed
              ? <ChevronRight size={14} className="shrink-0 text-muted-foreground" aria-hidden />
              : <ChevronDown size={14} className="shrink-0 text-muted-foreground" aria-hidden />}
          </button>
        </h2>
        {workspacesCollapsed && workspaceCount !== undefined && (
          <span className="shrink-0 text-xs text-muted-foreground" aria-label={`${workspaceCount} 个工作空间`}>{workspaceCount}</span>
        )}
        {onCreateWorkspace && (
          <Button type="button" className="size-7 shrink-0 border-transparent bg-transparent px-0 py-0 text-muted-foreground hover:bg-hover hover:text-foreground"
            aria-label="新建工作空间" title="新建工作空间" onClick={onCreateWorkspace}>
            <Plus size={12} aria-hidden />
          </Button>
        )}
        {sidebarCompact && (
          <Button type="button" className={compactIcon} data-initial-focus aria-label="关闭工作空间" title="关闭工作空间"
            onClick={() => onWorkspaceDrawer(false)}>
            <X size={16} aria-hidden />
          </Button>
        )}
      </header>
      {sidebar}
    </>
  )

  const contextPanel = (
    <>
      <header className="workbench-header px-4">
        <h2 id={contextTitleId} className="min-w-0 flex-1 text-sm font-semibold">{contextTitle}</h2>
        <Button ref={contextCloseButton} type="button" className={compactIcon} data-initial-focus
          aria-label={`关闭${contextTitle}`} title={`关闭${contextTitle}`} onClick={closeContext}>
          <X size={16} aria-hidden />
        </Button>
      </header>
      {context}
    </>
  )

  return (
    <div className="workbench" data-ready={ready} data-context-visible={showContext} data-document-open={documentOpen}>
      <nav aria-label="全局导航" className="workbench-rail">
        <span className="grid size-9 place-items-center rounded-lg bg-selected text-primary" aria-current="page" title="Mofang 工作台">
          <Box size={20} aria-hidden /><span className="sr-only">Mofang 工作台</span>
        </span>
      </nav>
      {!sidebarCompact && <aside className="workbench-sidebar" aria-labelledby={sidebarTitle}>{sidebarPanel}</aside>}
      <main className="workbench-main">
        <header className="workbench-header px-3 sm:px-5">
          {sidebarCompact && (
            <Button type="button" className={compactIcon} aria-haspopup="dialog" aria-label="打开工作空间" title="打开工作空间"
              onClick={() => onWorkspaceDrawer(true)}>
              <PanelLeft size={16} aria-hidden />
            </Button>
          )}
          <h1 className="min-w-0 flex-1 truncate text-sm font-semibold" title={workspace?.name}>
            <span className="text-muted-foreground">工作台</span>
            {workspace && <><span className="mx-2 text-muted-foreground" aria-hidden>/</span><span data-current-workspace={workspace.workspace_id}>{workspace.name}</span></>}
          </h1>
          {!showContext && (
            <Button ref={contextButton} type="button" className={compactIcon} aria-haspopup={contextCompact ? 'dialog' : undefined}
              aria-label="打开任务详情" title="打开任务详情"
              onClick={openContext}>
              <PanelRight size={16} aria-hidden />
            </Button>
          )}
        </header>
        <div className="workbench-history">
          {status}
          {children}
        </div>
        {composer}
      </main>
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

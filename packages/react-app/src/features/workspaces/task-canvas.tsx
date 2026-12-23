import { Archive, FolderPlus, MessageSquare, Plus } from 'lucide-react'
import { Button } from '../../ui/button.js'
import type { WorkspaceListItem } from './use-workspaces.js'

interface TaskCanvasProps {
  workspace: WorkspaceListItem | undefined
  loading: boolean
  failed: boolean
  onCreate(): void
}

export function TaskCanvas({ workspace, loading, failed, onCreate }: TaskCanvasProps) {
  const archived = !!workspace?.archived_at
  const Icon = !workspace ? FolderPlus : archived ? Archive : MessageSquare
  const title = !workspace ? '还没有工作空间'
    : loading ? '正在加载任务…'
      : failed ? '工作空间任务'
        : archived ? '工作空间已归档'
          : '能为你提供什么帮助？'
  return (
    <section className="grid min-h-44 flex-1 place-items-center px-4 py-10 text-center sm:px-6" aria-labelledby="task-canvas-title">
      <div className="w-full min-w-0 max-w-sm space-y-3">
        <div className="mx-auto grid size-11 place-items-center rounded-xl border border-border bg-muted text-primary">
          <Icon size={21} aria-hidden />
        </div>
        <h2 id="task-canvas-title" className="text-lg font-semibold">
          {title}
        </h2>
        {!workspace && (
          <>
            <p className="text-sm leading-relaxed text-muted-foreground">新建工作空间以开始整理任务。</p>
            <Button type="button" onClick={onCreate}>
              <Plus size={16} aria-hidden />新建工作空间
            </Button>
          </>
        )}
        {archived && (
          <p data-archived-hint className="text-sm leading-relaxed text-muted-foreground">
            归档后不能新建任务；历史任务、交付物与有效期内文件仍可查看。可在左侧空间菜单中恢复。
          </p>
        )}
      </div>
    </section>
  )
}

import { FolderPlus, MessageSquare, Plus } from 'lucide-react'
import { Button } from '../../ui/button.js'
import type { WorkspaceListItem } from '../workspaces/use-workspaces.js'

interface TaskCanvasProps {
  workspace: WorkspaceListItem | undefined
  loading: boolean
  failed: boolean
  onCreate(): void
}

export function TaskCanvas({ workspace, loading, failed, onCreate }: TaskCanvasProps) {
  const Icon = workspace ? MessageSquare : FolderPlus
  const title = !workspace ? '还没有工作空间'
    : loading ? '正在加载任务…'
      : failed ? '工作空间任务'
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
      </div>
    </section>
  )
}

import { FolderPlus, MessageSquare, Plus } from 'lucide-react'
import { Button } from '../../ui/button.js'
import type { WorkspaceListItem } from '../workspaces/use-workspaces.js'

interface TaskCanvasProps {
  workspace: WorkspaceListItem | undefined
  hasTasks: boolean
  loading: boolean
  failed: boolean
  onCreate(): void
  onNewTask(): void
}

export function TaskCanvas({ workspace, hasTasks, loading, failed, onCreate, onNewTask }: TaskCanvasProps) {
  const Icon = workspace ? MessageSquare : FolderPlus
  return (
    <section className="grid min-h-44 flex-1 place-items-center px-4 py-10 text-center sm:px-6" aria-labelledby="task-canvas-title">
      <div className="w-full min-w-0 max-w-sm space-y-3">
        <div className="mx-auto grid size-11 place-items-center rounded-xl border border-border bg-muted text-primary">
          <Icon size={21} aria-hidden />
        </div>
        <h2 id="task-canvas-title" className="text-lg font-semibold">
          {!workspace ? '还没有工作空间' : loading ? '正在加载任务…' : failed ? '工作空间任务' : hasTasks ? '选择任务查看进度' : '这个空间还没有任务'}
        </h2>
        <p className="text-sm leading-relaxed text-muted-foreground">
          {!workspace ? '新建工作空间以开始整理任务。' : '可在下方输入问题并发送新任务。'}
        </p>
        <Button type="button" onClick={workspace ? onNewTask : onCreate}>
          <Plus size={16} aria-hidden />{workspace ? '新任务' : '新建工作空间'}
        </Button>
      </div>
    </section>
  )
}

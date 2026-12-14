import type { RefObject } from 'react'
import { Activity, FileText, FolderPlus, MessageSquare, Plus } from 'lucide-react'
import { Button } from '../../ui/button.js'
import type { WorkspaceListItem } from '../workspaces/use-workspaces.js'

interface TaskCanvasProps {
  workspace: WorkspaceListItem | undefined
  onCreate(): void
  onNewTask(): void
}

export function TaskCanvas({ workspace, onCreate, onNewTask }: TaskCanvasProps) {
  const Icon = workspace ? MessageSquare : FolderPlus
  const hasTasks = !!workspace?.task_count
  return (
    <section className="grid min-h-44 flex-1 place-items-center px-4 py-10 text-center sm:px-6" aria-labelledby="task-canvas-title">
      <div className="w-full min-w-0 max-w-sm space-y-3">
        <div className="mx-auto grid size-11 place-items-center rounded-xl border border-border bg-muted text-primary">
          <Icon size={21} aria-hidden />
        </div>
        <h2 id="task-canvas-title" className="text-lg font-semibold">
          {!workspace ? '还没有工作空间' : hasTasks ? '工作空间任务' : '这个空间还没有任务'}
        </h2>
        <p className="text-sm leading-relaxed text-muted-foreground">
          {!workspace ? '新建工作空间以开始整理任务。' : hasTasks ? `此工作空间中已保存 ${workspace.task_count} 个任务，任务详情暂不可用。` : '可在下方输入问题来准备任务草稿。'}
        </p>
        <Button type="button" onClick={workspace ? onNewTask : onCreate}>
          <Plus size={16} aria-hidden />{workspace ? '新任务' : '新建工作空间'}
        </Button>
      </div>
    </section>
  )
}

interface TaskDraftProps {
  inputRef: RefObject<HTMLTextAreaElement | null>
  enabled: boolean
  value: string
  onChange(value: string): void
}

export function TaskDraft({ inputRef, enabled, value, onChange }: TaskDraftProps) {
  return (
    <section aria-label="任务输入区" className="workbench-composer px-3 pt-3 pb-4 sm:px-5">
      <div className="mx-auto max-w-3xl rounded-xl border border-border bg-background px-3 py-2">
        <label htmlFor="task-draft" className="text-xs font-semibold">问题草稿</label>
        <textarea
          id="task-draft"
          ref={inputRef}
          rows={2}
          value={value}
          disabled={!enabled}
          aria-describedby="task-draft-hint"
          placeholder={enabled ? '输入问题' : '选择工作空间后输入'}
          className="mt-1 block w-full resize-none rounded-md px-1 py-1 text-sm leading-relaxed outline-none placeholder:text-muted-foreground focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-60"
          onChange={event => onChange(event.target.value)}
        />
        <p id="task-draft-hint" className="pt-2 text-xs text-muted-foreground">任务发送暂未开放。</p>
      </div>
    </section>
  )
}

export function ExecutionContext({ workspace }: { workspace: WorkspaceListItem | undefined }) {
  return (
    <div className="min-h-0 flex-1 space-y-4 overflow-auto p-4">
      <section className="rounded-lg border border-border px-3 py-3" aria-labelledby="execution-summary">
        <h3 id="execution-summary" className="flex items-center gap-2 text-sm font-semibold">
          <Activity size={16} className="text-muted-foreground" aria-hidden />执行摘要
        </h3>
        <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{!workspace ? '请选择工作空间。' : workspace.task_count ? '暂未打开任务。' : '暂无执行记录。'}</p>
      </section>
      <section className="rounded-lg border border-border px-3 py-3" aria-labelledby="deliveries-title">
        <h3 id="deliveries-title" className="flex items-center gap-2 text-sm font-semibold">
          <FileText size={16} className="text-muted-foreground" aria-hidden />交付物
        </h3>
        <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
          {!workspace ? '请选择工作空间。' : workspace.delivered_count ? `此空间已完成 ${workspace.delivered_count} 个任务的交付。` : '暂无交付物。'}
        </p>
      </section>
    </div>
  )
}

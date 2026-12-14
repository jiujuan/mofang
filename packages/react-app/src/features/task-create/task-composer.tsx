import type { RefObject } from 'react'
import { RefreshCw, Send } from 'lucide-react'
import type { AgentRunSummary, Workspace } from '@mofang/contracts/public'
import { Button } from '../../ui/button.js'
import { describeAccess, prepareSubmission, shouldSendOnEnter } from './task-intent.js'
import type { TaskDraft } from './task-intent.js'
import type { useTaskSubmission } from './use-task-submission.js'

interface TaskComposerProps {
  inputRef: RefObject<HTMLTextAreaElement | null>
  workspace: Workspace | undefined
  draft: TaskDraft
  summary: AgentRunSummary | undefined
  refreshing: boolean
  submission: ReturnType<typeof useTaskSubmission>['submissions'][string]
  onChange(patch: Partial<Omit<TaskDraft, 'revision'>>): void
  onSubmit(input: NonNullable<ReturnType<typeof prepareSubmission>['input']>): void
  onReconcile(): void
  onRefresh(): void
}

const inputClass = 'rounded-md border border-border bg-background px-2 py-1 text-xs focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-60'

export function TaskComposer({ inputRef, workspace, draft, summary, refreshing, submission, onChange, onSubmit, onReconcile, onRefresh }: TaskComposerProps) {
  if (!workspace) return null
  const models = summary?.model_candidates ?? []
  const providers = new Map(models.map(model => [model.selection.provider, model.selection.provider_label]))
  const provider = providers.has(draft.provider) ? draft.provider : ''
  const providerModels = models.filter(model => model.selection.provider === provider)
  const model = draft.version === summary?.agent_version_id
    ? providerModels.find(model => model.model_binding_id === draft.binding) : undefined
  const command = prepareSubmission(workspace.workspace_id, draft, summary)
  const sending = submission?.state === 'sending'
  const uncertain = submission?.state === 'uncertain'
  const canSend = !!command.input && !sending && !uncertain && !refreshing
  const restriction = model && describeAccess(model.access)

  return (
    <section aria-label="任务输入区" className="workbench-composer px-3 py-3 sm:px-5">
      <form className="mx-auto max-w-3xl rounded-xl border border-border bg-background px-3 py-2" onSubmit={event => {
        event.preventDefault()
        if (canSend && command.input) onSubmit(command.input)
      }}>
        <label htmlFor="task-draft" className="block truncate text-xs font-semibold" title={workspace.name}>新任务 · {workspace.name}</label>
        <textarea
          id="task-draft" ref={inputRef} rows={2} value={draft.goal} aria-describedby="task-draft-hint" placeholder="输入问题"
          className="mt-1 block w-full resize-none rounded-md px-1 py-1 text-sm leading-relaxed outline-none focus-visible:outline-2 focus-visible:outline-primary"
          onChange={event => onChange({ goal: event.target.value })}
          onKeyDown={event => {
            const { nativeEvent } = event
            if (!shouldSendOnEnter(nativeEvent)) return
            event.preventDefault()
            event.currentTarget.form?.requestSubmit()
          }}
        />
        <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
          {summary && <span aria-label="Agent Pi" className="rounded-md bg-muted px-2 py-1 text-xs">{summary.label}</span>}
          <select aria-label="Provider" className={inputClass} value={provider} disabled={!providers.size} onChange={event =>
            onChange({ provider: event.target.value, binding: '', version: summary?.agent_version_id ?? '' })}>
            <option value="">选择 Provider</option>
            {[...providers].map(([id, label]) => <option key={id} value={id}>{label}</option>)}
          </select>
          <select aria-label="模型" className={inputClass} value={model?.model_binding_id ?? ''} disabled={!providerModels.length}
            onChange={event => onChange({ binding: event.target.value, version: summary?.agent_version_id ?? '' })}>
            <option value="">选择模型</option>
            {providerModels.map(item => (
              <option key={item.model_binding_id} value={item.model_binding_id}>
                {item.selection.model_label}{item.access.state === 'available' ? '' : ' · 受限'}
              </option>
            ))}
          </select>
          <Button type="button" aria-label="刷新模型目录" title="刷新模型目录" className="size-7 px-0 py-0"
            disabled={refreshing} onClick={onRefresh}><RefreshCw size={14} aria-hidden /></Button>
          <Button type="submit" disabled={!canSend} className="ml-auto border-primary bg-primary px-2 py-1 text-xs text-primary-foreground hover:bg-primary-hover">
            <Send size={14} aria-hidden />{sending ? '提交中…' : '发送'}
          </Button>
        </div>
        <p className="mt-2 text-xs text-muted-foreground">问题将发送到所选外部模型，执行无工具调用，成果为 result.md。</p>
        <p id="task-draft-hint" className="text-xs text-muted-foreground wrap-anywhere">
          {command.reason && command.reason !== restriction ? command.reason + ' ' : ''}{restriction}
        </p>
        {submission?.state === 'error' && <p role="alert" className="text-xs text-muted-foreground wrap-anywhere">{submission.message}</p>}
        {uncertain && (
          <div className="mt-1 flex flex-wrap items-center gap-2 text-xs">
            <p role="alert" className="wrap-anywhere">任务受理待确认。{submission.message}</p>
            <Button type="button" className="px-2 py-1 text-xs" onClick={onReconcile}>核对并重试原请求</Button>
          </div>
        )}
      </form>
    </section>
  )
}

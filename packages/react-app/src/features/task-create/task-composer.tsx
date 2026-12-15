// New-task composer: published agent/engine selection, model access restrictions, attachments and draft submission feedback.
import type { RefObject } from 'react'
import { ListChecks, Loader2, Plus, RefreshCw } from 'lucide-react'
import type { HostFiles } from '@mofang/client'
import type { Workspace } from '@mofang/contracts/public'
import { Button } from '../../ui/button.js'
import { Composer } from '../../ui/composer.js'
import type { AgentRunState } from '../../app/workbench-status.js'
import { AgentPicker } from './agent-picker.js'
import { AttachmentList } from './attachment-list.js'
import { defaultEffort } from './model-catalog.js'
import { ModelPicker } from './model-picker.js'
import { describeAccess, describeAgentLimits, prepareSubmission, runtimeLabel, shouldSendOnEnter } from './task-intent.js'
import type { TaskDraft } from './task-intent.js'
import { useAttachmentField } from './use-attachment-field.js'
import type { useTaskSubmission } from './use-task-submission.js'

interface TaskComposerProps {
  inputRef: RefObject<HTMLTextAreaElement | null>
  workspace: Workspace | undefined
  draft: TaskDraft
  agents: AgentRunState[]
  files: HostFiles
  refreshing: boolean
  submission: ReturnType<typeof useTaskSubmission>['submissions'][string]
  onChange(patch: Partial<Omit<TaskDraft, 'revision'>>): void
  onSubmit(input: NonNullable<ReturnType<typeof prepareSubmission>['input']>): void
  onReconcile(): void
  onRefresh(): void
}

const toolbarButton = 'inline-flex shrink-0 items-center justify-center rounded-lg text-muted-foreground focus-visible:outline-2 focus-visible:outline-primary disabled:cursor-not-allowed'

export function TaskComposer({
  inputRef, workspace, draft, agents, files, refreshing, submission, onChange, onSubmit, onReconcile, onRefresh,
}: TaskComposerProps) {
  const attachments = useAttachmentField(files, workspace?.workspace_id, draft.inputRefs, refs => onChange({ inputRefs: refs }))
  if (!workspace) return null
  const options = agents.map(({ agent, summary }) => ({
    id: agent.agent_id, label: agent.label, ...(summary ? { engine: runtimeLabel(summary.runtime) } : {}),
  }))
  const selectedId = agents.some(item => item.agent.agent_id === draft.agent) ? draft.agent : agents[0]?.agent.agent_id
  const selected = agents.find(item => item.agent.agent_id === selectedId)
  const summary = selected?.summary
  const models = summary?.model_candidates ?? []
  const model = summary && draft.version === summary.agent_version_id
    ? models.find(item => item.model_binding_id === draft.binding && item.selection.provider === draft.provider)
    : undefined
  const command = prepareSubmission(workspace.workspace_id, draft, summary)
  const sending = submission?.state === 'sending'
  const uncertain = submission?.state === 'uncertain'
  const uploading = attachments.uploading
  const canSend = !!command.input && !sending && !uncertain && !refreshing && !uploading
  const restriction = model && describeAccess(model.access)
  const limits = summary ? describeAgentLimits(summary) : []
  const deliveryNames = summary?.required_deliveries.map(item => item.name).join('、')

  return (
    <Composer
      id="task-draft"
      inputRef={inputRef}
      value={draft.goal}
      describedBy={limits.length ? 'task-draft-limits task-draft-hint' : 'task-draft-hint'}
      canSubmit={canSend}
      sending={sending}
      onValueChange={goal => onChange({ goal })}
      onSubmit={() => { if (command.input) onSubmit(command.input) }}
      onKeyDown={event => {
        if (!shouldSendOnEnter(event.nativeEvent)) return
        event.preventDefault()
        event.currentTarget.form?.requestSubmit()
      }}
      toolbar={(
        <>
          <button type="button" aria-label="添加附件" title={uploading ? '正在上传附件…' : '添加受控资料（csv、tsv、txt、md、json、pdf）'}
            disabled={uploading || sending || uncertain} onClick={() => void attachments.choose()}
            className="inline-flex size-8 shrink-0 items-center justify-center rounded-full bg-muted text-foreground/70 hover:bg-hover focus-visible:outline-2 focus-visible:outline-primary disabled:cursor-not-allowed disabled:opacity-60">
            {uploading ? <Loader2 size={16} className="animate-spin" aria-hidden /> : <Plus size={16} aria-hidden />}
          </button>
          <button type="button" disabled aria-label="制定计划" title="暂不支持制定计划"
            className={`${toolbarButton} gap-1.5 px-2 py-1.5 text-sm enabled:hover:bg-hover enabled:hover:text-foreground`}>
            <ListChecks size={16} aria-hidden />制定计划
          </button>
          <AgentPicker
            agents={options}
            selected={selectedId}
            disabled={!agents.length || sending}
            onSelect={id => {
              if (id === selectedId) return
              onChange({ agent: id, provider: '', binding: '', version: '', effort: '' })
            }}
          />
          <ModelPicker
            models={models}
            selected={model}
            effort={draft.effort}
            disabled={!models.length || sending}
            onSelect={candidate => onChange({
              agent: summary?.agent_id ?? draft.agent,
              provider: candidate.selection.provider,
              binding: candidate.model_binding_id,
              version: summary?.agent_version_id ?? '',
              effort: defaultEffort(candidate),
            })}
            onEffort={effort => onChange({ effort })}
          />
          <Button type="button" aria-label="刷新模型目录" title="刷新模型目录"
            className="size-7 shrink-0 border-transparent bg-transparent px-0 py-0 text-muted-foreground hover:bg-hover hover:text-foreground"
            disabled={refreshing} onClick={onRefresh}><RefreshCw size={14} aria-hidden /></Button>
        </>
      )}
      footer={(
        <div className="mt-2 space-y-0.5 px-1">
          <AttachmentList refs={draft.inputRefs} disabled={sending} onRemove={attachments.remove} />
          <p className="text-xs text-muted-foreground wrap-anywhere">
            {deliveryNames
              ? `问题将发送到所选外部模型；本轮必交：${deliveryNames}。`
              : '问题将发送到所选外部模型；交付清单以所选 Agent 的发布版本为准。'}
          </p>
          {limits.length > 0 && (
            <p id="task-draft-limits" className="text-xs text-muted-foreground wrap-anywhere">{limits.join(' · ')}</p>
          )}
          <p id="task-draft-hint" className="text-xs text-muted-foreground wrap-anywhere">
            {command.reason && command.reason !== restriction ? command.reason + ' ' : ''}{restriction}
          </p>
          {uploading && <p role="status" className="text-xs text-muted-foreground">正在上传附件…</p>}
          {attachments.problem && <p role="alert" className="text-xs text-muted-foreground wrap-anywhere">{attachments.problem.message}</p>}
          {submission?.state === 'error' && <p role="alert" className="text-xs text-muted-foreground wrap-anywhere">{submission.message}</p>}
          {uncertain && (
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <p role="alert" className="wrap-anywhere">任务受理待确认。{submission.message}</p>
              <Button type="button" className="px-2 py-1 text-xs" onClick={onReconcile}>核对并重试原请求</Button>
            </div>
          )}
        </div>
      )}
    />
  )
}

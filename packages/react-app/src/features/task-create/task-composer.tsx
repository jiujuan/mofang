// New-task composer: published agent/engine selection, model access restrictions, attachments and draft submission feedback.
import type { RefObject } from 'react'
import { RefreshCw } from 'lucide-react'
import type { Workspace } from '@mofang/contracts/public'
import { workspaceDirectoryHint } from '../../lib/status-presentation.js'
import { useClipboardText } from '../../state/clipboard-text.js'
import { Button } from '../../ui/button.js'
import { ApprovalLevelPicker } from '../../ui/approval-level-picker.js'
import { Composer } from '../../ui/composer.js'
import type { AgentRunState } from './model-catalog.js'
import { AgentPicker } from './agent-picker.js'
import { AttachmentList } from './attachment-list.js'
import { ComposerAddMenu } from './composer-add-menu.js'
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
  refreshing: boolean
  submission: ReturnType<typeof useTaskSubmission>['submissions'][string]
  onChange(patch: Partial<Omit<TaskDraft, 'revision'>>): void
  onSubmit(input: NonNullable<ReturnType<typeof prepareSubmission>['input']>): void
  onReconcile(): void
  onRefresh(): void
}

export function TaskComposer({
  inputRef, workspace, draft, agents, refreshing, submission, onChange, onSubmit, onReconcile, onRefresh,
}: TaskComposerProps) {
  const attachments = useAttachmentField(workspace?.workspace_id, draft.inputRefs, refs => onChange({ inputRefs: refs }))
  const { copiedText } = useClipboardText()
  if (!workspace) return null
  // Keep the built-in Pi agent first so the default selection stays stable when Codex is published alongside it.
  const orderedAgents = [...agents].sort((left, right) =>
    Number(right.agent.agent_id === 'pi') - Number(left.agent.agent_id === 'pi'))
  const options = orderedAgents.map(({ agent, summary }) => ({
    id: agent.agent_id, label: agent.label, ...(summary ? { engine: runtimeLabel(summary.runtime) } : {}),
  }))
  const selectedId = orderedAgents.some(item => item.agent.agent_id === draft.agent)
    ? draft.agent : orderedAgents[0]?.agent.agent_id
  const selected = orderedAgents.find(item => item.agent.agent_id === selectedId)
  const summary = selected?.summary
  const models = summary?.model_candidates ?? []
  const model = summary && draft.version === summary.agent_version_id
    ? models.find(item => item.model_binding_id === draft.binding && item.selection.provider === draft.provider)
    : undefined
  const command = prepareSubmission(workspace.workspace_id, draft, summary)
  const sending = submission?.state === 'sending'
  const uncertain = submission?.state === 'uncertain'
  const uploading = attachments.uploading
  const directoryBlocked = !!workspace.directory && workspace.directory.trust !== 'trusted'
  const directoryHint = workspaceDirectoryHint(workspace.directory)
  const archived = !!workspace.archived_at
  const archivedHint = '工作空间已归档，不能新建任务；恢复后可继续新建。'
  const canSend = !!command.input && !sending && !uncertain && !refreshing && !uploading && !directoryBlocked && !archived
  const restriction = model && describeAccess(model.access)
  const limits = summary ? describeAgentLimits(summary) : []
  const deliveryNames = summary?.required_deliveries.map(item => item.name).join('、')

  return (
    <Composer
      id="task-draft"
      inputRef={inputRef}
      value={draft.goal}
      {...(archived ? { placeholder: archivedHint } : {})}
      describedBy={limits.length ? 'task-draft-limits task-draft-hint' : 'task-draft-hint'}
      pasteContent={copiedText}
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
          <ComposerAddMenu
            ariaLabel="添加附件"
            busy={uploading}
            disabled={uploading || sending || uncertain || archived}
            onAddFiles={() => void attachments.choose()}
          />
          <AgentPicker
            agents={options}
            selected={selectedId}
            disabled={!agents.length || sending || archived}
            onSelect={id => {
              if (id === selectedId) return
              onChange({ agent: id, provider: '', binding: '', version: '', effort: '' })
            }}
          />
          <ModelPicker
            models={models}
            selected={model}
            effort={draft.effort}
            disabled={!models.length || sending || archived}
            onSelect={candidate => onChange({
              agent: summary?.agent_id ?? draft.agent,
              provider: candidate.selection.provider,
              binding: candidate.model_binding_id,
              version: summary?.agent_version_id ?? '',
              effort: defaultEffort(candidate),
            })}
            onEffort={effort => onChange({ effort })}
          />
          <ApprovalLevelPicker
            value={draft.approvalLevel}
            disabled={sending || uncertain || archived}
            onChange={approvalLevel => onChange({ approvalLevel })}
          />
          <Button type="button" aria-label="刷新模型目录" title="刷新模型目录"
            className="size-7 shrink-0 border-transparent bg-transparent px-0 py-0 text-muted-foreground hover:bg-hover hover:text-foreground"
            disabled={refreshing} onClick={onRefresh}><RefreshCw size={14} aria-hidden /></Button>
        </>
      )}
      footer={(
        <div className="mt-2 space-y-0.5 px-1">
          <AttachmentList refs={draft.inputRefs} disabled={sending} onRemove={attachments.remove} />
          {directoryHint && (
            <p data-directory-hint className="text-xs text-muted-foreground wrap-anywhere">{directoryHint}</p>
          )}
          <p className="text-xs text-muted-foreground wrap-anywhere">
            {deliveryNames
              ? `问题将发送到所选外部模型；本轮必交：${deliveryNames}。`
              : '问题将发送到所选外部模型；交付清单以所选 Agent 的发布版本为准。'}
          </p>
          {limits.length > 0 && (
            <p id="task-draft-limits" className="text-xs text-muted-foreground wrap-anywhere">{limits.join(' · ')}</p>
          )}
          <p id="task-draft-hint" className="text-xs text-muted-foreground wrap-anywhere">
            {archived
              ? archivedHint
              : `${command.reason && command.reason !== restriction ? command.reason + ' ' : ''}${restriction}`}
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

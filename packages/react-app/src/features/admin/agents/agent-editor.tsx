// Agent editor: loads draft/version seed plus runtime and tool catalogs, renders the sectioned form with a
// live publish checklist, saves drafts, publishes immutable versions and focuses the first invalid field.
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { Plus, Trash2 } from 'lucide-react'
import type {
  AgentDetail, AgentDraft, AgentRelease, CatalogRuntimeOptions, IdentityCapability, SaveRuntimeProfileResult,
  ToolSummary,
} from '@mofang/contracts/public'
import type { ReactNode } from 'react'
import { formatApiError } from '../../../lib/command-error.js'
import { usePlatformClient } from '../../../state/platform-context.js'
import { Button } from '../../../ui/button.js'
import { Modal } from '../../../ui/modal.js'
import { AgentTag } from './agent-badge.js'
import {
  addDeliveryRow, buildPublishChecklist, buildSaveBlockers, buildSaveDraftInput, cloneEditorValues,
  conflictRefreshIdentity, createEditorSeed, deliverySpecItems, editorValuesEqual, findMatchingRuntimeProfile,
  modelPolicyOptionLabel, nextPublishVersionNo, publishSuccessNotice, removeDeliveryRow, resolveEditorTargetLabel,
  summarizeEditorValues, toRuntimeProfileDraft, toggleToolSelection, updateDeliveryRow,
} from './agent-editor-model.js'
import type {
  AgentChecklistIssue, AgentDraftIdentity, AgentEditorSeed, AgentEditorTarget, AgentEditorValues,
  AgentSummaryEntry,
} from './agent-editor-model.js'
import { agentFieldSelector, focusAgentField } from './agent-field-target.js'
import type { AgentFieldTarget } from './agent-field-target.js'
import { describeAgentError } from './agent-errors.js'
import type { AgentErrorPresentation, AgentFieldIssue } from './agent-errors.js'
import { AGENT_PERMISSION_REASON, agentRowAccess } from './agent-list-model.js'
import { approvalModeLabels, missingFieldLabels, networkPolicyLabels } from './agent-labels.js'
import { PublishDialog } from './publish-dialog.js'
import {
  agentEditorResources, useAgentEditorCommands,
} from './use-agent-commands.js'
import type { AgentEditorCommandResult, AgentEditorIntent } from './use-agent-commands.js'
import type { CommandState } from '../../../state/command-flow.js'
import {
  useAgentDetail, useAgentRuntimeOptions, useAgentTools, useInvalidateAgentQueries,
} from './use-agent-queries.js'

interface AgentEditorProps {
  target: AgentEditorTarget
  capabilities: readonly IdentityCapability[]
  onBack(): void
}

function isDraftResult(result: AgentEditorCommandResult): result is AgentDraft {
  return 'draft_id' in result && 'missing_fields' in result
}

function isReleaseResult(result: AgentEditorCommandResult): result is AgentRelease {
  return 'agent_version_id' in result && 'version_no' in result
}

function isProfileResult(result: AgentEditorCommandResult): result is SaveRuntimeProfileResult {
  return 'profile_version_id' in result
}

function EditorMessage({ tone, children }: { tone: 'danger' | 'warning' | 'success' | 'info', children: ReactNode }) {
  const className = tone === 'danger'
    ? 'border-red-200 bg-red-50 text-red-700'
    : tone === 'warning'
      ? 'border-amber-200 bg-amber-50 text-amber-800'
      : tone === 'success'
        ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
        : 'border-border bg-muted text-muted-foreground'
  return (
    <div className={`rounded-lg border px-3 py-2 text-xs ${className}`} data-agent-message={tone}>
      {children}
    </div>
  )
}

function EditorLoadError({ title, message, onRetry, onBack }: {
  title: string
  message: string
  onRetry(): void
  onBack(): void
}) {
  return (
    <section role="alert" className="mx-auto max-w-2xl space-y-3 rounded-xl border border-border p-5 text-sm">
      <h2 className="text-base font-semibold">{title}</h2>
      <p className="text-muted-foreground wrap-anywhere">{message}</p>
      <div className="flex flex-wrap gap-2">
        <Button type="button" onClick={onRetry}>重试</Button>
        <Button type="button" className="ml-auto" onClick={onBack}>返回列表</Button>
      </div>
    </section>
  )
}

export function AgentEditor({ target, capabilities, onBack }: AgentEditorProps) {
  const sourceAgentId = target.kind === 'edit' ? target.agentId : target.kind === 'clone' ? target.presetId : undefined
  const detail = useAgentDetail(sourceAgentId, sourceAgentId !== undefined)
  const options = useAgentRuntimeOptions()
  const tools = useAgentTools()
  const loading = (sourceAgentId !== undefined && detail.isPending) || options.isPending || tools.isPending
  const failed = (sourceAgentId !== undefined && detail.isError) || options.isError || tools.isError

  if (failed) {
    const messages: string[] = []
    if (sourceAgentId !== undefined && detail.isError) messages.push(describeAgentError(detail.error).message)
    if (options.isError) messages.push(formatApiError(options.error, '无法读取运行配置目录。'))
    if (tools.isError) messages.push(formatApiError(tools.error, '无法读取工具目录。'))
    return (
      <EditorLoadError
        title="无法加载 Agent 编辑器"
        message={messages.join(' ') || '请稍后重试。'}
        onRetry={() => {
          if (sourceAgentId !== undefined && detail.isError) void detail.refetch()
          if (options.isError) void options.refetch()
          if (tools.isError) void tools.refetch()
        }}
        onBack={onBack}
      />
    )
  }
  if (loading) {
    return (
      <p role="status" className="mx-auto max-w-3xl px-2 py-5 text-sm text-muted-foreground">
        正在读取 Agent 配置与目录…
      </p>
    )
  }
  if (sourceAgentId !== undefined && !detail.data) {
    return <EditorLoadError title="无法加载 Agent 编辑器" message="Agent 详情不可用，请重试。" onRetry={() => void detail.refetch()} onBack={onBack} />
  }
  if (target.kind === 'clone' && !detail.data?.current_version) {
    return (
      <EditorLoadError
        title="无法基于预设新建草稿"
        message="该内置预设缺少已发布版本，暂时无法复制配置。"
        onRetry={() => void detail.refetch()}
        onBack={onBack}
      />
    )
  }
  if (target.kind === 'edit' && !detail.data) {
    // The clone/loading guards above make this unreachable, but keep the seed input type-safe without assertions.
    return <EditorLoadError title="无法加载 Agent 编辑器" message="Agent 详情不可用。" onRetry={() => void detail.refetch()} onBack={onBack} />
  }
  if (!options.data || !tools.data) {
    return <EditorLoadError title="无法加载 Agent 编辑器" message="运行配置或工具目录不可用。" onRetry={() => { void options.refetch(); void tools.refetch() }} onBack={onBack} />
  }
  const seed = createEditorSeed(target, detail.data, options.data.profiles)
  return (
    <AgentEditorWorkspace
      target={target}
      initialSeed={seed}
      detail={detail.data}
      capabilities={capabilities}
      runtimeOptions={options.data}
      tools={tools.data.items}
      onBack={onBack}
    />
  )
}

interface AgentEditorWorkspaceProps {
  target: AgentEditorTarget
  initialSeed: AgentEditorSeed
  detail: AgentDetail | undefined
  capabilities: readonly IdentityCapability[]
  runtimeOptions: CatalogRuntimeOptions
  tools: readonly ToolSummary[]
  onBack(): void
}

type UnknownAction = 'save' | 'publish' | 'profile' | 'discard'

interface UncertainCommand {
  readonly resource: string
  readonly action: UnknownAction
  readonly message: string
  readonly snapshot: AgentEditorValues
}

function commandErrorPresentation(
  state: CommandState<AgentEditorIntent, AgentEditorCommandResult>,
): AgentErrorPresentation {
  if (state.state === 'error') {
    if (state.error) return describeAgentError(state.error)
    return {
      kind: 'unknown', message: state.message, fieldIssues: [], firstTarget: undefined, refreshRecommended: false,
    }
  }
  return {
    kind: 'unknown', message: '请求结果待核对，请稍后重试。', fieldIssues: [], firstTarget: undefined, refreshRecommended: false,
  }
}

function AgentEditorWorkspace({
  target, initialSeed, detail, capabilities, runtimeOptions, tools, onBack,
}: AgentEditorWorkspaceProps) {
  const client = usePlatformClient()
  const commands = useAgentEditorCommands()
  const invalidate = useInvalidateAgentQueries()
  const containerRef = useRef<HTMLDivElement>(null)
  const leaveTitleId = useId()
  const discardTitleId = useId()
  const [values, setValues] = useState(() => cloneEditorValues(initialSeed.values))
  const [baseline, setBaseline] = useState(() => cloneEditorValues(initialSeed.values))
  const [identity, setIdentity] = useState<AgentDraftIdentity>(initialSeed.identity)
  const [published, setPublished] = useState<AgentRelease | null>(null)
  const [savedNotice, setSavedNotice] = useState<string>()
  const [errorNotice, setErrorNotice] = useState<AgentErrorPresentation>()
  const [serverFieldIssues, setServerFieldIssues] = useState<readonly AgentFieldIssue[]>([])
  const [uncertain, setUncertain] = useState<UncertainCommand>()
  const [busy, setBusy] = useState<'save' | 'publish' | 'discard' | 'refresh' | undefined>()
  const [publishOpen, setPublishOpen] = useState(false)
  const [leaveOpen, setLeaveOpen] = useState(false)
  const [discardOpen, setDiscardOpen] = useState(false)
  const [accessLost, setAccessLost] = useState(false)
  const [showValidation, setShowValidation] = useState(false)
  const canManage = agentRowAccess(capabilities).canManage && !accessLost
  const inputDisabled = busy !== undefined || published !== null || !canManage
  const actionDisabled = inputDisabled
  const scope = target.kind === 'edit'
    ? target.agentId
    : target.kind === 'clone' ? `clone:${target.presetId}` : 'new'
  const resources = useMemo(() => ({
    saveDraft: agentEditorResources.saveDraft(scope),
    publish: agentEditorResources.publish(scope),
    discard: agentEditorResources.discard(scope),
    profile: agentEditorResources.profile(scope),
  }), [scope])
  const dirty = useMemo(() => !editorValuesEqual(values, baseline), [values, baseline])
  const checklist = useMemo(() => buildPublishChecklist(values, {
    tools, modelPolicies: runtimeOptions.model_policies,
    unsavedChanges: dirty && published === null,
  }), [values, tools, runtimeOptions.model_policies, dirty, published])
  const displayLabel = values.name.trim() || initialSeed.existingRelease?.label || '未命名 Agent'
  const title = target.kind === 'new'
    ? '新建 Agent'
    : target.kind === 'clone'
      ? '基于预设新建草稿'
      : (published ? `已发布 ${published.label}` : '编辑 Agent')

  useEffect(() => {
    if (!dirty || published !== null) return
    const handler = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', handler)
    return () => window.removeEventListener('beforeunload', handler)
  }, [dirty, published])

  function focusTarget(targetField: AgentFieldTarget | undefined) {
    if (!targetField) return
    const root = containerRef.current
    if (root?.querySelector(agentFieldSelector(targetField))) {
      focusAgentField(root, targetField)
      return
    }
    requestAnimationFrame(() => { focusAgentField(containerRef.current, targetField) })
  }

  function editValues(next: AgentEditorValues) {
    setValues(next)
    setErrorNotice(undefined)
    setServerFieldIssues([])
    setSavedNotice(undefined)
  }

  function patchValues(patch: Partial<AgentEditorValues>) {
    editValues({ ...values, ...patch })
  }

  function handleAcceptedDraft(saved: AgentDraft, snapshot: AgentEditorValues) {
    setIdentity({ agentId: saved.agent_id, draftId: saved.draft_id, revision: saved.revision })
    setBaseline(cloneEditorValues(snapshot))
    const missing = saved.missing_fields.map(field => missingFieldLabels[field] ?? field)
    setSavedNotice(missing.length > 0
      ? `草稿已保存。发布前仍需补全：${missing.join('、')}。`
      : '草稿已保存，可继续编辑或发布。')
    setErrorNotice(undefined)
    setServerFieldIssues([])
    setUncertain(undefined)
    void invalidate()
  }

  function handleAcceptedPublish(release: AgentRelease, snapshot: AgentEditorValues) {
    setPublished(release)
    setBaseline(cloneEditorValues(snapshot))
    setSavedNotice(undefined)
    setErrorNotice(undefined)
    setServerFieldIssues([])
    setUncertain(undefined)
    setPublishOpen(false)
    void invalidate()
  }

  function handleOutcome(
    outcome: CommandState<AgentEditorIntent, AgentEditorCommandResult> | undefined,
    action: UnknownAction,
    resource: string,
    snapshot: AgentEditorValues,
  ) {
    if (!outcome) return
    if (outcome.state === 'accepted') {
      const result = outcome.result
      if (action === 'save' && result && isDraftResult(result)) {
        handleAcceptedDraft(result, snapshot)
      } else if (action === 'publish' && result && isReleaseResult(result)) {
        handleAcceptedPublish(result, snapshot)
      } else if (action === 'discard') {
        setUncertain(undefined)
        void invalidate()
        onBack()
      } else if (action === 'profile') {
        setUncertain(undefined)
        setSavedNotice('运行配置已保存，请继续保存草稿或发布。')
        void invalidate({ runtimeOptions: true })
      }
      return
    }
    if (outcome.state === 'uncertain') {
      setErrorNotice(undefined)
      setServerFieldIssues([])
      setUncertain({ resource, action, message: outcome.message, snapshot: cloneEditorValues(snapshot) })
      if (action === 'publish') setPublishOpen(false)
      return
    }
    const presentation = commandErrorPresentation(outcome)
    setErrorNotice(presentation)
    setServerFieldIssues(presentation.fieldIssues)
    setUncertain(undefined)
    if (presentation.kind === 'forbidden') setAccessLost(true)
    if (presentation.kind === 'validation') setShowValidation(true)
    focusTarget(presentation.firstTarget)
  }

  async function handleReconcile() {
    if (!uncertain || busy !== undefined) return
    const current = uncertain
    setBusy(current.action === 'discard' ? 'discard' : current.action === 'publish' ? 'publish' : current.action === 'save' ? 'save' : 'refresh')
    const outcome = await commands.reconcile(current.resource)
    setBusy(undefined)
    handleOutcome(outcome, current.action, current.resource, current.snapshot)
  }

  async function resolveRuntimeProfile(profileDraft: ReturnType<typeof toRuntimeProfileDraft>, snapshot: AgentEditorValues) {
    if (!profileDraft) return undefined
    const existing = findMatchingRuntimeProfile(runtimeOptions.profiles, profileDraft)
    if (existing) return existing.profile_version_id
    const state = await commands.run(resources.profile, { kind: 'saveRuntimeProfile', input: profileDraft })
    if (state?.state === 'accepted' && state.result && isProfileResult(state.result)) {
      void invalidate({ runtimeOptions: true })
      return state.result.profile_version_id
    }
    handleOutcome(state, 'profile', resources.profile, snapshot)
    return undefined
  }

  function showLocalBlockers(blockers: readonly AgentChecklistIssue[]) {
    const first = blockers[0]
    if (!first) return
    setShowValidation(true)
    setErrorNotice({
      kind: 'validation',
      message: first.message,
      fieldIssues: blockers.map(blocker => ({
        field: blocker.field, code: blocker.code, message: blocker.message, target: blocker.target,
      })),
      firstTarget: first.target,
      refreshRecommended: false,
    })
    focusTarget(first.target)
  }

  async function handleSave() {
    if (actionDisabled) return
    setUncertain(undefined)
    setErrorNotice(undefined)
    setSavedNotice(undefined)
    setServerFieldIssues([])
    const blockers = buildSaveBlockers(values)
    if (blockers.length > 0) {
      showLocalBlockers(blockers)
      return
    }
    const profileDraft = toRuntimeProfileDraft(values)
    if (!profileDraft) return
    const snapshot = cloneEditorValues(values)
    setBusy('save')
    const profileId = await resolveRuntimeProfile(profileDraft, snapshot)
    if (!profileId) {
      setBusy(undefined)
      return
    }
    const input = buildSaveDraftInput(identity, snapshot, profileId, deliverySpecItems(snapshot.deliverySpec))
    const outcome = await commands.run(resources.saveDraft, { kind: 'saveDraft', input })
    setBusy(undefined)
    handleOutcome(outcome, 'save', resources.saveDraft, snapshot)
  }

  function requestPublish() {
    if (actionDisabled) return
    setUncertain(undefined)
    setErrorNotice(undefined)
    setServerFieldIssues([])
    setShowValidation(true)
    if (!checklist.ready) {
      const first = checklist.errors[0]
      if (first) {
        setErrorNotice({
          kind: 'validation',
          message: first.message,
          fieldIssues: checklist.errors.map(error => ({
            field: error.field, code: error.code, message: error.message, target: error.target,
          })),
          firstTarget: first.target,
          refreshRecommended: false,
        })
        focusTarget(first.target)
      }
      return
    }
    setPublishOpen(true)
  }

  async function handlePublishConfirm() {
    if (!canManage || busy !== undefined) return
    const snapshot = cloneEditorValues(values)
    const latestChecklist = buildPublishChecklist(values, {
      tools, modelPolicies: runtimeOptions.model_policies,
      unsavedChanges: !editorValuesEqual(snapshot, baseline),
    })
    if (!latestChecklist.ready) {
      setPublishOpen(false)
      const first = latestChecklist.errors[0]
      if (first) {
        setShowValidation(true)
        setErrorNotice({
          kind: 'validation',
          message: first.message,
          fieldIssues: latestChecklist.errors.map(error => ({
            field: error.field, code: error.code, message: error.message, target: error.target,
          })),
          firstTarget: first.target,
          refreshRecommended: false,
        })
        focusTarget(first.target)
      }
      return
    }
    const profileDraft = toRuntimeProfileDraft(values)
    if (!profileDraft) {
      setPublishOpen(false)
      return
    }
    setBusy('publish')
    setErrorNotice(undefined)
    setServerFieldIssues([])
    const profileId = await resolveRuntimeProfile(profileDraft, snapshot)
    if (!profileId) {
      setBusy(undefined)
      setPublishOpen(false)
      return
    }
    const draftInput = buildSaveDraftInput(identity, snapshot, profileId, deliverySpecItems(snapshot.deliverySpec))
    const draftOutcome = await commands.run(resources.saveDraft, { kind: 'saveDraft', input: draftInput })
    if (draftOutcome?.state === 'accepted' && draftOutcome.result && isDraftResult(draftOutcome.result)) {
      const saved = draftOutcome.result
      setIdentity({ agentId: saved.agent_id, draftId: saved.draft_id, revision: saved.revision })
      setBaseline(cloneEditorValues(snapshot))
      void invalidate()
      const publishOutcome = await commands.run(resources.publish, {
        kind: 'publishAgent',
        input: { draft_id: saved.draft_id, expected_revision: saved.revision },
      })
      setBusy(undefined)
      setPublishOpen(false)
      handleOutcome(publishOutcome, 'publish', resources.publish, snapshot)
      return
    }
    setBusy(undefined)
    setPublishOpen(false)
    handleOutcome(draftOutcome, 'save', resources.saveDraft, snapshot)
  }

  async function handleDiscard() {
    if (!identity.draftId || actionDisabled) return
    const snapshot = cloneEditorValues(values)
    setDiscardOpen(false)
    setBusy('discard')
    setUncertain(undefined)
    setErrorNotice(undefined)
    const outcome = await commands.run(resources.discard, {
      kind: 'discardDraft',
      input: { draft_id: identity.draftId, expected_revision: identity.revision },
    })
    setBusy(undefined)
    handleOutcome(outcome, 'discard', resources.discard, snapshot)
  }

  async function refreshFromConflict() {
    if (busy !== undefined) return
    if (!identity.agentId) {
      setErrorNotice(undefined)
      return
    }
    setBusy('refresh')
    try {
      const fresh = await client.getAgent({ agent_id: identity.agentId })
      setIdentity(conflictRefreshIdentity(fresh))
      setErrorNotice(undefined)
      setServerFieldIssues([])
      setUncertain(undefined)
      setSavedNotice(fresh.draft
        ? `已刷新服务器修订（草稿修订 ${fresh.draft.revision}），当前输入已保留，请重新保存或发布。`
        : `已刷新 Agent 修订 ${fresh.revision}，当前输入已保留，请重新保存或发布。`)
      void invalidate()
    } catch (error) {
      setErrorNotice(describeAgentError(error))
    } finally {
      setBusy(undefined)
    }
  }

  function requestBack() {
    if (busy !== undefined) return
    if (dirty && published === null) {
      setLeaveOpen(true)
      return
    }
    onBack()
  }

  function inlineError(field: string): string | undefined {
    const server = serverFieldIssues.find(issue => issue.field === field)
    if (server) return server.message
    if (!showValidation) return undefined
    return checklist.errors.find(issue => issue.field === field)?.message
  }

  function deliveryInlineError(): string | undefined {
    const server = serverFieldIssues.find(issue => issue.field.startsWith('delivery_spec'))
    if (server) return server.message
    if (!showValidation) return undefined
    return checklist.errors.find(issue => issue.field.startsWith('delivery_spec'))?.message
  }

  const actionReason = !canManage
    ? (accessLost ? '当前角色已失去 Agent 管理权限。' : AGENT_PERMISSION_REASON)
    : published !== null
      ? '已发布，如需继续修改请返回列表后重新编辑生成新草稿。'
      : busy !== undefined
        ? '正在处理，请稍候。'
        : undefined
  const selectedPolicy = runtimeOptions.model_policies.find(option => option.model_policy_version_id === values.modelPolicyVersionId)
  const missingToolIds = values.allowedTools.filter(toolId => !tools.some(tool => tool.tool_id === toolId))
  const toolEntries: Array<{
    tool_id: string
    name: string
    risk: 'low' | 'high' | undefined
    status: 'enabled' | 'disabled' | 'missing'
  }> = [
    ...tools.map(tool => ({
      tool_id: tool.tool_id, name: tool.name, risk: tool.risk_level as 'low' | 'high',
      status: tool.status === 'enabled' ? 'enabled' as const : 'disabled' as const,
    })),
    ...missingToolIds.map(toolId => ({
      tool_id: toolId, name: toolId, risk: undefined, status: 'missing' as const,
    })),
  ]
  const summaryEntries: AgentSummaryEntry[] = summarizeEditorValues(values, tools, runtimeOptions.model_policies)
  const nextVersionNo = nextPublishVersionNo(detail)
  const displayTargetLabel = resolveEditorTargetLabel(target, initialSeed.existingRelease)

  return (
    <div ref={containerRef} data-agent-editor className="mx-auto max-w-6xl space-y-4">
      <header className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1 space-y-1">
          <h2 className="text-lg font-semibold">{title}</h2>
          <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
            {displayTargetLabel && <span>{displayTargetLabel}</span>}
            {initialSeed.existingRelease && <AgentTag>当前版本 v{initialSeed.existingRelease.version_no}</AgentTag>}
            {identity.draftId && <AgentTag tone="warning">未发布草稿 · 修订 {identity.revision}</AgentTag>}
            {!identity.draftId && initialSeed.mode === 'edit' && <span>保存后将生成新草稿，不覆盖已发布版本</span>}
            {dirty && <AgentTag tone="warning">有未保存修改</AgentTag>}
            {target.kind === 'clone' && <span>配置来自内置预设，保存后创建新的 Agent 草稿</span>}
          </div>
        </div>
        <Button
          type="button"
          data-agent-editor-back
          disabled={busy !== undefined}
          aria-label="返回 Agent 列表"
          className="shrink-0 px-2 py-1 text-xs"
          onClick={requestBack}
        >
          返回列表
        </Button>
      </header>

      {!canManage && (
        <EditorMessage tone="warning">
          <p id="agent-editor-permission-reason">
            {accessLost
              ? '当前角色已失去 Agent 管理权限（需要 agents.manage），编辑与发布操作已禁用。'
              : `${AGENT_PERMISSION_REASON}保存、发布与停用操作已禁用。`}
          </p>
        </EditorMessage>
      )}
      {published && (
        <EditorMessage tone="success">
          <div className="space-y-2" role="status" data-agent-publish-success>
            <p className="font-medium">{publishSuccessNotice(published)}</p>
            <p>版本号：v{published.version_no}；已发布版本不可变，成员可在工作台选择该 Agent 新建任务。</p>
            <Button type="button" data-agent-back-to-list className="px-2 py-1 text-xs" onClick={onBack}>返回 Agent 列表</Button>
          </div>
        </EditorMessage>
      )}
      {savedNotice && (
        <EditorMessage tone="info">
          <p role="status" data-agent-draft-saved>{savedNotice}</p>
        </EditorMessage>
      )}
      {errorNotice && (
        <EditorMessage tone="danger">
          <div role="alert" data-agent-error className="space-y-1.5">
            <p className="wrap-anywhere">
              {errorNotice.message}
              {errorNotice.diagnosticId ? ` 诊断编号 ${errorNotice.diagnosticId}` : ''}
            </p>
            {errorNotice.fieldIssues.length > 0 && (
              <ul className="list-disc space-y-0.5 pl-4 wrap-anywhere">
                {errorNotice.fieldIssues.map((issue, index) => (
                  <li key={`${issue.field}-${issue.code}-${index}`}>{issue.message}</li>
                ))}
              </ul>
            )}
            {errorNotice.refreshRecommended && identity.agentId && (
              <Button
                type="button"
                data-agent-refresh-conflict
                disabled={busy !== undefined}
                className="px-2 py-1 text-xs"
                onClick={() => void refreshFromConflict()}
              >
                {busy === 'refresh' ? '正在刷新…' : '刷新配置并重试'}
              </Button>
            )}
          </div>
        </EditorMessage>
      )}
      {uncertain && (
        <EditorMessage tone="warning">
          <div role="alert" data-agent-uncertain className="flex flex-wrap items-center gap-2">
            <p className="min-w-0 flex-1 wrap-anywhere">请求结果待核对。{uncertain.message}</p>
            <Button type="button" className="shrink-0 px-2 py-1 text-xs" disabled={busy !== undefined} onClick={() => void handleReconcile()}>
              核对原请求
            </Button>
          </div>
        </EditorMessage>
      )}

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_19rem]">
        <form className="min-w-0 space-y-4" onSubmit={event => event.preventDefault()} aria-label="Agent 编辑表单">
          <section className="space-y-3 rounded-xl border border-border p-4" aria-label="基本信息">
            <h3 className="text-sm font-semibold">基本信息</h3>
            <label className="block space-y-1 text-xs">
              <span className="font-medium">名称</span>
              <input
                type="text"
                data-agent-field="name"
                value={values.name}
                maxLength={128}
                disabled={inputDisabled}
                aria-invalid={!!inlineError('name')}
                aria-describedby={inlineError('name') ? 'agent-name-error' : undefined}
                placeholder="例如：研究助手"
                className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5 text-sm focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-60"
                onChange={event => patchValues({ name: event.target.value })}
              />
              {inlineError('name') && <p id="agent-name-error" role="alert" className="text-red-600">{inlineError('name')}</p>}
            </label>
            <label className="block space-y-1 text-xs">
              <span className="font-medium">职责摘要</span>
              <textarea
                data-agent-field="responsibility"
                value={values.responsibility}
                rows={3}
                maxLength={4096}
                disabled={inputDisabled}
                aria-invalid={!!inlineError('responsibility')}
                aria-describedby={inlineError('responsibility') ? 'agent-responsibility-error' : undefined}
                placeholder="说明 Agent 负责什么、产出什么"
                className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5 text-sm focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-60"
                onChange={event => patchValues({ responsibility: event.target.value })}
              />
              {inlineError('responsibility') && (
                <p id="agent-responsibility-error" role="alert" className="text-red-600">{inlineError('responsibility')}</p>
              )}
            </label>
            <label className="block space-y-1 text-xs">
              <span className="font-medium">系统指令</span>
              <textarea
                data-agent-field="instructions"
                value={values.instructions}
                rows={8}
                maxLength={32768}
                disabled={inputDisabled}
                aria-invalid={!!inlineError('instructions')}
                aria-describedby={inlineError('instructions') ? 'agent-instructions-error' : undefined}
                placeholder="描述 Agent 执行任务时的系统指令与边界"
                className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5 text-sm focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-60"
                onChange={event => patchValues({ instructions: event.target.value })}
              />
              {inlineError('instructions') && (
                <p id="agent-instructions-error" role="alert" className="text-red-600">{inlineError('instructions')}</p>
              )}
            </label>
          </section>

          <section className="space-y-3 rounded-xl border border-border p-4" aria-label="运行配置">
            <h3 className="text-sm font-semibold">运行配置</h3>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block space-y-1 text-xs">
                <span className="font-medium">引擎</span>
                <select
                  data-agent-field="runtime"
                  value={values.runtime}
                  disabled={inputDisabled}
                  aria-invalid={!!inlineError('profile.runtime')}
                  className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5 text-sm focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-60"
                  onChange={event => patchValues({ runtime: event.target.value as 'pi' | 'codex' })}
                >
                  <option value="pi">Pi</option>
                  <option value="codex">Codex</option>
                </select>
              </label>
              <label className="block space-y-1 text-xs">
                <span className="font-medium">执行超时（秒）</span>
                <input
                  type="text"
                  inputMode="numeric"
                  data-agent-field="timeout"
                  value={values.timeoutSeconds}
                  maxLength={6}
                  disabled={inputDisabled}
                  aria-invalid={!!inlineError('profile.execution_timeout_ms')}
                  aria-describedby={inlineError('profile.execution_timeout_ms') ? 'agent-timeout-error' : undefined}
                  className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5 text-sm focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-60"
                  onChange={event => patchValues({ timeoutSeconds: event.target.value })}
                />
                {inlineError('profile.execution_timeout_ms') && (
                  <p id="agent-timeout-error" role="alert" className="text-red-600">{inlineError('profile.execution_timeout_ms')}</p>
                )}
              </label>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block space-y-1 text-xs">
                <span className="font-medium">模型引用</span>
                <select
                  data-agent-field="model-policy"
                  value={values.modelPolicyVersionId}
                  disabled={inputDisabled}
                  aria-invalid={!!inlineError('model_policy_version_id')}
                  aria-describedby={inlineError('model_policy_version_id') ? 'agent-model-policy-error' : undefined}
                  className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5 text-sm focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-60"
                  onChange={event => patchValues({ modelPolicyVersionId: event.target.value })}
                >
                  <option value="">请选择模型引用</option>
                  {values.modelPolicyVersionId !== '' && !runtimeOptions.model_policies.some(
                    option => option.model_policy_version_id === values.modelPolicyVersionId,
                  ) && (
                    <option value={values.modelPolicyVersionId}>{values.modelPolicyVersionId}（不可用）</option>
                  )}
                  {runtimeOptions.model_policies.map(option => (
                    <option
                      key={option.model_policy_version_id}
                      value={option.model_policy_version_id}
                      disabled={option.status === 'disabled' && option.model_policy_version_id !== values.modelPolicyVersionId}
                    >
                      {modelPolicyOptionLabel(option)}
                    </option>
                  ))}
                </select>
                {selectedPolicy && (
                  <p className="text-muted-foreground wrap-anywhere">
                    候选模型：{selectedPolicy.candidates.map(candidate => candidate.selection.route).join('、')}
                  </p>
                )}
                {inlineError('model_policy_version_id') && (
                  <p id="agent-model-policy-error" role="alert" className="text-red-600">{inlineError('model_policy_version_id')}</p>
                )}
              </label>
              <label className="block space-y-1 text-xs">
                <span className="font-medium">审批模式</span>
                <select
                  data-agent-field="approval-mode"
                  value={values.approvalMode}
                  disabled={inputDisabled}
                  aria-invalid={!!inlineError('profile.approval_mode')}
                  aria-describedby={inlineError('profile.approval_mode') ? 'agent-approval-error' : undefined}
                  className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5 text-sm focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-60"
                  onChange={event => patchValues({ approvalMode: event.target.value as 'none' | 'required' })}
                >
                  <option value="required">{approvalModeLabels.required}</option>
                  <option value="none">{approvalModeLabels.none}</option>
                </select>
                {inlineError('profile.approval_mode') && (
                  <p id="agent-approval-error" role="alert" className="text-red-600">{inlineError('profile.approval_mode')}</p>
                )}
              </label>
            </div>
            <div className="space-y-1 text-xs">
              <span className="font-medium">网络策略</span>
              <div
                tabIndex={-1}
                data-agent-field="network"
                className="rounded-lg border border-border bg-muted px-2.5 py-1.5 text-sm focus-visible:outline-2 focus-visible:outline-primary"
              >
                {networkPolicyLabels.gateway_only}（固定）
              </div>
              {inlineError('profile.network') && (
                <p role="alert" className="text-red-600">{inlineError('profile.network')}</p>
              )}
            </div>
            <div className="space-y-1.5 text-xs">
              <span className="font-medium">允许工具（仅可绑定已登记且启用的工具）</span>
              <div
                tabIndex={-1}
                data-agent-field="allowed-tools"
                aria-label="允许工具"
                className="space-y-1.5 rounded-lg border border-border p-2.5 focus-visible:outline-2 focus-visible:outline-primary"
              >
                {toolEntries.length === 0 && <p className="text-muted-foreground">工具目录为空。</p>}
                {toolEntries.map(entry => {
                  const checked = values.allowedTools.includes(entry.tool_id)
                  const disabled = inputDisabled || (entry.status !== 'enabled' && !checked)
                  return (
                    <label key={entry.tool_id} className="flex items-start gap-2 rounded-md px-1 py-0.5">
                      <input
                        type="checkbox"
                        data-agent-tool={entry.tool_id}
                        checked={checked}
                        disabled={disabled}
                        className="mt-0.5 shrink-0"
                        onChange={() => patchValues({ allowedTools: toggleToolSelection(values.allowedTools, entry.tool_id) })}
                      />
                      <span className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
                        <span className="font-medium">{entry.name}</span>
                        <code className="text-[11px] text-muted-foreground">{entry.tool_id}</code>
                        {entry.risk === 'high' && <AgentTag tone="danger">高风险</AgentTag>}
                        {entry.status === 'disabled' && <AgentTag tone="warning">已停用</AgentTag>}
                        {entry.status === 'missing' && <AgentTag tone="danger">未登记</AgentTag>}
                      </span>
                    </label>
                  )
                })}
              </div>
              {inlineError('profile.allowed_tools') && (
                <p role="alert" className="text-red-600">{inlineError('profile.allowed_tools')}</p>
              )}
            </div>
          </section>

          <section className="space-y-2 rounded-xl border border-border p-4" aria-label="交付清单">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold">交付清单</h3>
              <Button
                type="button"
                data-delivery-add
                disabled={inputDisabled || values.deliverySpec.length >= 32}
                className="px-2 py-1 text-xs"
                onClick={() => editValues({ ...values, deliverySpec: addDeliveryRow(values.deliverySpec) })}
              >
                <Plus size={14} aria-hidden />添加交付项
              </Button>
            </div>
            <div className="overflow-auto rounded-lg border border-border">
              <table className="w-full min-w-[30rem] text-left text-xs">
                <thead className="bg-muted text-muted-foreground">
                  <tr>
                    <th scope="col" className="px-2 py-1.5 font-medium">key</th>
                    <th scope="col" className="px-2 py-1.5 font-medium">文件名</th>
                    <th scope="col" className="px-2 py-1.5 font-medium">必交</th>
                    <th scope="col" className="px-2 py-1.5 font-medium">操作</th>
                  </tr>
                </thead>
                <tbody>
                  {values.deliverySpec.length === 0 && (
                    <tr>
                      <td colSpan={4} className="px-2 py-3 text-muted-foreground">尚未配置交付项。发布前至少需要一项必交交付物。</td>
                    </tr>
                  )}
                  {values.deliverySpec.map((row, index) => {
                    const keyError = inlineError(`delivery_spec.${index}.key`)
                    const nameError = inlineError(`delivery_spec.${index}.name`)
                    return (
                      <tr key={index} data-delivery-row={index} className="border-t border-border">
                        <td className="px-2 py-1.5 align-top">
                          <input
                            type="text"
                            aria-label={`第 ${index + 1} 项交付 key`}
                            data-agent-field={`delivery-key-${index}`}
                            value={row.key}
                            maxLength={32}
                            disabled={inputDisabled}
                            aria-invalid={!!keyError}
                            placeholder="result"
                            className="w-full rounded-md border border-border bg-background px-2 py-1 text-xs focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-60"
                            onChange={event => editValues({
                              ...values,
                              deliverySpec: updateDeliveryRow(values.deliverySpec, index, { key: event.target.value }),
                            })}
                          />
                          {keyError && <p role="alert" className="mt-1 text-red-600">{keyError}</p>}
                        </td>
                        <td className="px-2 py-1.5 align-top">
                          <input
                            type="text"
                            aria-label={`第 ${index + 1} 项交付文件名`}
                            data-agent-field={`delivery-name-${index}`}
                            value={row.name}
                            maxLength={128}
                            disabled={inputDisabled}
                            aria-invalid={!!nameError}
                            placeholder="result.md"
                            className="w-full rounded-md border border-border bg-background px-2 py-1 text-xs focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-60"
                            onChange={event => editValues({
                              ...values,
                              deliverySpec: updateDeliveryRow(values.deliverySpec, index, { name: event.target.value }),
                            })}
                          />
                          {nameError && <p role="alert" className="mt-1 text-red-600">{nameError}</p>}
                        </td>
                        <td className="px-2 py-1.5 align-top">
                          <input
                            type="checkbox"
                            aria-label={`第 ${index + 1} 项为必交`}
                            data-agent-field={`delivery-required-${index}`}
                            checked={row.required}
                            disabled={inputDisabled}
                            onChange={event => editValues({
                              ...values,
                              deliverySpec: updateDeliveryRow(values.deliverySpec, index, { required: event.target.checked }),
                            })}
                          />
                        </td>
                        <td className="px-2 py-1.5 align-top">
                          <Button
                            type="button"
                            aria-label={`移除交付项 ${index + 1}`}
                            title="移除交付项"
                            disabled={inputDisabled}
                            className="px-2 py-1 text-xs"
                            onClick={() => editValues({ ...values, deliverySpec: removeDeliveryRow(values.deliverySpec, index) })}
                          >
                            <Trash2 size={14} aria-hidden />
                          </Button>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
            {deliveryInlineError() && <p role="alert" className="text-xs text-red-600">{deliveryInlineError()}</p>}
            <p className="text-xs text-muted-foreground">
              交付清单声明 key、文件名与是否必交；格式与大小限制由平台交付校验统一约束，当前版本的 Agent 配置不单独保存这两项。
            </p>
          </section>

          <footer className="flex flex-wrap items-center gap-2 border-t border-border pt-3">
            <Button
              type="button"
              data-agent-save-draft
              disabled={actionDisabled}
              title={actionReason}
              aria-describedby={!canManage ? 'agent-editor-permission-reason' : undefined}
              onClick={() => void handleSave()}
            >
              {busy === 'save' ? '正在保存…' : '保存草稿'}
            </Button>
            <Button
              type="button"
              data-agent-publish
              disabled={actionDisabled}
              title={actionReason}
              aria-describedby={!canManage ? 'agent-editor-permission-reason' : undefined}
              className="border-primary bg-primary text-primary-foreground hover:bg-primary-hover"
              onClick={requestPublish}
            >
              {busy === 'publish' ? '正在发布…' : `发布 v${nextVersionNo}`}
            </Button>
            {initialSeed.canDiscardExistingDraft && identity.draftId && (
              <Button
                type="button"
                data-agent-discard
                disabled={actionDisabled}
                title={actionReason}
                className="text-red-700"
                onClick={() => setDiscardOpen(true)}
              >
                {busy === 'discard' ? '正在丢弃…' : '丢弃草稿'}
              </Button>
            )}
            {busy !== undefined && <span role="status" className="text-xs text-muted-foreground">正在联系本机平台…</span>}
          </footer>
        </form>

        <aside
          data-agent-publish-checklist
          aria-label="发布检查"
          className="space-y-3 self-start rounded-xl border border-border p-3 text-xs lg:sticky lg:top-0"
        >
          <header className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold">发布检查</h3>
            <span className={checklist.ready ? 'text-emerald-700' : 'text-red-700'}>
              {checklist.ready ? (checklist.warnings.length > 0 ? '可发布 · 有警告' : '可发布') : `${checklist.errors.length} 项待修正`}
            </span>
          </header>
          {checklist.issues.length === 0 && (
            <p role="status" className="rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-2 text-emerald-700">
              配置完整，可以发布。
            </p>
          )}
          {checklist.errors.length > 0 && (
            <section aria-label="缺项与错误" className="space-y-1">
              <h4 className="font-medium text-red-700">缺项 / 错误</h4>
              <ul className="space-y-1">
                {checklist.errors.map((issue, index) => (
                  <li key={`${issue.field}-${issue.code}-${index}`} data-checklist-error>
                    <button
                      type="button"
                      className="w-full text-left text-red-700 wrap-anywhere hover:underline focus-visible:outline-2 focus-visible:outline-primary"
                      onClick={() => focusTarget(issue.target)}
                    >
                      {issue.message}
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {checklist.warnings.length > 0 && (
            <section aria-label="警告" className="space-y-1">
              <h4 className="font-medium text-amber-800">警告</h4>
              <ul className="space-y-1">
                {checklist.warnings.map((issue, index) => (
                  <li key={`${issue.field}-${issue.code}-${index}`} data-checklist-warning>
                    <button
                      type="button"
                      className="w-full text-left text-amber-800 wrap-anywhere hover:underline focus-visible:outline-2 focus-visible:outline-primary"
                      onClick={() => focusTarget(issue.target)}
                    >
                      {issue.message}
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}
          <p className="border-t border-border pt-2 text-muted-foreground">
            发布后生成不可变版本，不覆盖已发布版本；草稿允许未完成配置，发布前需补全全部缺项。
          </p>
        </aside>
      </div>

      {publishOpen && (
        <PublishDialog
          agentLabel={displayLabel}
          versionNo={nextVersionNo}
          entries={summaryEntries}
          busy={busy === 'publish'}
          onConfirm={() => void handlePublishConfirm()}
          onCancel={() => { if (busy !== 'publish') setPublishOpen(false) }}
        />
      )}

      {leaveOpen && (
        <Modal labelId={leaveTitleId} className="workspace-editor max-w-md" onClose={() => setLeaveOpen(false)}>
          <div className="space-y-3 text-sm" data-agent-leave-confirm>
            <h2 id={leaveTitleId} className="text-base font-semibold">放弃未保存修改？</h2>
            <p className="text-xs text-muted-foreground">存在未保存修改，离开后这些修改将丢失。</p>
            <div className="flex flex-wrap justify-end gap-2">
              <Button type="button" data-initial-focus onClick={() => setLeaveOpen(false)}>留下继续编辑</Button>
              <Button
                type="button"
                data-leave-confirm
                className="border-red-600 bg-red-600 text-white hover:bg-red-700"
                onClick={() => { setLeaveOpen(false); onBack() }}
              >
                放弃修改并离开
              </Button>
            </div>
          </div>
        </Modal>
      )}

      {discardOpen && (
        <Modal labelId={discardTitleId} className="workspace-editor max-w-md" onClose={() => setDiscardOpen(false)}>
          <div className="space-y-3 text-sm" data-agent-discard-confirm>
            <h2 id={discardTitleId} className="text-base font-semibold">丢弃草稿？</h2>
            <p className="text-xs text-muted-foreground wrap-anywhere">
              丢弃「{displayLabel}」的未发布草稿？已发布版本不受影响，草稿中的未保存修改也会丢失。
            </p>
            <div className="flex flex-wrap justify-end gap-2">
              <Button type="button" data-initial-focus onClick={() => setDiscardOpen(false)}>取消</Button>
              <Button
                type="button"
                data-discard-confirm
                disabled={busy === 'discard'}
                className="border-red-600 bg-red-600 text-white hover:bg-red-700"
                onClick={() => void handleDiscard()}
              >
                {busy === 'discard' ? '正在丢弃…' : '丢弃草稿'}
              </Button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  )
}

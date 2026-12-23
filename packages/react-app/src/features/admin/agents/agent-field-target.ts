// Maps backend field paths and checklist targets to form controls so publish failures can focus the first
// invalid field without the editor knowing the server's error vocabulary.

export type AgentTextField =
  | 'name'
  | 'responsibility'
  | 'instructions'
  | 'runtime'
  | 'model-policy'
  | 'timeout'
  | 'approval-mode'
  | 'network'
  | 'allowed-tools'
  | 'delivery-spec'
  | 'form'

export type AgentFieldTarget =
  | { readonly kind: 'field'; readonly field: AgentTextField }
  | { readonly kind: 'delivery-key'; readonly row: number }
  | { readonly kind: 'delivery-name'; readonly row: number }
  | { readonly kind: 'delivery-required'; readonly row: number }

export interface PlannedFieldError {
  readonly field: string
  readonly code: string
  readonly target: AgentFieldTarget
}

function fieldTarget(field: AgentTextField): AgentFieldTarget {
  return { kind: 'field', field }
}

function rowTarget(kind: 'delivery-key' | 'delivery-name' | 'delivery-required', row: number): AgentFieldTarget {
  return { kind, row }
}

// Unknown new nested profile fields fall back to the runtime section instead of losing the focus target.
export function focusTargetForField(field: string): AgentFieldTarget {
  const normalized = field.trim()
  if (normalized === 'name' || normalized === 'responsibility' || normalized === 'instructions') {
    return fieldTarget(normalized)
  }
  if (normalized === 'profile.runtime') return fieldTarget('runtime')
  if (normalized === 'profile.execution_timeout_ms') return fieldTarget('timeout')
  if (normalized === 'profile.approval_mode') return fieldTarget('approval-mode')
  if (normalized === 'profile.network') return fieldTarget('network')
  if (normalized === 'profile.allowed_tools' || normalized.startsWith('profile.allowed_tools.')) {
    return fieldTarget('allowed-tools')
  }
  if (normalized === 'profile_version_id' || normalized === 'profile' || normalized.startsWith('profile.')) {
    return fieldTarget('runtime')
  }
  if (normalized === 'model_policy_version_id' || normalized === 'model_policy' || normalized.startsWith('model_policy.')) {
    return fieldTarget('model-policy')
  }
  if (normalized === 'delivery_spec') return fieldTarget('delivery-spec')
  const delivery = /^delivery_spec\.(\d+)(?:\.(.+))?$/.exec(normalized)
  if (delivery) {
    const row = Number(delivery[1])
    const leaf = delivery[2]
    if (leaf === 'name') return rowTarget('delivery-name', row)
    if (leaf === 'required') return rowTarget('delivery-required', row)
    return rowTarget('delivery-key', row)
  }
  if (normalized === 'runtime') return fieldTarget('runtime')
  if (normalized === 'network') return fieldTarget('network')
  if (normalized === 'timeout' || normalized === 'execution_timeout_ms') return fieldTarget('timeout')
  if (normalized === 'approval_mode') return fieldTarget('approval-mode')
  if (normalized === 'allowed_tools') return fieldTarget('allowed-tools')
  if (normalized === 'model_policy') return fieldTarget('model-policy')
  return fieldTarget('form')
}

export function agentFieldSelector(target: AgentFieldTarget): string {
  if (target.kind === 'delivery-key') return `[data-agent-field="delivery-key-${target.row}"]`
  if (target.kind === 'delivery-name') return `[data-agent-field="delivery-name-${target.row}"]`
  if (target.kind === 'delivery-required') return `[data-agent-field="delivery-required-${target.row}"]`
  return `[data-agent-field="${target.field}"]`
}

// Focuses a rendered control inside the editor; returns false when the field is not mounted.
export function focusAgentField(root: ParentNode | null | undefined, target: AgentFieldTarget): boolean {
  const element = root?.querySelector<HTMLElement>(agentFieldSelector(target))
  if (!element) return false
  element.focus()
  return true
}

export function planFieldErrors(
  errors: readonly { readonly field: string; readonly code: string }[] | undefined,
): PlannedFieldError[] {
  return (errors ?? []).map(error => ({
    field: error.field,
    code: error.code,
    target: focusTargetForField(error.field),
  }))
}

export function firstFieldError(
  errors: readonly PlannedFieldError[],
): PlannedFieldError | undefined {
  return errors[0]
}

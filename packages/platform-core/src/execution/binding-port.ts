// Domain port for pinned-binding verification. The application layer implements it with the model catalog;
// the scheduler decides queue cooldown from the returned outcome instead of inspecting application error types.
import type { RuntimeKind } from '@mofang/contracts/internal'
import type { QueueWait } from '@mofang/contracts/public'
import type { LocalTransaction } from '../dependencies.js'
import type { LocalSession } from '../identity/local-identity.js'

export interface PinnedBinding {
  agent_id: string
  agent_version_id: string
  model_binding_id: string
  runtime: RuntimeKind
  runtime_profile_id: string
  model_policy_id: string
  provider: string
  model: string
  route: string
}

export interface StartBinding {
  resolved: PinnedBinding
  profile: { execution_timeout_ms: number }
  toolPolicy?: { tools?: readonly { rules?: { kind?: string } }[] }
}

export type BindingCheck<Verified> =
  | { ok: true; value: Verified }
  | { ok: false; error: unknown; wait?: QueueWait }

export type BindingProbe<Verified> =
  | { ok: true; verify(tx: LocalTransaction): BindingCheck<Verified> }
  | { ok: false; error: unknown; wait?: QueueWait }

export interface PinnedBindingProbe<Verified = StartBinding> {
  preparePinnedBinding(session: LocalSession, pinned: PinnedBinding): Promise<BindingProbe<Verified>>
}

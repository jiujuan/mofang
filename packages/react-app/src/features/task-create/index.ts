// Public entry of the task-create feature: composer UI, submission hook and draft intent helpers.
export { TaskComposer } from './task-composer.js'
export { useTaskSubmission } from './use-task-submission.js'
export { AgentPicker, agentName } from './agent-picker.js'
export { AttachmentList } from './attachment-list.js'
export { ComposerAddMenu } from './composer-add-menu.js'
export { useAttachmentField } from './use-attachment-field.js'
export type { AgentRunState } from './model-catalog.js'
export {
  appendComposerLine, clearRejectedModel, clearSentContinueDraft, clearSentDraft, describeAccess, describeAgentLimits,
  emptyContinueDraft, emptyDraft, prepareContinuation, prepareSubmission, runtimeLabel, shouldSendOnEnter,
} from './task-intent.js'
export type { ContinueDraft, TaskDraft } from './task-intent.js'

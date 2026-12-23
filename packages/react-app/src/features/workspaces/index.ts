// Public entry of the workspaces feature: sidebar, editor, directory settings, canvas, hook and list item type.
export { WorkspaceEditor, type WorkspaceEdit } from './workspace-editor.js'
export { WorkspaceArchiveDialog, type WorkspaceArchiveAction, type WorkspaceArchiveTarget } from './workspace-archive-dialog.js'
export { WorkspaceDirectorySettings } from './workspace-directory-settings.js'
export { WorkspaceSidebar } from './workspace-sidebar.js'
export { TaskCanvas } from './task-canvas.js'
export { useWorkspaces, type WorkspaceListItem } from './use-workspaces.js'
export { suggestWorkspaceName } from './workspace-name.js'

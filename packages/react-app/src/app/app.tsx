import { useRef, useState } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { PlatformClient } from '@mofang/client'
import { WorkbenchLayout } from '../layouts/workbench-layout.js'
import { ExecutionContext, TaskCanvas, TaskDraft } from '../features/workbench/task-canvas.js'
import { useWorkspaces } from '../features/workspaces/use-workspaces.js'
import { WorkspaceEditor } from '../features/workspaces/workspace-editor.js'
import type { WorkspaceEdit } from '../features/workspaces/workspace-editor.js'
import { WorkspaceSidebar } from '../features/workspaces/workspace-sidebar.js'
import { useWorkbenchStatus, WorkbenchStatus } from './workbench-status.js'

interface AppProps { client: PlatformClient }

export function App({ client }: AppProps) {
  const [queries] = useState(() => new QueryClient())
  return (
    <QueryClientProvider client={queries}>
      <Workbench client={client} />
    </QueryClientProvider>
  )
}

function Workbench({ client }: AppProps) {
  const status = useWorkbenchStatus(client)
  const spaces = useWorkspaces(client, status.localReady)
  const [editor, setEditor] = useState<WorkspaceEdit | null>(null)
  const [workspaceDrawer, setWorkspaceDrawer] = useState(false)
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const input = useRef<HTMLTextAreaElement>(null)
  const workspace = status.localReady && !spaces.query.isError ? spaces.selected : undefined
  const workspaceId = workspace?.workspace_id
  const ready = status.localReady && spaces.query.isSuccess
  const retry = () => void (status.localReady ? spaces.query.refetch() : status.connection.refetch())

  function focusDraft() {
    setWorkspaceDrawer(false)
    requestAnimationFrame(() => input.current?.focus())
  }

  return (
    <>
      <WorkbenchLayout
        ready={ready}
        workspace={workspace}
        workspaceDrawer={workspaceDrawer}
        onWorkspaceDrawer={setWorkspaceDrawer}
        onCreateWorkspace={ready ? () => setEditor({ kind: 'create' }) : undefined}
        sidebar={
          <WorkspaceSidebar
            workspaces={ready ? spaces.query.data ?? [] : undefined}
            refreshing={spaces.query.isFetching}
            selected={workspace}
            onSelect={id => {
              spaces.select(id)
              setWorkspaceDrawer(false)
            }}
            onRename={item => setEditor({ kind: 'rename', workspace: item })}
            onNewTask={focusDraft}
          />
        }
        status={<WorkbenchStatus status={status} workspaces={spaces.query} onRetry={retry} />}
        composer={
          <TaskDraft
            inputRef={input}
            enabled={!!workspace}
            value={workspaceId ? drafts[workspaceId] ?? '' : ''}
            onChange={value => {
              if (workspaceId) setDrafts(previous => ({ ...previous, [workspaceId]: value }))
            }}
          />
        }
        context={<ExecutionContext workspace={workspace} />}
      >
        {ready && <TaskCanvas workspace={workspace} onCreate={() => setEditor({ kind: 'create' })} onNewTask={() => input.current?.focus()} />}
      </WorkbenchLayout>
      {editor && (
        <WorkspaceEditor
          edit={editor}
          client={client}
          refresh={spaces.refresh}
          onClose={() => setEditor(null)}
          onSaved={async (saved, created) => {
            await spaces.accept(saved, created)
            setEditor(null)
            if (created) setWorkspaceDrawer(false)
          }}
        />
      )}
    </>
  )
}

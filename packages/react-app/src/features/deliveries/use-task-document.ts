import { useQuery } from '@tanstack/react-query'
import type { HostFiles, PlatformClient } from '@mofang/client'
import { deliveryKey } from '../task-detail/use-tasks.js'
import { markdownArtifactOf } from './markdown-artifact.js'

export { markdownArtifactOf, type MarkdownArtifact } from './markdown-artifact.js'

export const artifactPreviewKey = (id: string | undefined) => ['artifacts', 'preview', id] as const

export function useTaskDeliveries(client: PlatformClient, taskId: string | undefined, enabled = true) {
  return useQuery({
    queryKey: deliveryKey(taskId),
    enabled: enabled && !!taskId,
    retry: false,
    queryFn: () => {
      if (!taskId) throw new Error('Missing task')
      return client.listDeliveries({ task_id: taskId })
    },
  })
}

// Shares the verified Markdown document and its preview between the middle answer and the right panel.
export function useTaskDocument(client: PlatformClient, files: HostFiles, taskId: string | undefined, enabled = true) {
  const deliveries = useTaskDeliveries(client, taskId, enabled)
  const markdown = markdownArtifactOf(deliveries.data)
  const artifactId = markdown?.artifact.artifact_id
  const preview = useQuery({
    queryKey: artifactPreviewKey(artifactId),
    enabled: enabled && !!artifactId,
    retry: false,
    queryFn: () => {
      if (!artifactId) throw new Error('Missing artifact')
      return files.previewArtifact({ artifact_id: artifactId })
    },
  })
  return { deliveries, markdown, preview }
}

export type TaskDocument = ReturnType<typeof useTaskDocument>

import { useQuery } from '@tanstack/react-query'
import { queryKeys } from '../../state/query-keys.js'
import { useHostFiles, usePlatformClient } from '../../state/platform-context.js'
import { markdownArtifactOf } from './markdown-artifact.js'

export { markdownArtifactOf, type MarkdownArtifact } from './markdown-artifact.js'

export const artifactPreviewKey = queryKeys.artifacts.preview

export function useTaskDeliveries(taskId: string | undefined, enabled = true) {
  const client = usePlatformClient()
  return useQuery({
    queryKey: queryKeys.deliveries.list(taskId),
    enabled: enabled && !!taskId,
    retry: false,
    queryFn: () => {
      if (!taskId) throw new Error('Missing task')
      return client.listDeliveries({ task_id: taskId })
    },
  })
}

// Shares the verified Markdown document and its preview between the middle answer and the right panel.
export function useTaskDocument(taskId: string | undefined, enabled = true) {
  const files = useHostFiles()
  const deliveries = useTaskDeliveries(taskId, enabled)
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

// Task document hooks: share the verified Markdown artifact and preview between the middle answer and right panel,
// and drop restricted preview bodies once the grant or artifact access is revoked.
import { useEffect } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { parseApiError } from '../../lib/command-error.js'
import { queryKeys } from '../../state/query-keys.js'
import { useHostFiles, usePlatformClient } from '../../state/platform-context.js'
import { markdownArtifactOf } from './markdown-artifact.js'

export { markdownArtifactOf, type MarkdownArtifact } from './markdown-artifact.js'

export const artifactPreviewKey = queryKeys.artifacts.preview

const revokedCodes = ['ARTIFACT_UNAVAILABLE', 'ACCESS_DENIED', 'RESOURCE_NOT_FOUND', 'SESSION_EXPIRED', 'ARTIFACT_TICKET_INVALID']

function isRevokedError(error: unknown) {
  const code = parseApiError(error)?.code
  return !!code && revokedCodes.includes(code)
}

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
  const queries = useQueryClient()
  const deliveries = useTaskDeliveries(taskId, enabled)
  const markdown = markdownArtifactOf(deliveries.data)
  const artifactId = markdown?.artifact.artifact_id
  const deliveriesRevoked = isRevokedError(deliveries.error)
  // A revoked delivery grant stops the automatic preview request instead of retrying it.
  const preview = useQuery({
    queryKey: artifactPreviewKey(artifactId),
    enabled: enabled && !!artifactId && !deliveriesRevoked,
    retry: false,
    queryFn: () => {
      if (!artifactId) throw new Error('Missing artifact')
      return files.previewArtifact({ artifact_id: artifactId })
    },
  })
  const revoked = deliveriesRevoked || isRevokedError(preview.error)

  useEffect(() => {
    if (!revoked) return
    queries.removeQueries({ queryKey: queryKeys.artifacts.previewPrefix })
  }, [revoked, queries])

  if (!revoked) return { deliveries, markdown, preview }
  return { deliveries, markdown: undefined, preview: { ...preview, data: undefined } }
}

export type TaskDocument = ReturnType<typeof useTaskDocument>

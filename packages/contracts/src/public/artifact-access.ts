// Public artifact access contracts: opaque references, bounded previews and download results.
import { z } from 'zod/v4'
import { stableIdSchema } from '../shared/fields.js'
import { artifactSchema } from './deliveries.js'

export const artifactReferenceSchema = z.strictObject({ artifact_id: stableIdSchema })

export const artifactPreviewKindSchema = z.enum(['markdown', 'text', 'json', 'csv', 'tsv'])
export type ArtifactPreviewKind = z.output<typeof artifactPreviewKindSchema>

// Preview caps keep untrusted content bounded; over-limit safe artifacts are truncated and flagged.
export const artifactPreviewLimits = { maxBytes: 256 * 1024, maxLines: 2_000 } as const
export const artifactPreviewLimitSchema = z.object({
  max_bytes: z.int().positive(),
  max_lines: z.int().positive(),
})

export const artifactPreviewSchema = artifactSchema.pick({ name: true, size_bytes: true }).extend({
  kind: artifactPreviewKindSchema,
  text: z.string().min(1).max(1024 * 1024),
  limits: artifactPreviewLimitSchema,
  // Present only when the host cut the preview to the byte or line cap.
  truncated: z.boolean().optional(),
})

export const artifactPreviewKinds: readonly {
  kind: ArtifactPreviewKind
  mediaType: string
  extension: string
}[] = [
  { kind: 'markdown', mediaType: 'text/markdown', extension: '.md' },
  { kind: 'text', mediaType: 'text/plain', extension: '.txt' },
  { kind: 'text', mediaType: 'text/plain', extension: '.log' },
  { kind: 'text', mediaType: 'text/plain', extension: '.text' },
  { kind: 'json', mediaType: 'application/json', extension: '.json' },
  { kind: 'csv', mediaType: 'text/csv', extension: '.csv' },
  { kind: 'tsv', mediaType: 'text/tab-separated-values', extension: '.tsv' },
]

// Both the file extension and the stored media type must agree before content probing runs.
export function artifactPreviewKindFor(name: string, mediaType: string): ArtifactPreviewKind | undefined {
  const lower = name.toLowerCase()
  return artifactPreviewKinds.find(entry => lower.endsWith(entry.extension) && entry.mediaType === mediaType)?.kind
}

export const artifactSaveResultSchema = z.object({ status: z.enum(['saved', 'cancelled', 'started']) })

export type ArtifactReference = z.output<typeof artifactReferenceSchema>
export type ArtifactPreview = z.output<typeof artifactPreviewSchema>
export type ArtifactSaveResult = z.output<typeof artifactSaveResultSchema>

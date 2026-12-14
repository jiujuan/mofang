import { z } from 'zod/v4'
import { stableIdSchema } from '../shared/fields.js'
import { artifactSchema } from './deliveries.js'

export const artifactReferenceSchema = z.strictObject({ artifact_id: stableIdSchema })
export const artifactPreviewSchema = artifactSchema.pick({ name: true, size_bytes: true }).extend({
  text: z.string().min(1).max(1024 * 1024),
})
export const artifactSaveResultSchema = z.object({ status: z.enum(['saved', 'cancelled', 'started']) })

export type ArtifactReference = z.output<typeof artifactReferenceSchema>
export type ArtifactPreview = z.output<typeof artifactPreviewSchema>
export type ArtifactSaveResult = z.output<typeof artifactSaveResultSchema>

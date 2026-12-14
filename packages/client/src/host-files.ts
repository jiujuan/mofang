import type { ArtifactPreview, ArtifactReference, ArtifactSaveResult } from '@mofang/contracts/public'

export interface HostFiles {
  previewArtifact(input: ArtifactReference): Promise<ArtifactPreview>
  copyArtifact(input: ArtifactReference): Promise<{ name: string }>
  saveArtifactAs(input: ArtifactReference): Promise<ArtifactSaveResult>
}

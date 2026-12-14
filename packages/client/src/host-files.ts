import type { ArtifactPreview, ArtifactReference, ArtifactSaveResult } from '@mofang/contracts/public'

export interface HostFiles {
  previewArtifact(input: ArtifactReference): Promise<ArtifactPreview>
  saveArtifactAs(input: ArtifactReference): Promise<ArtifactSaveResult>
}

import type { ArtifactPreview, ArtifactReference, ArtifactSaveResult, InputRef } from '@mofang/contracts/public'

export interface HostFiles {
  chooseAndUpload(workspaceId: string): Promise<readonly InputRef[]>
  previewArtifact(input: ArtifactReference): Promise<ArtifactPreview>
  copyArtifact(input: ArtifactReference): Promise<{ name: string }>
  copyText(text: string): Promise<void>
  saveArtifactAs(input: ArtifactReference): Promise<ArtifactSaveResult>
}

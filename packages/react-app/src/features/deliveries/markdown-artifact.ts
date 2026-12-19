import { artifactPreviewKindFor, type DeliveryList } from '@mofang/contracts/public'

export type MarkdownArtifact = {
  artifact: DeliveryList['items'][number]['artifacts'][number]
  item: DeliveryList['items'][number]
}

// A task may expose several deliveries; only a verified, available Markdown file becomes a document card.
export function markdownArtifactOf(deliveries: DeliveryList | undefined): MarkdownArtifact | undefined {
  for (const item of deliveries?.items ?? []) {
    if (item.status !== 'verified') continue
    const artifact = item.artifacts.find(entry => entry.availability === 'available' &&
      artifactPreviewKindFor(entry.name, entry.media_type) === 'markdown')
    if (artifact) return { artifact, item }
  }
}

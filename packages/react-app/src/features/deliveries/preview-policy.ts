// Client-side preview hints and labels; the host re-checks every preview request on its own.
import { artifactPreviewKindFor, artifactPreviewLimits, type ArtifactPreview } from '@mofang/contracts/public'

const kindLabels: Record<ArtifactPreview['kind'], string> = {
  markdown: 'Markdown 文档', text: '纯文本', json: 'JSON', csv: 'CSV 文本', tsv: 'TSV 文本',
}

export function previewKindLabel(kind: ArtifactPreview['kind']) {
  return kindLabels[kind]
}

export interface PreviewGateSource {
  name: string
  media_type: string
  size_bytes: number
}

export type PreviewGate = { enabled: true } | { enabled: false; reason: string }

export function previewGateFor(artifact: PreviewGateSource): PreviewGate {
  if (!artifactPreviewKindFor(artifact.name, artifact.media_type)) {
    return { enabled: false, reason: '仅支持另存下载' }
  }
  if (artifact.size_bytes > artifactPreviewLimits.maxBytes) {
    return { enabled: false, reason: '超出预览上限，请另存下载' }
  }
  return { enabled: true }
}

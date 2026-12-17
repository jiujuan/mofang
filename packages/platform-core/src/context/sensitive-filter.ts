// CT-004: credential-like tokens and host paths never belong in model-visible context or snapshots.
// The filter is intentionally conservative: it redacts synthetic test markers as well as common shapes.
const credentialPatterns = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/i,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{4,}/i,
  /\b(?:sk|pk|rk|ghp|gho|ghu|ghs|ghr|AKIA|ASIA|xox[baprs])[-_A-Za-z0-9]{8,}\b/,
  /\b(?:api[_-]?key|access[_-]?token|refresh[_-]?token|secret|password|passwd|authorization|cookie)\s*[:=]\s*["']?[^\s"',;]{4,}["']?/i,
  /\/\/[^/\s:@]+:[^/\s@]+@[^\s]+/,
]

const hostPathPatterns = [
  /(^|[\s"'`(=])\/(?:Users|home|tmp|var|etc|opt|private|root|mnt|Volumes|workspace)\/[^\s"'`)]+/g,
  /(^|[\s"'`(=])[A-Za-z]:\\[^\s"'`)]+/g,
  /(^|[\s"'`(=])\\\\[A-Za-z0-9._-]+\\[^\s"'`)]+/g,
]

function globalPattern(pattern: RegExp): RegExp {
  return new RegExp(pattern.source, pattern.flags.includes('g') ? pattern.flags : pattern.flags + 'g')
}

export function containsCredentialContent(text: string): boolean {
  return credentialPatterns.some(pattern => pattern.test(text))
}

export function containsHostPathContent(text: string): boolean {
  return hostPathPatterns.some(pattern => globalPattern(pattern).test(text))
}

export function containsSensitiveContent(text: string): boolean {
  return containsCredentialContent(text) || containsHostPathContent(text)
}

export function filterSensitiveContent(text: string): string {
  let filtered = text
  for (const pattern of credentialPatterns) filtered = filtered.replace(globalPattern(pattern), '[REDACTED]')
  for (const pattern of hostPathPatterns) {
    filtered = filtered.replace(globalPattern(pattern), (_match, lead: string) => `${lead}[REDACTED_PATH]`)
  }
  return filtered
}

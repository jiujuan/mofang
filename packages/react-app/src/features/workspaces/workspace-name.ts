// Workspace name suggestion helpers: derive a valid, non-duplicate name from a selected directory.
const workspaceNameMaxLength = 64
const fallbackName = '工作空间'

function fitName(value: string, maxLength: number): string {
  let result = ''
  for (const character of value) {
    if (result.length + character.length > maxLength) break
    result += character
  }
  return result.trimEnd()
}

export function suggestWorkspaceName(displayName: string, existingNames: readonly string[]): string {
  const cleaned = displayName.replace(/\p{Cc}/gu, '').trim() || fallbackName
  const taken = new Set(existingNames.map(name => name.trim()))
  const base = fitName(cleaned, workspaceNameMaxLength) || fallbackName
  if (!taken.has(base)) return base
  for (let index = 2; index <= 9999; index += 1) {
    const suffix = ` (${index})`
    const candidate = fitName(cleaned, workspaceNameMaxLength - suffix.length).trimEnd() + suffix
    if (!taken.has(candidate)) return candidate
  }
  return base
}

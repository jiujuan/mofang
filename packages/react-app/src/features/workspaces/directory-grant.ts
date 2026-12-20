// Pure helpers for one-time directory grant views used by the workspace editor.
import type { DirectoryGrantView } from '@mofang/contracts/public'

export function isDirectoryGrantExpired(grant: Pick<DirectoryGrantView, 'expires_at'>, now = Date.now()): boolean {
  const expiresAt = Date.parse(grant.expires_at)
  return !Number.isFinite(expiresAt) || expiresAt <= now
}

export function formatDirectoryGrantExpiry(expiresAt: string): string {
  const date = new Date(expiresAt)
  return Number.isNaN(date.getTime()) ? expiresAt : date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
}

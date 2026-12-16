// HTTP routes may receive PlatformError instances from a different module graph (source TS vs built JS).
import { operationErrorCodes } from '@mofang/contracts/public'
import { PlatformError } from '@mofang/platform-core'

export function asRoutePlatformError(error: unknown): PlatformError | undefined {
  if (error instanceof PlatformError) return error
  if (!error || typeof error !== 'object' || !('code' in error)) return undefined
  const code = operationErrorCodes.find(candidate => candidate === error.code)
  if (!code) return undefined
  const fieldErrors = 'fieldErrors' in error && Array.isArray(error.fieldErrors) ? error.fieldErrors : undefined
  return new PlatformError(code, fieldErrors as PlatformError['fieldErrors'])
}

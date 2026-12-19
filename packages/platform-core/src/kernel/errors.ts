import { operationErrorCodes, type OperationErrorCode } from '@mofang/contracts/public'

export interface PlatformFieldError {
  field: string
  code: string
}

// 字段显式声明而不用参数属性简写：后者不能被类型擦除，Node 直接加载源码时会拒绝。
export class PlatformError extends Error {
  readonly code: OperationErrorCode
  readonly fieldErrors: readonly PlatformFieldError[] | undefined

  constructor(code: OperationErrorCode, fieldErrors?: readonly PlatformFieldError[]) {
    super(code)
    this.code = code
    this.fieldErrors = fieldErrors
  }
}

// Tests may load the same built module through package and relative paths, producing distinct PlatformError classes.
export function asPlatformError(error: unknown): PlatformError | undefined {
  if (error instanceof PlatformError) return error
  if (!error || typeof error !== 'object' || !('code' in error)) return undefined
  const code = operationErrorCodes.find(candidate => candidate === error.code)
  if (!code) return undefined
  const fieldErrors = 'fieldErrors' in error && Array.isArray(error.fieldErrors) ? error.fieldErrors : undefined
  return new PlatformError(code, fieldErrors as readonly PlatformFieldError[] | undefined)
}

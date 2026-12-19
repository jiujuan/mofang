import type { OperationErrorCode } from '@mofang/contracts/public'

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

export function asPlatformError(error: unknown): PlatformError | undefined {
  return error instanceof PlatformError ? error : undefined
}

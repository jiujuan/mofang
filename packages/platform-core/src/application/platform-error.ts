import type { OperationErrorCode } from '@mofang/contracts/public'

export interface PlatformFieldError {
  field: string
  code: string
}

export class PlatformError extends Error {
  constructor(readonly code: OperationErrorCode, readonly fieldErrors?: readonly PlatformFieldError[]) {
    super(code)
  }
}

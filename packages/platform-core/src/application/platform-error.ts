import type { OperationErrorCode } from '@mofang/contracts/public'

export class PlatformError extends Error {
  constructor(readonly code: OperationErrorCode) {
    super(code)
  }
}

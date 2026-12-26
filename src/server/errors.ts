export class ReceiverError extends Error {
  readonly code: string
  readonly status: number

  constructor(code: string, message: string, status = 400) {
    super(message)
    this.name = 'ReceiverError'
    this.code = code
    this.status = status
  }
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message
  return String(error || '未知错误')
}

export function toApiError(error: unknown): { status: number, code: string, message: string } {
  if (error instanceof ReceiverError) {
    return { status: error.status, code: error.code, message: error.message }
  }
  return { status: 500, code: 'INTERNAL_ERROR', message: '接收端内部错误' }
}

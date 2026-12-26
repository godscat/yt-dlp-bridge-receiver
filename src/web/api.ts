export class ApiError extends Error {
  readonly code: string | undefined
  readonly status: number

  constructor(message: string, status: number, code?: string) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = code
  }
}

interface ErrorEnvelope {
  ok: false
  error?: { code?: string, message?: string }
}

interface SuccessEnvelope<T> {
  ok: true
  data: T
}

async function request<T>(path: string, options: { method?: string, body?: unknown } = {}): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  const init: RequestInit = { method: options.method ?? 'GET', headers }
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json'
    init.body = JSON.stringify(options.body)
  }

  let response: Response
  try {
    response = await fetch(path, init)
  }
  catch {
    throw new ApiError('无法连接接收端', 0, 'NETWORK_ERROR')
  }

  let payload: unknown = null
  try {
    payload = await response.json()
  }
  catch {
    // 非 JSON 响应
  }

  if (!response.ok || !payload || (payload as { ok?: boolean }).ok === false) {
    const envelope = payload as ErrorEnvelope | null
    const message = envelope?.error?.message || `请求失败（HTTP ${response.status}）`
    throw new ApiError(message, response.status, envelope?.error?.code)
  }

  return (payload as SuccessEnvelope<T>).data
}

export function apiGet<T>(path: string): Promise<T> {
  return request<T>(path)
}

export function apiSend<T>(path: string, method: 'POST' | 'PUT' | 'DELETE', body?: unknown): Promise<T> {
  return request<T>(path, { method, body })
}

export function errorText(error: unknown): string {
  if (error instanceof Error && error.message) return error.message
  return String(error || '未知错误')
}

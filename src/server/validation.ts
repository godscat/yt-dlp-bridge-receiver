import { ReceiverError } from './errors'

const MAX_URL_LENGTH = 4096
const MAX_TITLE_LENGTH = 300
const MAX_CLIENT_NAME_LENGTH = 100

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function requireRecordBody(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) throw new ReceiverError('INVALID_REQUEST', '请求体必须是 JSON 对象', 400)
  return value
}

export function parseHttpUrl(input: unknown, label: string): URL {
  if (typeof input !== 'string' || !input.trim()) {
    throw new ReceiverError('INVALID_URL', `${label} 不能为空`, 400)
  }
  const trimmed = input.trim()
  if (trimmed.length > MAX_URL_LENGTH) {
    throw new ReceiverError('INVALID_URL', `${label} 长度不能超过 ${MAX_URL_LENGTH}`, 400)
  }
  let url: URL
  try {
    url = new URL(trimmed)
  }
  catch {
    throw new ReceiverError('INVALID_URL', `${label} 不是有效地址`, 400)
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new ReceiverError('INVALID_URL', `${label} 只支持 http:// 或 https://`, 400)
  }
  return url
}

export function parseOptionalHttpUrl(input: unknown, label: string): URL | null {
  if (input === undefined || input === null) return null
  if (typeof input === 'string' && !input.trim()) return null
  return parseHttpUrl(input, label)
}

export function sanitizeTitle(input: unknown): string | null {
  if (input === undefined || input === null) return null
  if (typeof input !== 'string') throw new ReceiverError('INVALID_REQUEST', 'title 必须是字符串', 400)
  const cleaned = input.replace(/\p{Cc}/gu, ' ').trim()
  if (!cleaned) return null
  return cleaned.slice(0, MAX_TITLE_LENGTH)
}

export function isValidClientId(value: unknown): value is string {
  return typeof value === 'string' && /^[\w.-]{1,128}$/.test(value)
}

export function sanitizeClientName(input: unknown): string {
  if (input === undefined || input === null) return 'yt-dlp Bridge'
  if (typeof input !== 'string') throw new ReceiverError('INVALID_REQUEST', 'client.name 必须是字符串', 400)
  const cleaned = input.replace(/\p{Cc}/gu, ' ').trim()
  return cleaned ? cleaned.slice(0, MAX_CLIENT_NAME_LENGTH) : 'yt-dlp Bridge'
}

export function parseBearerToken(header: string | undefined): string | null {
  if (!header) return null
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim())
  return match?.[1] ?? null
}

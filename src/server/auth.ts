import type { ClientRecord, ReceiverDatabase } from './db'
import { Buffer } from 'node:buffer'
import { createHash, timingSafeEqual } from 'node:crypto'

export function hashToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex')
}

export function isValidTokenFormat(token: string): boolean {
  return /^[0-9a-f]{64}$/i.test(token)
}

export function authenticateClient(
  db: ReceiverDatabase,
  clientId: string,
  token: string,
  now: string,
): ClientRecord | null {
  if (!isValidTokenFormat(token)) return null
  const client = db.getClient(clientId)
  if (!client) return null

  const expected = Buffer.from(client.tokenHash, 'hex')
  const actual = Buffer.from(hashToken(token), 'hex')
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return null

  db.touchClient(clientId, now)
  return client
}

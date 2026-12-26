import type { PairingStatus } from '../shared/types'
import { Buffer } from 'node:buffer'
import { randomInt, timingSafeEqual } from 'node:crypto'

export const PAIR_CODE_TTL_MS = 5 * 60 * 1000
export const PAIR_CODE_MAX_ATTEMPTS = 10

export type PairVerifyErrorCode = 'PAIRING_CLOSED' | 'PAIR_CODE_EXPIRED' | 'PAIR_CODE_INVALID' | 'TOO_MANY_ATTEMPTS'

export type PairVerifyResult
  = | { ok: true }
    | { ok: false, code: PairVerifyErrorCode, status: number, message: string }

interface ActivePairCode {
  code: string
  expiresAt: number
  attempts: number
  used: boolean
}

function fail(code: PairVerifyErrorCode, status: number, message: string): PairVerifyResult {
  return { ok: false, code, status, message }
}

export class PairingManager {
  private active: ActivePairCode | null = null

  constructor(
    private readonly now: () => number = Date.now,
    private readonly ttlMs: number = PAIR_CODE_TTL_MS,
    private readonly maxAttempts: number = PAIR_CODE_MAX_ATTEMPTS,
  ) {}

  generate(): PairingStatus {
    let code = ''
    do {
      code = String(randomInt(0, 1_000_000)).padStart(6, '0')
    } while (this.active && this.active.code === code)
    this.active = {
      code,
      expiresAt: this.now() + this.ttlMs,
      attempts: 0,
      used: false,
    }
    return this.status()
  }

  close(): PairingStatus {
    this.active = null
    return this.status()
  }

  status(): PairingStatus {
    const active = this.active
    if (!active) return { state: 'none' }
    const expiresAt = new Date(active.expiresAt).toISOString()
    if (active.used || this.now() >= active.expiresAt) return { state: 'expired' }
    if (active.attempts >= this.maxAttempts) {
      return { state: 'locked', code: active.code, expiresAt, attemptsRemaining: 0 }
    }
    return {
      state: 'active',
      code: active.code,
      expiresAt,
      attemptsRemaining: this.maxAttempts - active.attempts,
    }
  }

  verify(code: string): PairVerifyResult {
    const active = this.active
    if (!active) return fail('PAIRING_CLOSED', 409, '接收端当前未开启配对，请在接收端生成配对码')
    if (active.used) return fail('PAIR_CODE_EXPIRED', 410, '配对码已过期或已被使用')
    if (this.now() >= active.expiresAt) return fail('PAIR_CODE_EXPIRED', 410, '配对码已过期或已被使用')
    if (active.attempts >= this.maxAttempts) {
      return fail('TOO_MANY_ATTEMPTS', 429, '配对尝试次数过多，请在接收端重新生成配对码')
    }

    const expected = Buffer.from(active.code, 'utf8')
    const normalized = code.replace(/\s+/g, '')
    const actual = Buffer.from(normalized, 'utf8')
    const matched = expected.length === actual.length && timingSafeEqual(expected, actual)
    if (!matched) {
      active.attempts += 1
      if (active.attempts >= this.maxAttempts) {
        return fail('TOO_MANY_ATTEMPTS', 429, '配对尝试次数过多，请在接收端重新生成配对码')
      }
      return fail('PAIR_CODE_INVALID', 400, '配对码无效')
    }
    return { ok: true }
  }

  consume(): void {
    if (this.active) this.active.used = true
  }
}

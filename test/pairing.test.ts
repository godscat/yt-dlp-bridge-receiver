import { describe, expect, it } from 'vitest'
import { PAIR_CODE_MAX_ATTEMPTS, PAIR_CODE_TTL_MS, PairingManager } from '../src/server/pairing'

function wrongCode(code: string): string {
  return code === '000000' ? '000001' : '000000'
}

describe('pairing manager', () => {
  it('generates one active six-digit code with a short TTL', () => {
    const now = 1000
    const manager = new PairingManager(() => now, 1000, 3)
    const status = manager.generate()
    expect(status.state).toBe('active')
    expect(status.code).toMatch(/^\d{6}$/)
    expect(status.expiresAt).toBe(new Date(2000).toISOString())
    expect(status.attemptsRemaining).toBe(3)
    expect(PAIR_CODE_TTL_MS).toBe(5 * 60 * 1000)
    expect(PAIR_CODE_MAX_ATTEMPTS).toBe(10)
  })

  it('rejects a wrong code and locks after the configured attempts', () => {
    const manager = new PairingManager(() => 0, 1000, 3)
    const code = manager.generate().code
    if (!code) throw new Error('missing code')
    const bad = wrongCode(code)

    const first = manager.verify(bad)
    expect(first).toMatchObject({ ok: false, code: 'PAIR_CODE_INVALID', status: 400 })
    expect(manager.status()).toMatchObject({ state: 'active', attemptsRemaining: 2 })
    expect(manager.verify(bad)).toMatchObject({ ok: false, code: 'PAIR_CODE_INVALID' })
    expect(manager.verify(bad)).toMatchObject({ ok: false, code: 'TOO_MANY_ATTEMPTS', status: 429 })
    expect(manager.status()).toMatchObject({ state: 'locked', attemptsRemaining: 0 })
    expect(manager.verify(code)).toMatchObject({ ok: false, code: 'TOO_MANY_ATTEMPTS' })
  })

  it('accepts the correct code once and expires it after use', () => {
    const manager = new PairingManager(() => 0, 1000, 3)
    const code = manager.generate().code
    if (!code) throw new Error('missing code')
    expect(manager.verify(code)).toEqual({ ok: true })
    manager.consume()
    expect(manager.verify(code)).toMatchObject({ ok: false, code: 'PAIR_CODE_EXPIRED', status: 410 })
    expect(manager.status().state).toBe('expired')
  })

  it('ignores whitespace when the code is copied from the UI', () => {
    const manager = new PairingManager(() => 0, 1000, 3)
    const code = manager.generate().code
    if (!code) throw new Error('missing code')
    const spaced = ` ${code.slice(0, 3)} \t${code.slice(3)} `
    expect(manager.verify(spaced)).toEqual({ ok: true })
  })

  it('expires codes after the TTL and closes pairing explicitly', () => {
    let now = 5000
    const manager = new PairingManager(() => now, 1000, 3)
    const code = manager.generate().code
    if (!code) throw new Error('missing code')
    now += 1000
    expect(manager.verify(code)).toMatchObject({ ok: false, code: 'PAIR_CODE_EXPIRED' })
    expect(manager.status().state).toBe('expired')

    expect(manager.close().state).toBe('none')
    expect(manager.verify(code)).toMatchObject({ ok: false, code: 'PAIRING_CLOSED', status: 409 })
  })

  it('replaces the previous code without consuming attempts on the new code', () => {
    const manager = new PairingManager(() => 0, 1000, 3)
    const first = manager.generate().code
    const second = manager.generate().code
    if (!first || !second) throw new Error('missing code')
    expect(second).not.toBe(first)
    expect(manager.verify(first)).toMatchObject({ ok: false, code: 'PAIR_CODE_INVALID' })
    expect(manager.verify(second)).toEqual({ ok: true })
  })
})

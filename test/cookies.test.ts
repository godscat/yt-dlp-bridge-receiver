import type { CookieEntry } from '../src/server/cookies'
import { describe, expect, it } from 'vitest'
import {
  combineCookieEntries,
  mergeCookieEntries,
  normalizeSenderCookies,
  parseNetscapeCookies,
  writeNetscapeCookies,
} from '../src/server/cookies'

function sampleCookies(): CookieEntry[] {
  return [
    {
      name: 'ttwid',
      value: 'abc=123',
      domain: '.douyin.com',
      path: '/',
      secure: true,
      httpOnly: false,
      session: false,
      expirationDate: 1798765432.9,
    },
    {
      name: 'sessionid',
      value: '',
      domain: 'www.douyin.com',
      path: '/',
      secure: false,
      httpOnly: true,
      session: true,
    },
  ]
}

describe('netscape cookies', () => {
  it('writes the format required by yt-dlp', () => {
    const text = writeNetscapeCookies(sampleCookies())
    expect(text).toContain('# Netscape HTTP Cookie File')
    expect(text).toContain('.douyin.com\tTRUE\t/\tTRUE\t1798765432\tttwid\tabc=123')
    expect(text).toContain('#HttpOnly_www.douyin.com\tFALSE\t/\tFALSE\t0\tsessionid\t\n')
  })

  it('round-trips browser cookies through parse', () => {
    const parsed = parseNetscapeCookies(writeNetscapeCookies(sampleCookies()))
    expect(parsed).toHaveLength(2)
    expect(parsed[0]).toMatchObject({
      name: 'ttwid',
      value: 'abc=123',
      domain: '.douyin.com',
      path: '/',
      secure: true,
      httpOnly: false,
      session: false,
      expirationDate: 1798765432,
      includeSubdomains: true,
    })
    expect(parsed[1]).toMatchObject({
      name: 'sessionid',
      value: '',
      domain: 'www.douyin.com',
      httpOnly: true,
      session: true,
      includeSubdomains: false,
    })
    expect(parsed[1]?.expirationDate).toBeUndefined()
  })

  it('preserves the include-subdomains flag from an existing cookie file', () => {
    const text = [
      '# Netscape HTTP Cookie File',
      'example.com\tTRUE\t/\tFALSE\t0\tflagtest\tvalue',
      'bad line',
      'broken\tline',
    ].join('\n')
    const parsed = parseNetscapeCookies(text)
    expect(parsed).toHaveLength(1)
    expect(parsed[0]?.includeSubdomains).toBe(true)
    const rewritten = writeNetscapeCookies(parsed)
    expect(rewritten).toContain('example.com\tTRUE\t/\tFALSE\t0\tflagtest\tvalue')
  })

  it('merges browser cookies over file cookies with the same identity', () => {
    const fileCookies: CookieEntry[] = [
      { name: 'shared', value: 'from-file', domain: '.example.com', path: '/', secure: false, httpOnly: false, session: true },
      { name: 'fileonly', value: 'file-value', domain: '.example.com', path: '/', secure: false, httpOnly: false, session: true },
    ]
    const browserCookies: CookieEntry[] = [
      { name: 'shared', value: 'from-browser', domain: '.example.com', path: '/', secure: false, httpOnly: true, session: true },
    ]
    const merged = mergeCookieEntries(fileCookies, browserCookies)
    expect(merged).toHaveLength(2)
    const shared = merged.find(cookie => cookie.name === 'shared')
    const fileOnly = merged.find(cookie => cookie.name === 'fileonly')
    expect(shared?.value).toBe('from-browser')
    expect(shared?.httpOnly).toBe(true)
    expect(fileOnly?.value).toBe('file-value')
  })

  it('applies each cookie mode', () => {
    const fileCookies: CookieEntry[] = [
      { name: 'file', value: 'f', domain: '.example.com', path: '/', secure: false, httpOnly: false, session: true },
    ]
    const browserCookies: CookieEntry[] = [
      { name: 'browser', value: 'b', domain: '.example.com', path: '/', secure: false, httpOnly: false, session: true },
    ]
    expect(combineCookieEntries('none', fileCookies, browserCookies)).toEqual([])
    expect(combineCookieEntries('browser', fileCookies, browserCookies)).toEqual(browserCookies)
    expect(combineCookieEntries('file', fileCookies, browserCookies)).toEqual(fileCookies)
    expect(combineCookieEntries('merge', fileCookies, browserCookies)).toHaveLength(2)
  })
})

describe('sender cookie normalization', () => {
  it('accepts empty values and session defaults', () => {
    const result = normalizeSenderCookies([
      {
        name: 'empty',
        value: '',
        domain: '.example.com',
        path: '/',
        secure: true,
        httpOnly: true,
        session: false,
      },
    ])
    expect(result.skipped).toBe(0)
    expect(result.cookies[0]).toMatchObject({ name: 'empty', value: '', session: true })
  })

  it('skips malformed or unsafe entries', () => {
    const result = normalizeSenderCookies([
      { name: 'ok', value: 'value', domain: '.example.com', path: '/', secure: false, httpOnly: false, session: true },
      { name: 'bad-value', value: 'line\nbreak', domain: '.example.com', path: '/', secure: false, httpOnly: false, session: true },
      { name: 'bad-flag', value: 'value', domain: '.example.com', path: '/', secure: 'yes', httpOnly: false, session: true },
      { name: 'bad-expiry', value: 'value', domain: '.example.com', path: '/', secure: false, httpOnly: false, session: false, expirationDate: 'tomorrow' },
      { name: '', value: 'value', domain: '.example.com', path: '/', secure: false, httpOnly: false, session: true },
    ])
    expect(result.cookies).toHaveLength(1)
    expect(result.cookies[0]?.name).toBe('ok')
    expect(result.skipped).toBe(4)
  })

  it('treats undefined and null as empty and rejects non-arrays', () => {
    expect(normalizeSenderCookies(undefined).cookies).toEqual([])
    expect(normalizeSenderCookies(null).cookies).toEqual([])
    expect(() => normalizeSenderCookies({})).toThrow(/cookies 必须是数组/)
  })

  it('uses the floor of expirationDate and honors session', () => {
    const text = writeNetscapeCookies([
      {
        name: 'session-flag',
        value: 'v',
        domain: 'example.com',
        path: '/',
        secure: false,
        httpOnly: false,
        session: true,
        expirationDate: 999,
      },
    ])
    expect(text).toContain('example.com\tFALSE\t/\tFALSE\t0\tsession-flag\tv')
  })
})

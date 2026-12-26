import { describe, expect, it } from 'vitest'
import { defaultConfig } from '../src/server/config'
import { findProfile, normalizeHostname, resolveEffectiveSettings } from '../src/server/profiles'
import { findBuiltinPreset } from '../src/shared/presets'
import { makeProfile } from './helpers'

describe('site profile matching', () => {
  it('matches exact hosts, subdomains, and wildcard subdomains', () => {
    const config = defaultConfig()
    config.profiles.exact = makeProfile({ match: ['example.com'] })
    config.profiles.wildcard = makeProfile({ match: ['*.wild.example'] })

    expect(findProfile(config, 'example.com')?.name).toBe('exact')
    expect(findProfile(config, 'www.example.com')?.name).toBe('exact')
    expect(findProfile(config, 'sub.wild.example')?.name).toBe('wildcard')
    expect(findProfile(config, 'wild.example')).toBeNull()
    expect(findProfile(config, 'notexample.com')).toBeNull()
    expect(findProfile(config, 'example.com.evil.test')).toBeNull()
  })

  it('prefers the most specific matching profile', () => {
    const config = defaultConfig()
    config.profiles.base = makeProfile({ match: ['example.com'] })
    config.profiles.exact = makeProfile({ match: ['www.example.com'] })
    config.profiles.sub = makeProfile({ match: ['*.sub.example.com'] })

    expect(findProfile(config, 'example.com')?.name).toBe('base')
    expect(findProfile(config, 'www.example.com')?.name).toBe('exact')
    expect(findProfile(config, 'a.www.example.com')?.name).toBe('exact')
    expect(findProfile(config, 'a.sub.example.com')?.name).toBe('sub')
  })

  it('normalizes hostnames and supports a catch-all pattern', () => {
    const config = defaultConfig()
    config.profiles.all = makeProfile({ match: ['*'] })
    expect(normalizeHostname('  WWW.Example.COM. ')).toBe('www.example.com')
    expect(findProfile(config, 'anything.test')?.name).toBe('all')
  })
})

describe('effective settings', () => {
  it('applies profile overrides and falls back to global settings', () => {
    const config = defaultConfig()
    config.download.directory = '/downloads/default'
    config.download.filenameTemplate = '%(id)s.%(ext)s'
    config.ytdlp.path = '/bin/yt-dlp'
    config.ytdlp.extraArgs = ['--global']
    config.ytdlp.usePageReferer = true
    config.cookies.mode = 'merge'
    config.cookies.file = '/cookies/global.txt'
    config.profiles.douyin = makeProfile({
      match: ['douyin.com'],
      downloadDirectory: '/downloads/douyin',
      ytdlp: '/bin/yt-dlp-douyin',
      cookieMode: 'browser',
      cookiesFile: '/cookies/douyin.txt',
      extraArgs: ['--profile'],
      referer: 'https://www.douyin.com/',
    })

    const effective = resolveEffectiveSettings(config, 'www.douyin.com', 'https://www.douyin.com/video/1')
    expect(effective).toMatchObject({
      profileName: 'douyin',
      downloadDirectory: '/downloads/douyin',
      ytdlp: '/bin/yt-dlp-douyin',
      cookieMode: 'browser',
      cookiesFile: '/cookies/douyin.txt',
      referer: 'https://www.douyin.com/',
    })
    expect(effective.extraArgs).toEqual(['--global', '--profile'])
  })

  it('uses the page URL as referer only when enabled and no profile referer exists', () => {
    const config = defaultConfig()
    config.ytdlp.usePageReferer = true
    config.profiles.example = makeProfile({ match: ['example.com'] })
    const pageUrl = 'https://example.com/watch/1'

    expect(resolveEffectiveSettings(config, 'example.com', pageUrl).referer).toBe(pageUrl)
    config.ytdlp.usePageReferer = false
    expect(resolveEffectiveSettings(config, 'example.com', pageUrl).referer).toBe('')
    expect(resolveEffectiveSettings(config, 'unmatched.test', pageUrl)).toMatchObject({
      profileName: null,
      downloadDirectory: config.download.directory,
      ytdlp: config.ytdlp.path,
      cookieMode: config.cookies.mode,
      cookiesFile: config.cookies.file,
    })
  })

  it('inserts the selected global preset between global and profile extra args', () => {
    const config = defaultConfig()
    config.ytdlp.extraArgs = ['--global']
    config.ytdlp.preset = 'other-best-av'
    config.profiles.example = makeProfile({ extraArgs: ['--profile'] })
    const expectedPresetArgs = findBuiltinPreset('other-best-av')?.args ?? []

    const effective = resolveEffectiveSettings(config, 'example.com')
    expect(effective.preset).toBe('other-best-av')
    expect(effective.extraArgs).toEqual(['--global', ...expectedPresetArgs, '--profile'])
  })

  it('lets a profile override or disable the global preset', () => {
    const config = defaultConfig()
    config.ytdlp.preset = 'other-best-av'
    config.profiles.override = makeProfile({ match: ['override.test'], preset: 'youtube-audio-only' })
    config.profiles.off = makeProfile({ match: ['off.test'], preset: 'none' })

    const override = resolveEffectiveSettings(config, 'override.test')
    expect(override.preset).toBe('youtube-audio-only')
    expect(override.extraArgs).toEqual(findBuiltinPreset('youtube-audio-only')?.args ?? [])

    const off = resolveEffectiveSettings(config, 'off.test')
    expect(off.preset).toBe('')
    expect(off.extraArgs).toEqual([])
  })

  it('treats a global "none" preset as disabled', () => {
    const config = defaultConfig()
    config.ytdlp.preset = 'none'
    const effective = resolveEffectiveSettings(config, 'example.com')
    expect(effective.preset).toBe('')
    expect(effective.extraArgs).toEqual([])
  })
})

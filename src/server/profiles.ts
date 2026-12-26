import type { CookieMode, ProfileSettings, ReceiverConfig } from '../shared/types'
import { findBuiltinPreset, PRESET_NONE } from '../shared/presets'

export interface EffectiveSettings {
  profileName: string | null
  downloadDirectory: string
  ytdlp: string
  preset: string
  cookieMode: CookieMode
  cookiesFile: string
  extraArgs: string[]
  referer: string
}

export function normalizeHostname(hostname: string): string {
  return hostname.trim().toLowerCase().replace(/\.$/, '')
}

function matchScore(pattern: string, host: string): number | null {
  if (pattern === '*') return 0
  if (pattern.startsWith('*.')) {
    const suffix = pattern.slice(2)
    return host.endsWith(`.${suffix}`) ? 1000 + suffix.length : null
  }
  if (host === pattern) return 2000 + pattern.length
  if (host.endsWith(`.${pattern}`)) return 1000 + pattern.length
  return null
}

export function findProfile(config: ReceiverConfig, hostname: string): { name: string, profile: ProfileSettings } | null {
  const host = normalizeHostname(hostname)
  let best: { name: string, profile: ProfileSettings, score: number } | null = null

  for (const [name, profile] of Object.entries(config.profiles)) {
    for (const pattern of profile.match) {
      const score = matchScore(pattern, host)
      if (score === null) continue
      if (!best || score > best.score || (score === best.score && name.localeCompare(best.name) < 0)) {
        best = { name, profile, score }
      }
    }
  }

  return best ? { name: best.name, profile: best.profile } : null
}

export function resolveEffectiveSettings(config: ReceiverConfig, hostname: string, pageUrl?: string): EffectiveSettings {
  const match = findProfile(config, hostname)
  const profile = match?.profile
  const referer = profile?.referer || (config.ytdlp.usePageReferer && pageUrl ? pageUrl : '')
  const globalPreset = config.ytdlp.preset && config.ytdlp.preset !== PRESET_NONE ? config.ytdlp.preset : ''
  const profilePreset = profile?.preset ?? ''
  const preset = profilePreset === PRESET_NONE ? '' : (profilePreset || globalPreset)
  const presetArgs = preset ? (findBuiltinPreset(preset)?.args ?? []) : []

  return {
    profileName: match?.name ?? null,
    downloadDirectory: profile?.downloadDirectory || config.download.directory,
    ytdlp: profile?.ytdlp || config.ytdlp.path,
    preset,
    cookieMode: (profile?.cookieMode || config.cookies.mode) as CookieMode,
    cookiesFile: profile?.cookiesFile || config.cookies.file,
    extraArgs: [...config.ytdlp.extraArgs, ...presetArgs, ...(profile?.extraArgs ?? [])],
    referer,
  }
}

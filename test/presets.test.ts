import { describe, expect, it } from 'vitest'
import { BUILTIN_PRESETS, findBuiltinPreset, PRESET_NONE } from '../src/shared/presets'

describe('built-in MediaDownloader presets', () => {
  it('contains the best audio/video format from MediaDownloader', () => {
    const expectedFormat = 'bestvideo[ext=mp4][vcodec^=av]+bestaudio[ext=m4a]/bestvideo[ext=mp4]+bestaudio[ext=m4a]/bestvideo+bestaudio/best[ext=mp4]/best'
    expect(findBuiltinPreset('other-best-av')?.args).toEqual(['-f', expectedFormat])
    expect(findBuiltinPreset('youtube-best-av')?.args).toEqual(['-f', expectedFormat])
  })

  it('uses the format_note replacement from configure.cpp for resolution presets', () => {
    expect(findBuiltinPreset('res-720p')?.args).toEqual([
      '-f',
      'bestvideo[format_note*=720p][ext=mp4][vcodec^=avc]+bestaudio[ext=m4a]/bestvideo[format_note*=720p]+bestaudio',
    ])
    const resolutionIds = BUILTIN_PRESETS.filter(preset => preset.id.startsWith('res-')).map(preset => preset.id)
    expect(resolutionIds).toEqual([
      'res-144p',
      'res-240p',
      'res-360p',
      'res-480p',
      'res-720p',
      'res-1080p',
      'res-1440p',
      'res-2160p',
    ])
  })

  it('includes the audio presets', () => {
    expect(findBuiltinPreset('youtube-audio-mp3')?.args).toEqual([
      '-f',
      'bestaudio',
      '--extract-audio',
      '--audio-quality',
      '0',
      '--audio-format',
      'mp3',
      '--embed-thumbnail',
    ])
    expect(findBuiltinPreset('youtube-audio-only')?.args).toEqual(['-f', 'bestaudio', '--format-sort', 'acodec:m4a'])
    expect(findBuiltinPreset('youtube-audio-thumbnail')?.args).toEqual([
      '-f',
      'bestaudio',
      '--extract-audio',
      '--audio-quality',
      '0',
      '--embed-thumbnail',
    ])
    expect(findBuiltinPreset('other-audio-mp3')?.args).toEqual([
      '-f',
      'bestaudio/worst',
      '--embed-thumbnail',
      '--extract-audio',
      '--audio-quality',
      '0',
      '--audio-format',
      'mp3',
    ])
    expect(findBuiltinPreset('other-audio')?.args).toEqual([
      '-f',
      'bestaudio/worst',
      '--extract-audio',
      '--audio-quality',
      '0',
      '--embed-thumbnail',
    ])
  })

  it('has unique ids and all presets have args', () => {
    expect(PRESET_NONE).toBe('none')
    expect(BUILTIN_PRESETS).toHaveLength(15)
    expect(new Set(BUILTIN_PRESETS.map(preset => preset.id)).size).toBe(BUILTIN_PRESETS.length)
    for (const preset of BUILTIN_PRESETS) {
      expect(preset.args.length).toBeGreaterThan(1)
      expect(findBuiltinPreset(preset.id)).toBe(preset)
    }
    expect(findBuiltinPreset('unknown-preset')).toBeUndefined()
  })
})

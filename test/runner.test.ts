import { describe, expect, it } from 'vitest'
import { buildYtDlpArgs, parseOutputPath, parseProgressLine } from '../src/server/runner'

describe('runner helpers', () => {
  it('builds deterministic yt-dlp arguments', () => {
    const task = {
      url: 'https://example.com/video',
      downloadDirectory: '/downloads',
      filenameTemplate: '%(title)s.%(ext)s',
      referer: 'https://example.com/page',
      extraArgs: ['--write-subs'],
    }
    expect(buildYtDlpArgs(task, '/tmp/cookies.txt')).toEqual([
      '--ignore-config',
      '--newline',
      '--no-playlist',
      '--encoding',
      'utf-8',
      '-P',
      '/downloads',
      '-o',
      '%(title)s.%(ext)s',
      '--cookies',
      '/tmp/cookies.txt',
      '--referer',
      'https://example.com/page',
      '--write-subs',
      'https://example.com/video',
    ])
    expect(buildYtDlpArgs(task, null)).not.toContain('--cookies')
  })

  it('parses progress lines and clamps the value', () => {
    expect(parseProgressLine('[download]  45.5% of ~10MiB at 1MiB/s ETA 00:08')).toBe(45.5)
    expect(parseProgressLine('[download] 100% of 10MiB in 00:08')).toBe(100)
    expect(parseProgressLine('[download] Destination: /tmp/video.mp4')).toBeNull()
  })

  it('captures output paths from yt-dlp log lines', () => {
    expect(parseOutputPath('[download] Destination: /downloads/video.mp4')).toBe('/downloads/video.mp4')
    expect(parseOutputPath('[Merger] Merging formats into "/downloads/video.mp4"')).toBe('/downloads/video.mp4')
    expect(parseOutputPath('[MoveFiles] Moving file "/tmp/video.mp4" to "/downloads/video.mp4"')).toBe('/downloads/video.mp4')
    expect(parseOutputPath('[download] /downloads/video.mp4 has already been downloaded')).toBe('/downloads/video.mp4')
    expect(parseOutputPath('[download]  50.0% of 1MiB')).toBeNull()
  })
})

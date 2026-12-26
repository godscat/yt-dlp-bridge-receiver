export interface PresetDefinition {
  id: string
  label: string
  group: string
  args: string[]
}

export const PRESET_NONE = 'none'

const YOUTUBE = 'MediaDownloader · YouTube'
const OTHER_WEBSITES = 'MediaDownloader · 其他站点'

const RESOLUTIONS = ['144', '240', '360', '480', '720', '1080', '1440', '2160'] as const

const BEST_AV_FORMAT = 'bestvideo[ext=mp4][vcodec^=av]+bestaudio[ext=m4a]/bestvideo[ext=mp4]+bestaudio[ext=m4a]/bestvideo+bestaudio/best[ext=mp4]/best'

export const BUILTIN_PRESETS: readonly PresetDefinition[] = [
  {
    id: 'youtube-best-av',
    label: '最佳视频 + 音频（MP4 / AV 优先）',
    group: YOUTUBE,
    args: ['-f', BEST_AV_FORMAT],
  },
  ...RESOLUTIONS.map(resolution => ({
    id: `res-${resolution}p`,
    label: `最佳视频 + 音频（${resolution}p）`,
    group: YOUTUBE,
    args: ['-f', `bestvideo[format_note*=${resolution}p][ext=mp4][vcodec^=avc]+bestaudio[ext=m4a]/bestvideo[format_note*=${resolution}p]+bestaudio`],
  })),
  {
    id: 'youtube-audio-mp3',
    label: '仅音频（MP3）',
    group: YOUTUBE,
    args: ['-f', 'bestaudio', '--extract-audio', '--audio-quality', '0', '--audio-format', 'mp3', '--embed-thumbnail'],
  },
  {
    id: 'youtube-audio-only',
    label: '仅音频（M4A 优先）',
    group: YOUTUBE,
    args: ['-f', 'bestaudio', '--format-sort', 'acodec:m4a'],
  },
  {
    id: 'youtube-audio-thumbnail',
    label: '仅音频 + 封面',
    group: YOUTUBE,
    args: ['-f', 'bestaudio', '--extract-audio', '--audio-quality', '0', '--embed-thumbnail'],
  },
  {
    id: 'other-best-av',
    label: '最佳视频 + 音频（MP4 / AV 优先）',
    group: OTHER_WEBSITES,
    args: ['-f', BEST_AV_FORMAT],
  },
  {
    id: 'other-audio-mp3',
    label: '提取音频为 MP3',
    group: OTHER_WEBSITES,
    args: ['-f', 'bestaudio/worst', '--embed-thumbnail', '--extract-audio', '--audio-quality', '0', '--audio-format', 'mp3'],
  },
  {
    id: 'other-audio',
    label: '提取音频（保留封面）',
    group: OTHER_WEBSITES,
    args: ['-f', 'bestaudio/worst', '--extract-audio', '--audio-quality', '0', '--embed-thumbnail'],
  },
]

export function findBuiltinPreset(id: string): PresetDefinition | undefined {
  return BUILTIN_PRESETS.find(preset => preset.id === id)
}

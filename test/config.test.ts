import type { EditableConfig, ProfileConfig } from '../src/shared/types'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ConfigStore, defaultConfig, editableConfig, serializeConfig } from '../src/server/config'
import { ReceiverError } from '../src/server/errors'

const tempDirs: string[] = []

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'yt-dlp-bridge-config-'))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true })
  }
})

function baseConfig(dir: string) {
  const config = defaultConfig()
  config.download.directory = path.join(dir, 'downloads')
  config.ytdlp.path = process.execPath
  return config
}

async function writeConfig(dir: string, config = baseConfig(dir)): Promise<string> {
  const configPath = path.join(dir, 'config.toml')
  await writeFile(configPath, serializeConfig(config), 'utf8')
  return configPath
}

function editableFrom(store: ConfigStore): EditableConfig {
  const config = store.current
  return {
    download: { ...config.download },
    ytdlp: { ...config.ytdlp, extraArgs: [...config.ytdlp.extraArgs] },
    cookies: { ...config.cookies },
    profiles: editableConfig(config),
  }
}

function sampleProfile(name = 'douyin'): ProfileConfig {
  return {
    name,
    match: ['douyin.com', '*.douyin.com'],
    downloadDirectory: '',
    ytdlp: '',
    preset: '',
    cookieMode: '',
    cookiesFile: '',
    extraArgs: ['--write-subs'],
    referer: 'https://www.douyin.com/',
  }
}

describe('config store', () => {
  it('creates a default config and download directory on first run', async () => {
    const dir = await tempDir()
    const homeBefore = process.env.HOME
    const userProfileBefore = process.env.USERPROFILE
    process.env.HOME = dir
    process.env.USERPROFILE = dir
    try {
      const store = await ConfigStore.open(path.join(dir, 'data', 'config.toml'))
      expect(store.current.server).toEqual({
        submitHost: '127.0.0.1',
        submitPort: 17826,
      })
      expect(store.current.download.directory).toBe(path.join(dir, 'Downloads', 'yt-dlp-bridge'))
      expect(store.current.cookies.mode).toBe('merge')
      expect(existsSync(store.configPath)).toBe(true)
      expect(existsSync(path.join(dir, 'Downloads', 'yt-dlp-bridge'))).toBe(true)
      const text = await readFile(store.configPath, 'utf8')
      expect(text).toContain('[server]')
      expect(text).toContain('[profiles]')
      expect(text).not.toContain('adminHost')
      expect(text).not.toContain('adminPort')
    }
    finally {
      process.env.HOME = homeBefore
      process.env.USERPROFILE = userProfileBefore
    }
  })

  it('ignores deprecated adminHost and adminPort with a warning', async () => {
    const dir = await tempDir()
    const configPath = await writeConfig(dir)
    const legacy = (await readFile(configPath, 'utf8')).replace(
      '[server]\n',
      '[server]\nadminHost = "127.0.0.1"\nadminPort = 17827\n',
    )
    await writeFile(configPath, legacy, 'utf8')

    const store = await ConfigStore.open(configPath)
    expect(store.current.server).toEqual({
      submitHost: '127.0.0.1',
      submitPort: 17826,
    })
    expect(store.warnings.some(warning => warning.includes('已废弃'))).toBe(true)
  })

  it('round-trips profiles through TOML', async () => {
    const dir = await tempDir()
    const config = baseConfig(dir)
    config.profiles.douyin = {
      match: ['douyin.com', '*.douyin.com'],
      downloadDirectory: path.join(dir, 'douyin'),
      ytdlp: process.execPath,
      preset: 'youtube-audio-only',
      cookieMode: 'browser',
      cookiesFile: '',
      extraArgs: ['--write-subs'],
      referer: 'https://www.douyin.com/',
    }
    const configPath = await writeConfig(dir, config)
    const store = await ConfigStore.open(configPath)
    expect(store.current.profiles.douyin).toMatchObject({
      match: ['douyin.com', '*.douyin.com'],
      preset: 'youtube-audio-only',
      cookieMode: 'browser',
      extraArgs: ['--write-subs'],
    })
    expect(editableConfig(store.current)[0]?.name).toBe('douyin')
  })

  it('rejects malformed or unsafe configuration files', async () => {
    const dir = await tempDir()
    const loopback = baseConfig(dir)
    loopback.server.submitHost = '0.0.0.0'
    const loopbackPath = await writeConfig(dir, loopback)
    await expect(ConfigStore.open(loopbackPath)).rejects.toThrow(/只允许回环地址/)

    const unknown = baseConfig(dir)
    const unknownPath = path.join(dir, 'unknown.toml')
    await writeFile(unknownPath, serializeConfig(unknown).replace('[server]\n', '[server]\nfoo = "bar"\n'), 'utf8')
    await expect(ConfigStore.open(unknownPath)).rejects.toThrow(/未知字段/)

    const emptyPath = path.join(dir, 'empty.toml')
    await writeFile(emptyPath, '', 'utf8')
    await expect(ConfigStore.open(emptyPath)).rejects.toThrow(/配置文件为空/)

    const cookieMode = baseConfig(dir)
    cookieMode.profiles.example = {
      match: ['example.com'],
      downloadDirectory: '',
      ytdlp: '',
      preset: '',
      cookieMode: 'file',
      cookiesFile: '',
      extraArgs: [],
      referer: '',
    }
    const cookiePath = await writeConfig(dir, cookieMode)
    await expect(ConfigStore.open(cookiePath)).rejects.toThrow(/file Cookie 模式/)
  })

  it('validates paths and persists editable profiles as an array', async () => {
    const dir = await tempDir()
    const store = await ConfigStore.open(await writeConfig(dir))
    const editable = editableFrom(store)
    const newDownloadDir = path.join(dir, 'new-downloads')
    const profileDir = path.join(dir, 'profile-downloads')
    editable.download.directory = newDownloadDir
    editable.download.maxConcurrent = 3
    editable.ytdlp.extraArgs = ['--write-subs']
    editable.ytdlp.usePageReferer = false
    editable.profiles = [{
      ...sampleProfile(),
      downloadDirectory: profileDir,
    }]

    const updated = await store.updateEditable(editable)
    expect(updated.download.directory).toBe(newDownloadDir)
    expect(updated.download.maxConcurrent).toBe(3)
    expect(updated.ytdlp.extraArgs).toEqual(['--write-subs'])
    expect(updated.profiles.douyin).toMatchObject({
      match: ['douyin.com', '*.douyin.com'],
      downloadDirectory: profileDir,
      extraArgs: ['--write-subs'],
    })
    expect(existsSync(newDownloadDir)).toBe(true)
    expect(existsSync(profileDir)).toBe(true)

    const reloaded = await ConfigStore.open(store.configPath)
    expect(reloaded.current.profiles.douyin?.downloadDirectory).toBe(profileDir)
    expect(reloaded.current.download.maxConcurrent).toBe(3)
  })

  it('rejects invalid updates without changing the current config', async () => {
    const dir = await tempDir()
    const store = await ConfigStore.open(await writeConfig(dir))
    const original = store.current

    const missingRuntime = editableFrom(store)
    missingRuntime.ytdlp.path = path.join(dir, 'missing-ytdlp')
    await expect(store.updateEditable(missingRuntime)).rejects.toThrow(/找不到 yt-dlp 可执行文件/)
    expect(store.current).toBe(original)

    const duplicateProfiles = editableFrom(store)
    duplicateProfiles.profiles = [sampleProfile('dup'), sampleProfile('dup')]
    await expect(store.updateEditable(duplicateProfiles)).rejects.toThrow(/名称重复/)

    const fileModeWithoutFile = editableFrom(store)
    fileModeWithoutFile.cookies = { mode: 'file', file: '' }
    await expect(store.updateEditable(fileModeWithoutFile)).rejects.toThrow(/必须配置 cookies.file/)

    const badDirectory = path.join(dir, 'not-a-directory')
    await writeFile(badDirectory, 'file', 'utf8')
    const badDownload = editableFrom(store)
    badDownload.download.directory = badDirectory
    await expect(store.updateEditable(badDownload)).rejects.toThrow(/目录不可写|ENOTDIR|EEXIST|not a directory/i)

    await expect(store.updateEditable({ ...editableFrom(store), profiles: 'nope' })).rejects.toThrow(/profiles 必须是数组/)
    await expect(store.updateEditable({ ...editableFrom(store), unknown: true })).rejects.toThrow(/未知字段/)
  })

  it('accepts a readable cookie file for file mode', async () => {
    const dir = await tempDir()
    const store = await ConfigStore.open(await writeConfig(dir))
    const cookieFile = path.join(dir, 'cookies.txt')
    await writeFile(cookieFile, '# Netscape HTTP Cookie File\n', 'utf8')
    const editable = editableFrom(store)
    editable.cookies = { mode: 'file', file: cookieFile }
    const updated = await store.updateEditable(editable)
    expect(updated.cookies).toEqual({ mode: 'file', file: cookieFile })

    editable.cookies = { mode: 'file', file: path.join(dir, 'missing-cookies.txt') }
    await expect(store.updateEditable(editable)).rejects.toThrow(/Cookie 文件 无法读取/)
    expect(store.current.cookies.file).toBe(cookieFile)
  })

  it('exposes validation errors as ReceiverError', async () => {
    const dir = await tempDir()
    const store = await ConfigStore.open(await writeConfig(dir))
    const editable = editableFrom(store)
    editable.profiles = [{ ...sampleProfile('a'), match: [] }]
    await expect(store.updateEditable(editable)).rejects.toBeInstanceOf(ReceiverError)
  })

  it('validates and persists MediaDownloader preset selections', async () => {
    const dir = await tempDir()
    const store = await ConfigStore.open(await writeConfig(dir))
    const editable = editableFrom(store)
    editable.ytdlp.preset = 'other-best-av'
    editable.profiles = [{ ...sampleProfile(), preset: 'other-best-av' }]

    const updated = await store.updateEditable(editable)
    expect(updated.ytdlp.preset).toBe('other-best-av')
    expect(updated.profiles.douyin?.preset).toBe('other-best-av')

    const reloaded = await ConfigStore.open(store.configPath)
    expect(reloaded.current.ytdlp.preset).toBe('other-best-av')
    expect(reloaded.current.profiles.douyin?.preset).toBe('other-best-av')

    const disabledProfile = editableFrom(reloaded)
    disabledProfile.profiles = [{ ...sampleProfile(), preset: 'none' }]
    const disabledUpdated = await reloaded.updateEditable(disabledProfile)
    expect(disabledUpdated.profiles.douyin?.preset).toBe('none')

    const invalidGlobal = editableFrom(reloaded)
    invalidGlobal.ytdlp.preset = 'does-not-exist'
    await expect(reloaded.updateEditable(invalidGlobal)).rejects.toThrow(/ytdlp\.preset 不是有效的预设/)

    const invalidProfile = editableFrom(reloaded)
    invalidProfile.profiles = [{ ...sampleProfile(), preset: 'does-not-exist' }]
    await expect(reloaded.updateEditable(invalidProfile)).rejects.toThrow(/profiles\.douyin\.preset 不是有效的预设/)
    expect(reloaded.current.ytdlp.preset).toBe('other-best-av')
    expect(reloaded.current.profiles.douyin?.preset).toBe('none')
  })
})

import type { CookieMode, DownloadConfig, ProfileConfig, ProfileSettings, ReceiverConfig } from '../shared/types'
import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { parse, stringify } from 'smol-toml'
import { findBuiltinPreset, PRESET_NONE } from '../shared/presets'
import { COOKIE_MODES, DEFAULT_SUBMIT_PORT } from '../shared/types'
import { errorMessage, ReceiverError } from './errors'
import { ensureDirectoryWritable, fileExists, isLoopbackHost, resolveExecutable, resolveUserPath } from './paths'

export const DEFAULT_FILENAME_TEMPLATE = '%(title).180B [%(id)s].%(ext)s'
export const DEFAULT_MAX_CONCURRENT = 2
export const DEFAULT_MAX_PENDING = 50
export const PROFILE_NAME_MAX_LENGTH = 64

const TOP_LEVEL_KEYS = ['server', 'download', 'ytdlp', 'cookies', 'profiles']
const SERVER_KEYS = ['submitHost', 'submitPort', 'adminHost', 'adminPort']
const LEGACY_ADMIN_KEYS = ['adminHost', 'adminPort'] as const
const DOWNLOAD_KEYS = ['directory', 'filenameTemplate', 'maxConcurrent', 'maxPending']
const YTDLP_KEYS = ['path', 'preset', 'extraArgs', 'usePageReferer']
const COOKIES_KEYS = ['mode', 'file']
const PROFILE_KEYS = ['match', 'downloadDirectory', 'ytdlp', 'preset', 'cookieMode', 'cookiesFile', 'extraArgs', 'referer']
const EDITABLE_KEYS = ['download', 'ytdlp', 'cookies', 'profiles']

const CONFIG_HEADER = `# yt-dlp Bridge Receiver configuration
# The Web UI rewrites this file. Manual edits are read on the next receiver start.
# Comments are not preserved when the Web UI saves changes.
`

function configError(message: string): ReceiverError {
  return new ReceiverError('CONFIG_INVALID', message, 400)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function requireRecord(value: unknown, label: string): Record<string, unknown> {
  if (!isRecord(value)) throw configError(`${label} 必须是对象`)
  return value
}

function assertKnownKeys(record: Record<string, unknown>, allowed: string[], label: string): void {
  const unknown = Object.keys(record).filter(key => !allowed.includes(key))
  if (unknown.length > 0) throw configError(`${label} 包含未知字段：${unknown.join('、')}`)
}

function readString(record: Record<string, unknown>, key: string, label: string, maxLength: number): string {
  const value = record[key]
  if (typeof value !== 'string') throw configError(`${label} 必须是字符串`)
  if (!value.trim()) throw configError(`${label} 不能为空`)
  if (value.length > maxLength) throw configError(`${label} 长度不能超过 ${maxLength}`)
  if (value.includes('\0')) throw configError(`${label} 不能包含空字符`)
  return value.trim()
}

function readOptionalString(record: Record<string, unknown>, key: string, label: string, maxLength: number): string {
  const value = record[key]
  if (value === undefined) return ''
  if (typeof value !== 'string') throw configError(`${label} 必须是字符串`)
  if (value.length > maxLength) throw configError(`${label} 长度不能超过 ${maxLength}`)
  if (value.includes('\0')) throw configError(`${label} 不能包含空字符`)
  return value.trim()
}

function readInteger(record: Record<string, unknown>, key: string, label: string, fallback: number, min: number, max: number): number {
  const value = record[key]
  if (value === undefined) return fallback
  if (typeof value !== 'number' || !Number.isInteger(value)) throw configError(`${label} 必须是整数`)
  if (value < min || value > max) throw configError(`${label} 必须在 ${min} 到 ${max} 之间`)
  return value
}

function readBoolean(record: Record<string, unknown>, key: string, label: string, fallback: boolean): boolean {
  const value = record[key]
  if (value === undefined) return fallback
  if (typeof value !== 'boolean') throw configError(`${label} 必须是布尔值`)
  return value
}

function readStringArray(record: Record<string, unknown>, key: string, label: string, maxItems: number, maxLength: number): string[] {
  const value = record[key]
  if (value === undefined) return []
  if (!Array.isArray(value)) throw configError(`${label} 必须是字符串数组`)
  if (value.length > maxItems) throw configError(`${label} 最多包含 ${maxItems} 项`)
  const result: string[] = []
  for (const item of value) {
    if (typeof item !== 'string') throw configError(`${label} 必须是字符串数组`)
    if (item.length > maxLength) throw configError(`${label} 单项长度不能超过 ${maxLength}`)
    if (item.includes('\0')) throw configError(`${label} 不能包含空字符`)
    const trimmed = item.trim()
    if (trimmed) result.push(trimmed)
  }
  return result
}

function isValidHostPattern(pattern: string): boolean {
  if (pattern === '*') return true
  const body = pattern.startsWith('*.') ? pattern.slice(2) : pattern
  if (!body || body.startsWith('.') || body.endsWith('.')) return false
  return /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*$/i.test(body)
}

function isHttpUrlString(value: string): boolean {
  try {
    const url = new URL(value)
    return url.protocol === 'http:' || url.protocol === 'https:'
  }
  catch {
    return false
  }
}

function parseCookieMode(value: unknown, label: string, allowEmpty: boolean): CookieMode | '' {
  if (value === undefined || value === '') {
    if (allowEmpty) return ''
    if (value === '') throw configError(`${label} 必须是 ${COOKIE_MODES.join('、')} 之一`)
    return 'merge'
  }
  if (typeof value === 'string' && (COOKIE_MODES as readonly string[]).includes(value)) return value as CookieMode
  throw configError(`${label} 必须是 ${COOKIE_MODES.join('、')} 之一`)
}

function normalizeServer(raw: unknown): ReceiverConfig['server'] {
  const record = raw === undefined ? {} : requireRecord(raw, 'server')
  assertKnownKeys(record, SERVER_KEYS, 'server')
  const fallback = defaultServer()
  const submitHost = record.submitHost === undefined ? fallback.submitHost : readString(record, 'submitHost', 'server.submitHost', 255)
  if (!isLoopbackHost(submitHost)) throw configError(`server.submitHost 只允许回环地址，当前为 ${submitHost}`)

  const submitPort = readInteger(record, 'submitPort', 'server.submitPort', fallback.submitPort, 1, 65535)

  return { submitHost, submitPort }
}

function legacyAdminWarning(raw: unknown, server: ReceiverConfig['server']): string | null {
  const root = isRecord(raw) ? raw : {}
  const record = isRecord(root.server) ? root.server : {}
  const keys = LEGACY_ADMIN_KEYS.filter(key => key in record)
  if (keys.length === 0) return null
  return `server.${keys.join('、server.')} 已废弃并被忽略；提交接口与管理界面现在共用 ${server.submitHost}:${server.submitPort}，请删除旧字段`
}

function normalizeDownload(raw: unknown): DownloadConfig {
  const record = raw === undefined ? {} : requireRecord(raw, 'download')
  assertKnownKeys(record, DOWNLOAD_KEYS, 'download')
  return {
    directory: record.directory === undefined
      ? defaultDownloadDirectory()
      : readString(record, 'directory', 'download.directory', 1000),
    filenameTemplate: record.filenameTemplate === undefined
      ? DEFAULT_FILENAME_TEMPLATE
      : readString(record, 'filenameTemplate', 'download.filenameTemplate', 500),
    maxConcurrent: readInteger(record, 'maxConcurrent', 'download.maxConcurrent', DEFAULT_MAX_CONCURRENT, 1, 16),
    maxPending: readInteger(record, 'maxPending', 'download.maxPending', DEFAULT_MAX_PENDING, 1, 1000),
  }
}

function normalizeYtdlp(raw: unknown): ReceiverConfig['ytdlp'] {
  const record = raw === undefined ? {} : requireRecord(raw, 'ytdlp')
  assertKnownKeys(record, YTDLP_KEYS, 'ytdlp')
  return {
    path: record.path === undefined ? 'yt-dlp' : readString(record, 'path', 'ytdlp.path', 1000),
    preset: readPreset(record, 'preset', 'ytdlp.preset'),
    extraArgs: readStringArray(record, 'extraArgs', 'ytdlp.extraArgs', 100, 2000),
    usePageReferer: readBoolean(record, 'usePageReferer', 'ytdlp.usePageReferer', true),
  }
}

function readPreset(record: Record<string, unknown>, key: string, label: string): string {
  const value = readOptionalString(record, key, label, 64)
  if (!value || value === PRESET_NONE) return value
  if (!findBuiltinPreset(value)) throw configError(`${label} 不是有效的预设：${value}`)
  return value
}

function normalizeCookies(raw: unknown): ReceiverConfig['cookies'] {
  const record = raw === undefined ? {} : requireRecord(raw, 'cookies')
  assertKnownKeys(record, COOKIES_KEYS, 'cookies')
  const mode = parseCookieMode(record.mode, 'cookies.mode', false)
  const file = readOptionalString(record, 'file', 'cookies.file', 1000)
  return { mode: mode || 'merge', file }
}

function normalizeProfiles(raw: unknown): Record<string, ProfileSettings> {
  if (raw === undefined) return {}
  const record = requireRecord(raw, 'profiles')
  const result: Record<string, ProfileSettings> = {}

  for (const [name, value] of Object.entries(record)) {
    if (!name || name.length > PROFILE_NAME_MAX_LENGTH || /[\0\r\n]/.test(name)) {
      throw configError(`profiles 中的配置名称无效：${JSON.stringify(name)}`)
    }
    const profile = requireRecord(value, `profiles.${name}`)
    assertKnownKeys(profile, PROFILE_KEYS, `profiles.${name}`)

    let match: string[]
    if (profile.match === undefined) {
      match = [name]
    }
    else {
      if (!Array.isArray(profile.match) || profile.match.length === 0) {
        throw configError(`profiles.${name}.match 必须是非空字符串数组`)
      }
      match = profile.match.map((item) => {
        if (typeof item !== 'string' || !item.trim()) throw configError(`profiles.${name}.match 必须是非空字符串数组`)
        const pattern = item.trim().toLowerCase()
        if (!isValidHostPattern(pattern)) throw configError(`profiles.${name}.match 包含无效的主机模式：${pattern}`)
        return pattern
      })
    }
    if (match.length > 20) throw configError(`profiles.${name}.match 最多包含 20 项`)

    const downloadDirectory = readOptionalString(profile, 'downloadDirectory', `profiles.${name}.downloadDirectory`, 1000)
    const ytdlp = readOptionalString(profile, 'ytdlp', `profiles.${name}.ytdlp`, 1000)
    const preset = readPreset(profile, 'preset', `profiles.${name}.preset`)
    const cookieMode = parseCookieMode(profile.cookieMode, `profiles.${name}.cookieMode`, true)
    const cookiesFile = readOptionalString(profile, 'cookiesFile', `profiles.${name}.cookiesFile`, 1000)
    const extraArgs = readStringArray(profile, 'extraArgs', `profiles.${name}.extraArgs`, 100, 2000)
    const referer = readOptionalString(profile, 'referer', `profiles.${name}.referer`, 2000)
    if (referer && !isHttpUrlString(referer)) throw configError(`profiles.${name}.referer 必须是 http:// 或 https:// 地址`)

    result[name] = {
      match,
      downloadDirectory,
      ytdlp,
      preset,
      cookieMode,
      cookiesFile,
      extraArgs,
      referer,
    }
  }

  return result
}

function profilesArrayToRecord(raw: unknown): Record<string, unknown> {
  if (!Array.isArray(raw)) throw configError('profiles 必须是数组')
  const result: Record<string, unknown> = {}
  for (const item of raw) {
    const profile = requireRecord(item, '站点配置')
    assertKnownKeys(profile, ['name', ...PROFILE_KEYS], '站点配置')
    const name = profile.name
    if (typeof name !== 'string' || !name.trim()) throw configError('站点配置名称不能为空')
    const key = name.trim()
    if (key in result) throw configError(`站点配置名称重复：${key}`)
    const rest: Record<string, unknown> = { ...profile }
    delete rest.name
    result[key] = rest
  }
  return result
}

export function defaultServer(): ReceiverConfig['server'] {
  return {
    submitHost: '127.0.0.1',
    submitPort: DEFAULT_SUBMIT_PORT,
  }
}

export function defaultDownloadDirectory(): string {
  return path.join(os.homedir(), 'Downloads', 'yt-dlp-bridge')
}

export function defaultConfig(): ReceiverConfig {
  return {
    server: defaultServer(),
    download: {
      directory: defaultDownloadDirectory(),
      filenameTemplate: DEFAULT_FILENAME_TEMPLATE,
      maxConcurrent: DEFAULT_MAX_CONCURRENT,
      maxPending: DEFAULT_MAX_PENDING,
    },
    ytdlp: {
      path: 'yt-dlp',
      preset: '',
      extraArgs: [],
      usePageReferer: true,
    },
    cookies: {
      mode: 'merge',
      file: '',
    },
    profiles: {},
  }
}

export function normalizeConfig(raw: unknown): ReceiverConfig {
  const root = requireRecord(raw, '配置')
  assertKnownKeys(root, TOP_LEVEL_KEYS, '配置')
  const config: ReceiverConfig = {
    server: normalizeServer(root.server),
    download: normalizeDownload(root.download),
    ytdlp: normalizeYtdlp(root.ytdlp),
    cookies: normalizeCookies(root.cookies),
    profiles: normalizeProfiles(root.profiles),
  }

  if (config.cookies.mode === 'file' && !config.cookies.file) {
    throw configError('cookies.mode 为 file 时必须配置 cookies.file')
  }
  for (const [name, profile] of Object.entries(config.profiles)) {
    const effectiveMode = profile.cookieMode || config.cookies.mode
    const effectiveFile = profile.cookiesFile || config.cookies.file
    if (effectiveMode === 'file' && !effectiveFile) {
      throw configError(`profiles.${name} 使用 file Cookie 模式，但没有配置 cookiesFile`)
    }
  }

  return config
}

export function serializeConfig(config: ReceiverConfig): string {
  const body = stringify({
    server: { ...config.server },
    download: { ...config.download },
    ytdlp: { ...config.ytdlp },
    cookies: { ...config.cookies },
    profiles: Object.fromEntries(
      Object.entries(config.profiles).map(([name, profile]) => [
        name,
        {
          match: [...profile.match],
          downloadDirectory: profile.downloadDirectory,
          ytdlp: profile.ytdlp,
          preset: profile.preset,
          cookieMode: profile.cookieMode,
          cookiesFile: profile.cookiesFile,
          extraArgs: [...profile.extraArgs],
          referer: profile.referer,
        },
      ]),
    ),
  })
  return `${CONFIG_HEADER}\n${body}\n`
}

export function editableConfig(config: ReceiverConfig): ProfileConfig[] {
  return Object.entries(config.profiles)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([name, profile]) => ({ name, ...profile }))
}

export function resolvePathSetting(baseDir: string, input: string): string {
  return resolveUserPath(baseDir, input)
}

async function writeConfigFile(configPath: string, config: ReceiverConfig): Promise<void> {
  await mkdir(path.dirname(configPath), { recursive: true, mode: 0o700 })
  const tempPath = `${configPath}.${process.pid}.${Date.now()}.tmp`
  await writeFile(tempPath, serializeConfig(config), { mode: 0o600 })
  await rename(tempPath, configPath)
}

async function checkCookieFile(filePath: string, label: string, strict: boolean, warnings: string[]): Promise<void> {
  try {
    const info = await stat(filePath)
    if (!info.isFile()) throw new Error('不是普通文件')
    await readFile(filePath, 'utf8').then(() => undefined)
  }
  catch (error) {
    const message = `${label} 无法读取：${filePath}（${errorMessage(error)}）`
    if (strict) throw configError(message)
    warnings.push(message)
  }
}

export async function validateConfigUsage(
  config: ReceiverConfig,
  baseDir: string,
  options: { strict: boolean },
): Promise<string[]> {
  const warnings: string[] = []
  const directories = new Set<string>([resolvePathSetting(baseDir, config.download.directory)])
  const runtimes = new Set<string>([config.ytdlp.path])
  const cookieFiles = new Set<string>()
  if ((config.cookies.mode === 'file' || config.cookies.mode === 'merge') && config.cookies.file) {
    cookieFiles.add(config.cookies.file)
  }

  for (const profile of Object.values(config.profiles)) {
    if (profile.downloadDirectory) directories.add(resolvePathSetting(baseDir, profile.downloadDirectory))
    if (profile.ytdlp) runtimes.add(profile.ytdlp)
    const mode = profile.cookieMode || config.cookies.mode
    const file = profile.cookiesFile || config.cookies.file
    if ((mode === 'file' || mode === 'merge') && file) cookieFiles.add(file)
  }

  for (const dir of directories) {
    try {
      await ensureDirectoryWritable(dir)
    }
    catch (error) {
      if (options.strict) throw configError(errorMessage(error))
      warnings.push(errorMessage(error))
    }
  }

  for (const runtime of runtimes) {
    try {
      await resolveExecutable(runtime, baseDir)
    }
    catch (error) {
      if (options.strict) throw configError(errorMessage(error))
      warnings.push(errorMessage(error))
    }
  }

  for (const cookieFile of cookieFiles) {
    await checkCookieFile(resolvePathSetting(baseDir, cookieFile), 'Cookie 文件', options.strict, warnings)
  }

  return warnings
}

export class ConfigStore {
  readonly configPath: string
  readonly baseDir: string
  private config: ReceiverConfig
  private cachedWarnings: string[]
  private chain: Promise<unknown> = Promise.resolve()

  private constructor(configPath: string, config: ReceiverConfig, warnings: string[]) {
    this.configPath = configPath
    this.baseDir = path.dirname(configPath)
    this.config = config
    this.cachedWarnings = warnings
  }

  static async open(configPath: string): Promise<ConfigStore> {
    const resolvedPath = path.resolve(configPath)
    const baseDir = path.dirname(resolvedPath)
    await mkdir(baseDir, { recursive: true, mode: 0o700 })

    let config: ReceiverConfig
    let legacyWarning: string | null = null
    if (!(await fileExists(resolvedPath))) {
      config = defaultConfig()
      await writeConfigFile(resolvedPath, config)
    }
    else {
      const text = await readFile(resolvedPath, 'utf8')
      if (!text.trim()) throw configError(`配置文件为空：${resolvedPath}`)
      try {
        const parsed = parse(text)
        config = normalizeConfig(parsed)
        legacyWarning = legacyAdminWarning(parsed, config.server)
      }
      catch (error) {
        if (error instanceof ReceiverError) throw error
        throw configError(`配置文件解析失败：${errorMessage(error)}`)
      }
    }

    const warnings = await validateConfigUsage(config, baseDir, { strict: false })
    if (legacyWarning) warnings.push(legacyWarning)
    return new ConfigStore(resolvedPath, config, warnings)
  }

  get current(): ReceiverConfig {
    return this.config
  }

  get warnings(): string[] {
    return [...this.cachedWarnings]
  }

  updateEditable(input: unknown): Promise<ReceiverConfig> {
    const run = () => this.applyEditable(input)
    const task = this.chain.then(run, run)
    this.chain = task.catch(() => undefined)
    return task
  }

  private async applyEditable(input: unknown): Promise<ReceiverConfig> {
    const record = requireRecord(input, '配置')
    assertKnownKeys(record, EDITABLE_KEYS, '配置')
    const merged = normalizeConfig({
      server: this.config.server,
      download: record.download,
      ytdlp: record.ytdlp,
      cookies: record.cookies,
      profiles: profilesArrayToRecord(record.profiles),
    })
    const warnings = await validateConfigUsage(merged, this.baseDir, { strict: true })
    await writeConfigFile(this.configPath, merged)
    this.config = merged
    this.cachedWarnings = warnings
    return merged
  }
}

import type { DataPaths } from './paths-types'
import { randomBytes } from 'node:crypto'
import { access, mkdir, stat, unlink, writeFile } from 'node:fs/promises'
import { isIP } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { ReceiverError } from './errors'

export type { DataPaths } from './paths-types'

export function defaultDataDir(): string {
  const env = process.env.YT_DLP_BRIDGE_DATA_DIR?.trim()
  if (env) return path.resolve(env)

  if (process.platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA?.trim() || path.join(os.homedir(), 'AppData', 'Local')
    return path.join(localAppData, 'yt-dlp-bridge')
  }

  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', 'yt-dlp-bridge')
  }

  const xdgDataHome = process.env.XDG_DATA_HOME?.trim() || path.join(os.homedir(), '.local', 'share')
  return path.join(xdgDataHome, 'yt-dlp-bridge')
}

export function createDataPaths(dataDir: string): DataPaths {
  const resolved = path.resolve(dataDir)
  return {
    dataDir: resolved,
    configPath: path.join(resolved, 'config.toml'),
    dbPath: path.join(resolved, 'receiver.db'),
    tmpDir: path.join(resolved, 'tmp'),
    cookiesDir: path.join(resolved, 'tmp', 'cookies'),
  }
}

export function expandHome(input: string): string {
  if (input === '~') return os.homedir()
  if (input.startsWith('~/') || input.startsWith('~\\')) return path.join(os.homedir(), input.slice(2))
  return input
}

export function hasPathSeparator(input: string): boolean {
  return input.includes('/') || input.includes('\\') || path.isAbsolute(input)
}

export function resolveUserPath(baseDir: string, input: string): string {
  const expanded = expandHome(input)
  if (path.isAbsolute(expanded)) return path.normalize(expanded)
  return path.resolve(baseDir, expanded)
}

export function cookieFilePath(paths: DataPaths, taskId: string): string {
  return path.join(paths.cookiesDir, `${taskId}.txt`)
}

export function formatEndpoint(host: string, port: number): string {
  const formattedHost = host.includes(':') ? `[${host}]` : host
  return `http://${formattedHost}:${port}`
}

export function isLoopbackHost(host: string): boolean {
  const normalized = host.trim().toLowerCase()
  if (normalized === 'localhost') return true
  if (normalized === '::1') return true
  if (normalized === '127.0.0.1') return true
  return isIP(normalized) === 4 && normalized.startsWith('127.')
}

export async function fileExists(filePath: string): Promise<boolean> {
  try {
    const info = await stat(filePath)
    return info.isFile()
  }
  catch {
    return false
  }
}

async function isExecutableFile(filePath: string): Promise<boolean> {
  try {
    const info = await stat(filePath)
    if (!info.isFile()) return false
    if (process.platform === 'win32') return true
    await access(filePath, 1)
    return true
  }
  catch {
    return false
  }
}

function windowsExecutableExtensions(input: string): string[] {
  if (process.platform !== 'win32') return [input]
  if (path.extname(input)) return [input]
  const raw = process.env.PATHEXT?.trim() || '.EXE;.CMD;.BAT;.COM'
  return [input, ...raw.split(';').filter(Boolean).map(extension => `${input}${extension}`)]
}

export async function resolveExecutable(input: string, baseDir: string): Promise<string> {
  const trimmed = input.trim()
  if (!trimmed) throw new ReceiverError('RUNTIME_NOT_FOUND', '未配置 yt-dlp 可执行文件', 400)

  if (hasPathSeparator(trimmed)) {
    const expanded = expandHome(trimmed)
    const base = path.isAbsolute(expanded) ? expanded : path.resolve(baseDir, expanded)
    for (const candidate of windowsExecutableExtensions(base)) {
      if (await isExecutableFile(candidate)) return candidate
    }
    throw new ReceiverError('RUNTIME_NOT_FOUND', `找不到 yt-dlp 可执行文件：${base}`, 400)
  }

  const pathDirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean)
  for (const dir of pathDirs) {
    for (const candidate of windowsExecutableExtensions(path.join(dir, trimmed))) {
      if (await isExecutableFile(candidate)) return candidate
    }
  }

  throw new ReceiverError('RUNTIME_NOT_FOUND', `在 PATH 中找不到 yt-dlp 可执行文件：${trimmed}`, 400)
}

export async function ensureDirectoryWritable(dir: string): Promise<void> {
  try {
    await mkdir(dir, { recursive: true })
    const probe = path.join(dir, `.yt-dlp-bridge-write-test-${randomBytes(6).toString('hex')}`)
    await writeFile(probe, 'ok', { flag: 'wx', mode: 0o600 })
    await unlink(probe)
  }
  catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    throw new ReceiverError('DIRECTORY_NOT_WRITABLE', `目录不可写：${dir}（${reason}）`, 400)
  }
}

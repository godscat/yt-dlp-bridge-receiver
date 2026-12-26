import type { CookieMode, TaskSource } from '../shared/types'
import type { ConfigStore } from './config'
import type { CookieEntry } from './cookies'
import type { ReceiverDatabase, TaskRecord } from './db'
import type { DataPaths } from './paths-types'
import type { TaskQueue } from './queue'
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises'
import { combineCookieEntries, parseNetscapeCookies, writeNetscapeCookies } from './cookies'
import { errorMessage, ReceiverError } from './errors'
import { cookieFilePath, ensureDirectoryWritable, resolveExecutable, resolveUserPath } from './paths'
import { normalizeHostname, resolveEffectiveSettings } from './profiles'
import { parseHttpUrl, parseOptionalHttpUrl, sanitizeTitle } from './validation'

export interface EnqueueInput {
  url: unknown
  pageUrl?: unknown
  title?: unknown
  clientId: string | null
  source: TaskSource
  cookies: CookieEntry[]
}

async function loadConfiguredCookies(filePath: string): Promise<CookieEntry[]> {
  let text: string
  try {
    text = await readFile(filePath, 'utf8')
  }
  catch (error) {
    throw new ReceiverError('COOKIE_FILE_NOT_FOUND', `Cookie 文件无法读取：${filePath}（${errorMessage(error)}）`, 400)
  }
  if (!text.trim()) return []
  const cookies = parseNetscapeCookies(text)
  if (cookies.length === 0) {
    const hasDataLine = text.split(/\r?\n/).some((line) => {
      const trimmed = line.trim()
      if (!trimmed) return false
      if (trimmed.startsWith('#HttpOnly_')) return true
      return !trimmed.startsWith('#')
    })
    if (hasDataLine) {
      throw new ReceiverError('COOKIE_FILE_INVALID', `Cookie 文件格式无法解析：${filePath}`, 400)
    }
    return []
  }
  return cookies
}

export class TaskService {
  constructor(private readonly deps: {
    configStore: ConfigStore
    paths: DataPaths
    db: ReceiverDatabase
    queue: TaskQueue
  }) {}

  async enqueue(input: EnqueueInput): Promise<TaskRecord> {
    const config = this.deps.configStore.current
    const baseDir = this.deps.configStore.baseDir
    const url = parseHttpUrl(input.url, 'url')
    const pageUrl = parseOptionalHttpUrl(input.pageUrl, 'pageUrl')
    const title = sanitizeTitle(input.title)
    const effective = resolveEffectiveSettings(config, url.hostname, pageUrl?.href)

    const downloadDirectory = resolveUserPath(baseDir, effective.downloadDirectory)
    await ensureDirectoryWritable(downloadDirectory)
    const runtimePath = await resolveExecutable(effective.ytdlp, baseDir)

    const cookieMode = effective.cookieMode as CookieMode
    const cookieFileSetting = effective.cookiesFile ? resolveUserPath(baseDir, effective.cookiesFile) : ''
    if (cookieMode === 'file' && !cookieFileSetting) {
      throw new ReceiverError('COOKIE_FILE_NOT_CONFIGURED', 'Cookie 模式为 file，但没有配置 Cookie 文件', 400)
    }
    const fileCookies = cookieMode === 'file' || cookieMode === 'merge'
      ? (cookieFileSetting ? await loadConfiguredCookies(cookieFileSetting) : [])
      : []
    const effectiveCookies = combineCookieEntries(cookieMode, fileCookies, input.cookies)

    const taskId = randomUUID()
    const now = new Date().toISOString()
    const cookieFile = effectiveCookies.length > 0 ? cookieFilePath(this.deps.paths, taskId) : null
    if (cookieFile) {
      try {
        await mkdir(this.deps.paths.cookiesDir, { recursive: true, mode: 0o700 })
        await writeFile(cookieFile, writeNetscapeCookies(effectiveCookies), { mode: 0o600, flag: 'wx' })
      }
      catch (error) {
        throw new ReceiverError('COOKIE_FILE_WRITE_FAILED', `Cookie 临时文件写入失败：${errorMessage(error)}`, 500)
      }
    }

    const task: TaskRecord = {
      id: taskId,
      createdAt: now,
      updatedAt: now,
      startedAt: null,
      finishedAt: null,
      status: 'queued',
      source: input.source,
      url: url.href,
      pageUrl: pageUrl?.href ?? null,
      site: normalizeHostname(url.hostname),
      title,
      clientId: input.clientId,
      profileName: effective.profileName,
      downloadDirectory,
      filenameTemplate: config.download.filenameTemplate,
      ytdlpPath: runtimePath,
      extraArgs: [...effective.extraArgs],
      referer: effective.referer || null,
      hasCookies: effectiveCookies.length > 0,
      progress: null,
      exitCode: null,
      error: null,
      outputPath: null,
      log: '',
    }

    try {
      if (this.deps.db.countQueued() >= config.download.maxPending) {
        throw new ReceiverError('QUEUE_FULL', `下载队列已满（最多 ${config.download.maxPending} 个等待任务）`, 429)
      }
      this.deps.db.insertTask(task)
    }
    catch (error) {
      if (cookieFile) await unlink(cookieFile).catch(() => undefined)
      throw error
    }

    this.deps.queue.pump()
    return task
  }
}

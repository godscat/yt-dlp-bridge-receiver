import type { ChildProcess } from 'node:child_process'
import type { ConfigStore } from './config'
import type { ReceiverDatabase, TaskRecord } from './db'
import type { DataPaths } from './paths-types'
import { readdir, unlink } from 'node:fs/promises'
import path from 'node:path'
import { errorMessage } from './errors'
import { cookieFilePath, ensureDirectoryWritable, fileExists } from './paths'
import { buildYtDlpArgs, parseOutputPath, parseProgressLine, runYtDlp, terminateProcess } from './runner'

const LOG_TAIL_LIMIT = 64 * 1024

interface RunningTask {
  taskId: string
  child: ChildProcess | null
  canceled: boolean
}

export type CancelTaskResult = 'canceled' | 'not-found' | 'not-cancelable'

export class TaskQueue {
  private readonly running = new Map<string, RunningTask>()
  private readonly launches = new Set<Promise<void>>()
  private started = false
  private stopped = false

  constructor(private readonly deps: {
    db: ReceiverDatabase
    configStore: ConfigStore
    paths: DataPaths
  }) {}

  async start(): Promise<void> {
    if (this.started) return
    this.started = true
    const interrupted = this.deps.db.markRunningInterrupted(new Date().toISOString())
    if (interrupted > 0) {
      console.warn(`[yt-dlp-bridge] 启动时发现 ${interrupted} 个中断任务，已标记为失败`)
    }
    await this.cleanupCookieFiles()
    this.pump()
  }

  async stop(): Promise<void> {
    this.stopped = true
    for (const running of this.running.values()) {
      if (running.child) terminateProcess(running.child)
    }
    const pending = [...this.launches]
    if (pending.length > 0) {
      await Promise.race([
        Promise.allSettled(pending),
        new Promise<void>(resolve => setTimeout(resolve, 8000)),
      ])
    }
  }

  pump(): void {
    if (!this.started || this.stopped) return
    const maxConcurrent = Math.max(1, this.deps.configStore.current.download.maxConcurrent)
    while (this.running.size < maxConcurrent) {
      let task: TaskRecord | null
      try {
        task = this.deps.db.claimNextQueued(new Date().toISOString())
      }
      catch (error) {
        console.error(`[yt-dlp-bridge] 领取排队任务失败：${errorMessage(error)}`)
        break
      }
      if (!task) break
      const controller: RunningTask = { taskId: task.id, child: null, canceled: false }
      this.running.set(task.id, controller)
      const launch = this.launch(task, controller)
      this.launches.add(launch)
      void launch.finally(() => this.launches.delete(launch))
    }
  }

  async cancelTask(taskId: string): Promise<CancelTaskResult> {
    const running = this.running.get(taskId)
    if (running) {
      running.canceled = true
      if (running.child) terminateProcess(running.child)
      return 'canceled'
    }

    const task = this.deps.db.getTask(taskId)
    if (!task) return 'not-found'
    if (task.status === 'queued') {
      const changed = this.deps.db.cancelQueuedTask(taskId, new Date().toISOString())
      if (changed) {
        await this.removeCookieFile(taskId)
        return 'canceled'
      }
      const claimed = this.running.get(taskId)
      if (claimed) {
        claimed.canceled = true
        if (claimed.child) terminateProcess(claimed.child)
        return 'canceled'
      }
    }
    return 'not-cancelable'
  }

  private async cleanupCookieFiles(): Promise<void> {
    const keep = new Set(this.deps.db.listQueuedTaskIds())
    let entries: string[]
    try {
      entries = await readdir(this.deps.paths.cookiesDir)
    }
    catch {
      return
    }
    for (const entry of entries) {
      if (!entry.endsWith('.txt')) continue
      const taskId = entry.slice(0, -4)
      if (keep.has(taskId)) continue
      await unlink(path.join(this.deps.paths.cookiesDir, entry)).catch(() => undefined)
    }
  }

  private async removeCookieFile(taskId: string): Promise<void> {
    await unlink(cookieFilePath(this.deps.paths, taskId)).catch(() => undefined)
  }

  private recordProgress(taskId: string, progress: number | null, log: string): void {
    try {
      this.deps.db.updateTaskProgress(taskId, progress, log, new Date().toISOString())
    }
    catch (error) {
      console.error(`[yt-dlp-bridge] 保存任务进度失败：${errorMessage(error)}`)
    }
  }

  private finishTask(task: TaskRecord, finish: Parameters<ReceiverDatabase['finishTask']>[1]): void {
    try {
      const changed = this.deps.db.finishTask(task.id, finish)
      if (!changed) console.warn(`[yt-dlp-bridge] 任务 ${task.id} 状态已变化，忽略结束更新`)
    }
    catch (error) {
      console.error(`[yt-dlp-bridge] 保存任务结束状态失败：${errorMessage(error)}`)
    }
  }

  private async launch(task: TaskRecord, controller: RunningTask): Promise<void> {
    const cookieFile = task.hasCookies ? cookieFilePath(this.deps.paths, task.id) : null
    let log = ''
    let progress: number | null = null
    let outputPath: string | null = null
    let lastFlush = 0

    const flush = (force: boolean): void => {
      const now = Date.now()
      if (!force && now - lastFlush < 1000) return
      lastFlush = now
      this.recordProgress(task.id, progress, log)
    }

    const onLine = (line: string): void => {
      log += `${line}\n`
      if (log.length > LOG_TAIL_LIMIT) log = log.slice(-LOG_TAIL_LIMIT)
      const parsedProgress = parseProgressLine(line)
      if (parsedProgress !== null) progress = parsedProgress
      const parsedOutput = parseOutputPath(line)
      if (parsedOutput !== null) outputPath = parsedOutput
      flush(false)
    }

    try {
      if (cookieFile && !(await fileExists(cookieFile))) {
        throw new Error('Cookie 临时文件缺失，请重新提交任务')
      }
      await ensureDirectoryWritable(task.downloadDirectory)
      if (controller.canceled) throw new Error('已取消')
      if (this.stopped) throw new Error('接收端正在关闭，任务已中断')
      const args = buildYtDlpArgs(task, cookieFile)
      const result = await runYtDlp({
        executable: task.ytdlpPath,
        args,
        cwd: task.downloadDirectory,
        onSpawn: (child) => {
          controller.child = child
        },
        onLine,
      })
      const finishedAt = new Date().toISOString()

      if (controller.canceled) {
        this.finishTask(task, {
          status: 'canceled',
          exitCode: result.exitCode,
          error: '已取消',
          outputPath,
          progress,
          log,
          finishedAt,
        })
      }
      else if (result.spawnError) {
        this.finishTask(task, {
          status: 'failed',
          exitCode: null,
          error: `无法启动 yt-dlp：${errorMessage(result.spawnError)}`,
          outputPath,
          progress,
          log,
          finishedAt,
        })
      }
      else if (result.exitCode === 0) {
        this.finishTask(task, {
          status: 'succeeded',
          exitCode: 0,
          error: null,
          outputPath,
          progress: progress ?? 100,
          log,
          finishedAt,
        })
      }
      else {
        const lastLine = log.trim().split(/\r?\n/).filter(Boolean).at(-1)
        const code = result.exitCode === null
          ? (result.signal ? `信号 ${result.signal}` : '未知状态')
          : String(result.exitCode)
        this.finishTask(task, {
          status: 'failed',
          exitCode: result.exitCode,
          error: lastLine ? `yt-dlp 退出（${code}）：${lastLine.slice(0, 300)}` : `yt-dlp 退出（${code}）`,
          outputPath,
          progress,
          log,
          finishedAt,
        })
      }
    }
    catch (error) {
      const message = errorMessage(error)
      this.finishTask(task, {
        status: controller.canceled ? 'canceled' : 'failed',
        exitCode: null,
        error: message,
        outputPath,
        progress,
        log: log || `${message}\n`,
        finishedAt: new Date().toISOString(),
      })
    }
    finally {
      if (cookieFile) await unlink(cookieFile).catch(() => undefined)
      this.running.delete(task.id)
      this.pump()
    }
  }
}

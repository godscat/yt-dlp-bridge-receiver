import type { TaskDetail, TaskSummary } from '../shared/types'
import type { TaskRecord } from './db'
import { fileExists } from './paths'

async function taskFileExists(task: TaskRecord): Promise<boolean | null> {
  if (task.status !== 'succeeded' || !task.outputPath) return null
  return fileExists(task.outputPath)
}

export async function toTaskSummary(task: TaskRecord): Promise<TaskSummary> {
  return {
    id: task.id,
    status: task.status,
    source: task.source,
    url: task.url,
    pageUrl: task.pageUrl,
    site: task.site,
    title: task.title,
    clientId: task.clientId,
    profileName: task.profileName,
    downloadDirectory: task.downloadDirectory,
    ytdlpPath: task.ytdlpPath,
    progress: task.progress,
    error: task.error,
    exitCode: task.exitCode,
    outputPath: task.outputPath,
    fileExists: await taskFileExists(task),
    createdAt: task.createdAt,
    startedAt: task.startedAt,
    finishedAt: task.finishedAt,
  }
}

export async function toTaskDetail(task: TaskRecord): Promise<TaskDetail> {
  return {
    ...await toTaskSummary(task),
    log: task.log,
    extraArgs: [...task.extraArgs],
    referer: task.referer,
    filenameTemplate: task.filenameTemplate,
    hasCookies: task.hasCookies,
  }
}

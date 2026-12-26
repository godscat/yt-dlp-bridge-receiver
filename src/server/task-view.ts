import type { TaskDetail, TaskSummary } from '../shared/types'
import type { TaskRecord } from './db'

export function toTaskSummary(task: TaskRecord): TaskSummary {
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
    createdAt: task.createdAt,
    startedAt: task.startedAt,
    finishedAt: task.finishedAt,
  }
}

export function toTaskDetail(task: TaskRecord): TaskDetail {
  return {
    ...toTaskSummary(task),
    log: task.log,
    extraArgs: [...task.extraArgs],
    referer: task.referer,
    filenameTemplate: task.filenameTemplate,
    hasCookies: task.hasCookies,
  }
}

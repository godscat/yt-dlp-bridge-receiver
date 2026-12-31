import type { FastifyInstance } from 'fastify'
import type { TaskStatus } from '../../shared/types'
import type { ReceiverContext } from '../context'
import {
  PROTOCOL_VERSION,
} from '../../shared/types'
import { editableConfig } from '../config'
import { ReceiverError } from '../errors'
import { formatEndpoint } from '../paths'
import { testYtDlpRuntime } from '../runtime-test'
import { sendTaskFile } from '../task-file'
import { toTaskDetail, toTaskSummary } from '../task-view'
import { isRecord, requireRecordBody } from '../validation'

const TASK_STATUSES: readonly TaskStatus[] = ['queued', 'running', 'succeeded', 'failed', 'canceled']

function ok<T>(data: T): { ok: true, data: T } {
  return { ok: true, data }
}

function currentAdminConfig(context: ReceiverContext) {
  const config = context.configStore.current
  return {
    server: { ...config.server },
    download: { ...config.download },
    ytdlp: { ...config.ytdlp, extraArgs: [...config.ytdlp.extraArgs] },
    cookies: { ...config.cookies },
    profiles: editableConfig(config),
    configPath: context.configStore.configPath,
    dataDir: context.paths.dataDir,
    warnings: context.configStore.warnings,
  }
}

function parseNonNegativeInt(input: unknown, fallback: number, max: number): number {
  if (input === undefined || input === '') return fallback
  if (typeof input !== 'string' || !/^\d+$/.test(input)) {
    throw new ReceiverError('INVALID_QUERY', '分页参数必须是非负整数', 400)
  }
  const value = Number.parseInt(input, 10)
  if (!Number.isSafeInteger(value) || value < 0 || value > max) {
    throw new ReceiverError('INVALID_QUERY', `分页参数超出范围（0 到 ${max}）`, 400)
  }
  return value
}

function parseTaskListQuery(query: unknown): { status?: TaskStatus, limit: number, offset: number } {
  const record = isRecord(query) ? query : {}
  let status: TaskStatus | undefined
  if (record.status !== undefined && record.status !== '') {
    if (typeof record.status !== 'string' || !TASK_STATUSES.includes(record.status as TaskStatus)) {
      throw new ReceiverError('INVALID_QUERY', 'status 参数无效', 400)
    }
    status = record.status as TaskStatus
  }
  const limit = parseNonNegativeInt(record.limit, 20, 100)
  if (limit < 1) throw new ReceiverError('INVALID_QUERY', 'limit 必须在 1 到 100 之间', 400)
  const offset = parseNonNegativeInt(record.offset, 0, 1_000_000)
  return { status, limit, offset }
}

export function registerAdminRoutes(app: FastifyInstance, context: ReceiverContext): void {
  app.get('/api/admin/status', async () => {
    const config = context.configStore.current
    return ok({
      version: context.version,
      protocolVersion: PROTOCOL_VERSION,
      uptimeSeconds: Math.max(0, Math.floor((Date.now() - context.startedAt) / 1000)),
      submitEndpoint: formatEndpoint(config.server.submitHost, config.server.submitPort),
      queue: context.db.countByStatus(),
      pairing: context.pairing.status(),
      configPath: context.configStore.configPath,
      dataDir: context.paths.dataDir,
      downloadDirectory: config.download.directory,
      ytdlpPath: config.ytdlp.path,
      warnings: context.configStore.warnings,
    })
  })

  app.get('/api/admin/pairing', async () => ok(context.pairing.status()))
  app.post('/api/admin/pairing/code', async () => ok(context.pairing.generate()))
  app.delete('/api/admin/pairing', async () => ok(context.pairing.close()))

  app.get('/api/admin/clients', async () => ok(context.db.listClients()))
  app.delete('/api/admin/clients/:id', async (request) => {
    const { id } = request.params as { id: string }
    if (!context.db.deleteClient(id)) {
      throw new ReceiverError('CLIENT_NOT_FOUND', '客户端不存在', 404)
    }
    return ok({})
  })

  app.get('/api/admin/config', async () => ok(currentAdminConfig(context)))
  app.put('/api/admin/config', async (request) => {
    await context.configStore.updateEditable(request.body)
    context.queue.pump()
    return ok(currentAdminConfig(context))
  })

  app.post('/api/admin/runtime/test', async (request) => {
    const body = isRecord(request.body) ? request.body : {}
    if (body.path !== undefined && typeof body.path !== 'string') {
      throw new ReceiverError('INVALID_REQUEST', 'path 必须是字符串', 400)
    }
    const input = typeof body.path === 'string' && body.path.trim()
      ? body.path.trim()
      : context.configStore.current.ytdlp.path
    const result = await testYtDlpRuntime(input, context.configStore.baseDir)
    return ok(result)
  })

  app.post('/api/admin/tasks', async (request) => {
    const body = requireRecordBody(request.body)
    const task = await context.taskService.enqueue({
      url: body.url,
      pageUrl: body.pageUrl,
      title: body.title,
      clientId: null,
      source: 'manual',
      cookies: [],
    })
    return ok({ taskId: task.id, message: '已加入下载队列' })
  })

  app.get('/api/admin/tasks', async (request) => {
    const filter = parseTaskListQuery(request.query)
    const result = context.db.listTasks(filter)
    return ok({
      items: await Promise.all(result.items.map(toTaskSummary)),
      total: result.total,
      limit: filter.limit,
      offset: filter.offset,
    })
  })

  app.post('/api/admin/tasks/cleanup', async () => {
    return ok({ deleted: context.db.cleanupSucceededTasks() })
  })

  app.get('/api/admin/tasks/:id', async (request) => {
    const { id } = request.params as { id: string }
    const task = context.db.getTask(id)
    if (!task) throw new ReceiverError('TASK_NOT_FOUND', '任务不存在', 404)
    return ok(await toTaskDetail(task))
  })

  app.get('/api/admin/tasks/:id/file', async (request, reply) => {
    const { id } = request.params as { id: string }
    const task = context.db.getTask(id)
    if (!task) throw new ReceiverError('TASK_NOT_FOUND', '任务不存在', 404)
    return sendTaskFile(task, request, reply)
  })

  app.post('/api/admin/tasks/:id/cancel', async (request) => {
    const { id } = request.params as { id: string }
    const result = await context.queue.cancelTask(id)
    if (result === 'not-found') throw new ReceiverError('TASK_NOT_FOUND', '任务不存在', 404)
    if (result === 'not-cancelable') throw new ReceiverError('TASK_NOT_CANCELABLE', '任务已结束，无法取消', 409)
    return ok({ taskId: id, status: 'canceled' as TaskStatus })
  })

  app.delete('/api/admin/tasks/:id', async (request) => {
    const { id } = request.params as { id: string }
    const task = context.db.getTask(id)
    if (!task) throw new ReceiverError('TASK_NOT_FOUND', '任务不存在', 404)
    if (task.status === 'queued' || task.status === 'running') {
      throw new ReceiverError('TASK_NOT_FINISHED', '任务尚未结束，请先取消', 409)
    }
    context.db.deleteTask(id)
    return ok({})
  })
}

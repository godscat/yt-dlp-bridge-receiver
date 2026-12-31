import type { TaskRecord } from '../src/server/db'
import type { TaskDetail, TaskListData, TaskSummary } from '../src/shared/types'
import { existsSync } from 'node:fs'
import { mkdir, rename, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createTestEnv, parseJsonBody } from './helpers'

const cleanupTasks: (() => Promise<void>)[] = []
const now = '2026-12-31T00:00:00.000Z'

afterEach(async () => {
  for (const cleanup of cleanupTasks.splice(0)) {
    await cleanup()
  }
})

async function env() {
  const created = await createTestEnv()
  cleanupTasks.push(created.cleanup)
  return created
}

function makeTask(dir: string, id: string, overrides: Partial<TaskRecord> = {}): TaskRecord {
  return {
    id,
    createdAt: now,
    updatedAt: now,
    startedAt: now,
    finishedAt: now,
    status: 'succeeded',
    source: 'manual',
    url: 'https://example.com/video/1',
    pageUrl: null,
    site: 'example.com',
    title: 'Test task',
    clientId: null,
    profileName: null,
    downloadDirectory: path.join(dir, 'downloads'),
    filenameTemplate: '%(title)s.%(ext)s',
    ytdlpPath: 'yt-dlp',
    extraArgs: [],
    referer: null,
    hasCookies: false,
    progress: 100,
    exitCode: 0,
    error: null,
    outputPath: null,
    log: '',
    ...overrides,
  }
}

async function writeFileIn(dir: string, name: string, content: string): Promise<string> {
  const filePath = path.join(dir, 'downloads', name)
  await mkdir(path.dirname(filePath), { recursive: true })
  await writeFile(filePath, content, 'utf8')
  return filePath
}

describe('task file availability', () => {
  it('returns fileExists for summaries and details and updates when the file moves', async () => {
    const testEnv = await env()
    const outputPath = await writeFileIn(testEnv.dir, 'available.mp4', 'video')
    const movedPath = path.join(testEnv.dir, 'downloads', 'moved.mp4')

    testEnv.db.insertTask(makeTask(testEnv.dir, 'task-succeeded', { outputPath }))
    testEnv.db.insertTask(makeTask(testEnv.dir, 'task-failed', { status: 'failed', outputPath }))
    testEnv.db.insertTask(makeTask(testEnv.dir, 'task-no-output', { outputPath: null }))
    testEnv.db.insertTask(makeTask(testEnv.dir, 'task-empty-output', { outputPath: '' }))

    const list = await testEnv.app.inject({ method: 'GET', url: '/api/admin/tasks?limit=100' })
    expect(list.statusCode).toBe(200)
    const items = parseJsonBody<{ ok: true, data: TaskListData }>(list.body).data.items
    const byId = new Map<string, TaskSummary>(items.map(item => [item.id, item]))
    expect(byId.get('task-succeeded')?.fileExists).toBe(true)
    expect(byId.get('task-failed')?.fileExists).toBeNull()
    expect(byId.get('task-no-output')?.fileExists).toBeNull()
    expect(byId.get('task-empty-output')?.fileExists).toBeNull()

    const detail = await testEnv.app.inject({ method: 'GET', url: '/api/admin/tasks/task-succeeded' })
    expect(detail.statusCode).toBe(200)
    const detailData = parseJsonBody<{ ok: true, data: TaskDetail }>(detail.body).data
    expect(detailData.fileExists).toBe(true)
    expect(detailData.outputPath).toBe(outputPath)

    await rename(outputPath, movedPath)

    const movedList = await testEnv.app.inject({ method: 'GET', url: '/api/admin/tasks?limit=100' })
    const movedItems = parseJsonBody<{ ok: true, data: TaskListData }>(movedList.body).data.items
    expect(movedItems.find(item => item.id === 'task-succeeded')?.fileExists).toBe(false)

    const movedDetail = await testEnv.app.inject({ method: 'GET', url: '/api/admin/tasks/task-succeeded' })
    const movedDetailData = parseJsonBody<{ ok: true, data: TaskDetail }>(movedDetail.body).data
    expect(movedDetailData.fileExists).toBe(false)
    expect(movedDetailData.status).toBe('succeeded')
    expect(testEnv.db.getTask('task-succeeded')?.status).toBe('succeeded')
  })

  it('streams full files and byte ranges with media types and safe dispositions', async () => {
    const testEnv = await env()
    const content = '0123456789abcdef'
    const outputPath = await writeFileIn(testEnv.dir, '雪 视频.mp4', content)
    testEnv.db.insertTask(makeTask(testEnv.dir, 'task-video', { outputPath }))

    const full = await testEnv.app.inject({ method: 'GET', url: '/api/admin/tasks/task-video/file' })
    expect(full.statusCode).toBe(200)
    expect(full.rawPayload.toString()).toBe(content)
    expect(full.headers['content-type']).toBe('video/mp4')
    expect(full.headers['content-length']).toBe(String(content.length))
    expect(full.headers['accept-ranges']).toBe('bytes')
    expect(full.headers['content-disposition']).toContain('inline;')
    expect(full.headers['content-disposition']).toContain('filename*=UTF-8\'\'%E9%9B%AA%20%E8%A7%86%E9%A2%91.mp4')
    expect(full.headers['x-content-type-options']).toBe('nosniff')
    expect(full.headers['referrer-policy']).toBe('no-referrer')
    expect(full.headers['cache-control']).toBe('no-store')

    const middle = await testEnv.app.inject({
      method: 'GET',
      url: '/api/admin/tasks/task-video/file',
      headers: { range: 'bytes=2-5' },
    })
    expect(middle.statusCode).toBe(206)
    expect(middle.rawPayload.toString()).toBe('2345')
    expect(middle.headers['content-range']).toBe('bytes 2-5/16')
    expect(middle.headers['content-length']).toBe('4')

    const openEnded = await testEnv.app.inject({
      method: 'GET',
      url: '/api/admin/tasks/task-video/file',
      headers: { range: 'bytes=10-' },
    })
    expect(openEnded.statusCode).toBe(206)
    expect(openEnded.rawPayload.toString()).toBe('abcdef')
    expect(openEnded.headers['content-range']).toBe('bytes 10-15/16')

    const suffix = await testEnv.app.inject({
      method: 'GET',
      url: '/api/admin/tasks/task-video/file',
      headers: { range: 'bytes=-4' },
    })
    expect(suffix.statusCode).toBe(206)
    expect(suffix.rawPayload.toString()).toBe('cdef')
    expect(suffix.headers['content-range']).toBe('bytes 12-15/16')

    for (const range of ['bytes=16-', 'bytes=5-2', 'bytes=0-1,4-5', 'items=0-1']) {
      const invalid = await testEnv.app.inject({
        method: 'GET',
        url: '/api/admin/tasks/task-video/file',
        headers: { range },
      })
      expect(invalid.statusCode).toBe(416)
      expect(invalid.headers['content-range']).toBe('bytes */16')
      expect(parseJsonBody<{ error: { code: string } }>(invalid.body).error.code).toBe('RANGE_NOT_SATISFIABLE')
    }
  })

  it('never serves non-media inline and rejects unavailable files', async () => {
    const testEnv = await env()
    const outputPath = await writeFileIn(testEnv.dir, 'danger.html', '<script>alert(1)</script>')
    const missingPath = path.join(testEnv.dir, 'downloads', 'missing.mp4')

    testEnv.db.insertTask(makeTask(testEnv.dir, 'task-html', { outputPath }))
    testEnv.db.insertTask(makeTask(testEnv.dir, 'task-missing', { outputPath: missingPath }))
    testEnv.db.insertTask(makeTask(testEnv.dir, 'task-directory', { outputPath: testEnv.dir }))
    testEnv.db.insertTask(makeTask(testEnv.dir, 'task-queued', { status: 'queued', outputPath }))
    testEnv.db.insertTask(makeTask(testEnv.dir, 'task-no-output', { outputPath: null }))

    const html = await testEnv.app.inject({ method: 'GET', url: '/api/admin/tasks/task-html/file' })
    expect(html.statusCode).toBe(200)
    expect(html.headers['content-type']).toBe('application/octet-stream')
    expect(html.headers['content-disposition']).toContain('attachment;')
    expect(html.headers['x-content-type-options']).toBe('nosniff')

    for (const id of ['task-missing', 'task-directory']) {
      const missing = await testEnv.app.inject({ method: 'GET', url: `/api/admin/tasks/${id}/file` })
      expect(missing.statusCode).toBe(404)
      expect(parseJsonBody<{ error: { code: string } }>(missing.body).error.code).toBe('TASK_FILE_NOT_FOUND')
    }

    for (const id of ['task-queued', 'task-no-output']) {
      const unavailable = await testEnv.app.inject({ method: 'GET', url: `/api/admin/tasks/${id}/file` })
      expect(unavailable.statusCode).toBe(409)
      expect(parseJsonBody<{ error: { code: string } }>(unavailable.body).error.code).toBe('TASK_FILE_UNAVAILABLE')
    }

    const missingTask = await testEnv.app.inject({ method: 'GET', url: '/api/admin/tasks/task-unknown/file' })
    expect(missingTask.statusCode).toBe(404)
    expect(parseJsonBody<{ error: { code: string } }>(missingTask.body).error.code).toBe('TASK_NOT_FOUND')
  })
})

describe('task cleanup', () => {
  it('deletes only succeeded task records and leaves output files on disk', async () => {
    const testEnv = await env()
    const outputPath = await writeFileIn(testEnv.dir, 'keep-me.mp4', 'video')
    const secondOutputPath = await writeFileIn(testEnv.dir, 'keep-me-too.mp4', 'video')

    testEnv.db.insertTask(makeTask(testEnv.dir, 'task-succeeded-1', { outputPath }))
    testEnv.db.insertTask(makeTask(testEnv.dir, 'task-succeeded-2', { outputPath: secondOutputPath }))
    testEnv.db.insertTask(makeTask(testEnv.dir, 'task-failed', { status: 'failed', outputPath }))
    testEnv.db.insertTask(makeTask(testEnv.dir, 'task-canceled', { status: 'canceled', outputPath }))
    testEnv.db.insertTask(makeTask(testEnv.dir, 'task-queued', { status: 'queued', outputPath }))
    testEnv.db.insertTask(makeTask(testEnv.dir, 'task-running', { status: 'running', outputPath }))

    const cleanup = await testEnv.app.inject({ method: 'POST', url: '/api/admin/tasks/cleanup' })
    expect(cleanup.statusCode).toBe(200)
    expect(parseJsonBody<{ ok: true, data: { deleted: number } }>(cleanup.body)).toEqual({
      ok: true,
      data: { deleted: 2 },
    })

    expect(testEnv.db.getTask('task-succeeded-1')).toBeNull()
    expect(testEnv.db.getTask('task-succeeded-2')).toBeNull()
    for (const id of ['task-failed', 'task-canceled', 'task-queued', 'task-running']) {
      expect(testEnv.db.getTask(id)?.id).toBe(id)
    }
    expect(existsSync(outputPath)).toBe(true)
    expect(existsSync(secondOutputPath)).toBe(true)

    const secondCleanup = await testEnv.app.inject({ method: 'POST', url: '/api/admin/tasks/cleanup' })
    expect(secondCleanup.statusCode).toBe(200)
    expect(parseJsonBody<{ ok: true, data: { deleted: number } }>(secondCleanup.body).data.deleted).toBe(0)
  })
})

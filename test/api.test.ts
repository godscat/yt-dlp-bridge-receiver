import type { AdminConfigData, EditableConfig, TaskDetail, TaskListData, TaskSummary } from '../src/shared/types'
import { existsSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { hashToken } from '../src/server/auth'
import { cookieFilePath } from '../src/server/paths'
import { findBuiltinPreset } from '../src/shared/presets'
import {
  createTestEnv,
  generatePairCode,
  makeToken,
  pairTestClient,
  parseJsonBody,
  writeExecutableScript,
} from './helpers'

const cleanupTasks: (() => Promise<void>)[] = []

afterEach(async () => {
  for (const cleanup of cleanupTasks.splice(0)) {
    await cleanup()
  }
})

async function env(options: Parameters<typeof createTestEnv>[0] = {}) {
  const created = await createTestEnv(options)
  cleanupTasks.push(created.cleanup)
  return created
}

describe('submit API', () => {
  it('serves health, pairs a client, hashes its token, and queues a task', async () => {
    const testEnv = await env()
    const health = await testEnv.submitApp.inject({ method: 'GET', url: '/api/v1/health' })
    expect(health.statusCode).toBe(200)
    expect(parseJsonBody(health.body)).toEqual({
      ok: true,
      protocolVersion: 1,
      service: 'yt-dlp-bridge',
    })

    const token = makeToken()
    const pairPayload = {
      protocolVersion: 1,
      code: '123456',
      token,
      client: { id: 'client-1', name: 'Test Browser' },
    }
    const closed = await testEnv.submitApp.inject({ method: 'POST', url: '/api/v1/pair', payload: pairPayload })
    expect(closed.statusCode).toBe(409)
    expect(parseJsonBody<{ error: { code: string } }>(closed.body).error.code).toBe('PAIRING_CLOSED')

    const code = await generatePairCode(testEnv)
    const paired = await testEnv.submitApp.inject({
      method: 'POST',
      url: '/api/v1/pair',
      payload: { ...pairPayload, code },
    })
    expect(paired.statusCode).toBe(200)
    expect(parseJsonBody(paired.body)).toEqual({ ok: true, message: '配对成功' })

    const client = testEnv.db.getClient('client-1')
    expect(client?.tokenHash).toBe(hashToken(token))
    expect(client?.tokenHash).not.toBe(token)
    expect(client?.name).toBe('Test Browser')

    const reused = await testEnv.submitApp.inject({
      method: 'POST',
      url: '/api/v1/pair',
      payload: { ...pairPayload, code },
    })
    expect(reused.statusCode).toBe(410)
    expect(parseJsonBody<{ error: { code: string } }>(reused.body).error.code).toBe('PAIR_CODE_EXPIRED')

    const unauthorized = await testEnv.submitApp.inject({
      method: 'POST',
      url: '/api/v1/submit',
      payload: { protocolVersion: 1, clientId: 'client-1', url: 'https://www.douyin.com/video/1', cookies: [] },
    })
    expect(unauthorized.statusCode).toBe(401)
    expect(parseJsonBody<{ error: { code: string } }>(unauthorized.body).error.code).toBe('UNAUTHORIZED')

    const wrongClient = await testEnv.submitApp.inject({
      method: 'POST',
      url: '/api/v1/submit',
      headers: { authorization: `Bearer ${token}` },
      payload: { protocolVersion: 1, clientId: 'other-client', url: 'https://www.douyin.com/video/1', cookies: [] },
    })
    expect(wrongClient.statusCode).toBe(401)

    const submit = await testEnv.submitApp.inject({
      method: 'POST',
      url: '/api/v1/submit',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        protocolVersion: 1,
        clientId: 'client-1',
        url: 'https://www.douyin.com/video/123',
        pageUrl: 'https://www.douyin.com/?recommend=1',
        site: 'www.douyin.com',
        title: 'Test video',
        cookies: [
          {
            name: 'ttwid',
            value: '',
            domain: '.douyin.com',
            path: '/',
            secure: true,
            httpOnly: true,
            session: true,
          },
        ],
      },
    })
    expect(submit.statusCode).toBe(200)
    const submitBody = parseJsonBody<{ ok: true, taskId: string, message: string }>(submit.body)
    expect(submitBody.ok).toBe(true)
    expect(submitBody.message).toBe('已加入下载队列')
    expect(submitBody.taskId).toMatch(/^[0-9a-f-]{36}$/)

    const task = testEnv.db.getTask(submitBody.taskId)
    expect(task).toMatchObject({
      status: 'queued',
      source: 'sender',
      clientId: 'client-1',
      hasCookies: true,
      site: 'www.douyin.com',
      title: 'Test video',
      downloadDirectory: path.join(testEnv.dir, 'downloads'),
    })
    const cookieFile = cookieFilePath(testEnv.paths, submitBody.taskId)
    expect(existsSync(cookieFile)).toBe(true)
    const cookieText = await readFile(cookieFile, 'utf8')
    expect(cookieText).toContain('#HttpOnly_.douyin.com\tTRUE\t/\tTRUE\t0\tttwid\t')

    const invalidUrl = await testEnv.submitApp.inject({
      method: 'POST',
      url: '/api/v1/submit',
      headers: { authorization: `Bearer ${token}` },
      payload: { protocolVersion: 1, clientId: 'client-1', url: 'file:///etc/passwd', cookies: [] },
    })
    expect(invalidUrl.statusCode).toBe(400)
    expect(parseJsonBody<{ error: { code: string } }>(invalidUrl.body).error.code).toBe('INVALID_URL')

    const badVersion = await testEnv.submitApp.inject({
      method: 'POST',
      url: '/api/v1/submit',
      headers: { authorization: `Bearer ${token}` },
      payload: { protocolVersion: 2, clientId: 'client-1', url: 'https://example.com/video', cookies: [] },
    })
    expect(badVersion.statusCode).toBe(400)
    expect(parseJsonBody<{ error: { code: string } }>(badVersion.body).error.code).toBe('UNSUPPORTED_PROTOCOL_VERSION')

    const badCookies = await testEnv.submitApp.inject({
      method: 'POST',
      url: '/api/v1/submit',
      headers: { authorization: `Bearer ${token}` },
      payload: { protocolVersion: 1, clientId: 'client-1', url: 'https://example.com/video', cookies: 'nope' },
    })
    expect(badCookies.statusCode).toBe(400)
    expect(parseJsonBody<{ error: { code: string } }>(badCookies.body).error.code).toBe('INVALID_COOKIES')
  })

  it('rejects env with response codes and enforces the queue limit', async () => {
    const testEnv = await env({ maxPending: 1 })
    const token = makeToken()
    await pairTestClient(testEnv, token)

    const first = await testEnv.submitApp.inject({
      method: 'POST',
      url: '/api/v1/submit',
      headers: { authorization: `Bearer ${token}` },
      payload: { protocolVersion: 1, clientId: 'test-client', url: 'https://example.com/video/1', cookies: [] },
    })
    expect(first.statusCode).toBe(200)
    const second = await testEnv.submitApp.inject({
      method: 'POST',
      url: '/api/v1/submit',
      headers: { authorization: `Bearer ${token}` },
      payload: { protocolVersion: 1, clientId: 'test-client', url: 'https://example.com/video/2', cookies: [] },
    })
    expect(second.statusCode).toBe(429)
    expect(parseJsonBody<{ error: { code: string } }>(second.body).error.code).toBe('QUEUE_FULL')
  })

  it('returns 415 and 400 for wrong request formats', async () => {
    const testEnv = await env()
    const wrongType = await testEnv.submitApp.inject({
      method: 'POST',
      url: '/api/v1/pair',
      headers: { 'content-type': 'application/xml' },
      payload: '<hello />',
    })
    expect(wrongType.statusCode).toBe(415)

    const invalidJson = await testEnv.submitApp.inject({
      method: 'POST',
      url: '/api/v1/pair',
      headers: { 'content-type': 'application/json' },
      payload: '{bad json',
    })
    expect(invalidJson.statusCode).toBe(400)
    expect(parseJsonBody<{ error: { code: string } }>(invalidJson.body).error.code).toBe('INVALID_JSON')
  })
})

describe('admin API', () => {
  it('reads and updates config with profiles, and validates paths', async () => {
    const testEnv = await env()
    const configResponse = await testEnv.adminApp.inject({ method: 'GET', url: '/api/admin/config' })
    expect(configResponse.statusCode).toBe(200)
    const configBody = parseJsonBody<{ ok: true, data: AdminConfigData }>(configResponse.body)
    expect(configBody.data.profiles).toEqual([])
    expect(configBody.data.server.submitPort).toBe(17826)

    const editable: EditableConfig = {
      download: { ...configBody.data.download, maxConcurrent: 3 },
      ytdlp: { ...configBody.data.ytdlp, extraArgs: ['--write-subs'] },
      cookies: { ...configBody.data.cookies },
      profiles: [
        {
          name: 'example',
          match: ['example.com'],
          downloadDirectory: path.join(testEnv.dir, 'example-downloads'),
          ytdlp: '',
          preset: '',
          cookieMode: '',
          cookiesFile: '',
          extraArgs: ['--no-playlist'],
          referer: '',
        },
      ],
    }
    const saved = await testEnv.adminApp.inject({ method: 'PUT', url: '/api/admin/config', payload: editable })
    expect(saved.statusCode).toBe(200)
    const savedBody = parseJsonBody<{ ok: true, data: AdminConfigData }>(saved.body)
    expect(savedBody.data.profiles[0]?.name).toBe('example')
    expect(savedBody.data.download.maxConcurrent).toBe(3)
    expect(testEnv.configStore.current.profiles.example?.downloadDirectory)
      .toBe(path.join(testEnv.dir, 'example-downloads'))
    expect(existsSync(path.join(testEnv.dir, 'example-downloads'))).toBe(true)

    const invalid = await testEnv.adminApp.inject({
      method: 'PUT',
      url: '/api/admin/config',
      payload: { ...editable, ytdlp: { ...editable.ytdlp, path: path.join(testEnv.dir, 'missing') } },
    })
    expect(invalid.statusCode).toBe(400)
    expect(parseJsonBody<{ error: { code: string } }>(invalid.body).error.code).toBe('CONFIG_INVALID')

    const status = await testEnv.adminApp.inject({ method: 'GET', url: '/api/admin/status' })
    expect(status.statusCode).toBe(200)
    const statusBody = parseJsonBody<{ ok: true, data: { queue: Record<string, number>, submitEndpoint: string } }>(status.body)
    expect(statusBody.data.submitEndpoint).toBe('http://127.0.0.1:17826')
    expect(statusBody.data.queue.queued).toBe(0)
  })

  it('supports manual submit, listing, detail, cancel, and delete', async () => {
    const testEnv = await env()
    const submit = await testEnv.adminApp.inject({
      method: 'POST',
      url: '/api/admin/tasks',
      payload: { url: 'https://example.com/video/9', title: 'Manual video' },
    })
    expect(submit.statusCode).toBe(200)
    const taskId = parseJsonBody<{ data: { taskId: string } }>(submit.body).data.taskId
    const task = testEnv.db.getTask(taskId)
    expect(task).toMatchObject({
      source: 'manual',
      clientId: null,
      status: 'queued',
      title: 'Manual video',
      hasCookies: false,
    })
    expect(task?.profileName).toBeNull()

    const list = await testEnv.adminApp.inject({ method: 'GET', url: '/api/admin/tasks' })
    const listBody = parseJsonBody<{ ok: true, data: TaskListData }>(list.body)
    expect(listBody.data.total).toBe(1)
    expect(listBody.data.items[0]?.id).toBe(taskId)

    const filtered = await testEnv.adminApp.inject({ method: 'GET', url: '/api/admin/tasks?status=running' })
    expect(parseJsonBody<{ data: TaskListData }>(filtered.body).data.total).toBe(0)
    const badFilter = await testEnv.adminApp.inject({ method: 'GET', url: '/api/admin/tasks?status=nope' })
    expect(badFilter.statusCode).toBe(400)

    const detail = await testEnv.adminApp.inject({ method: 'GET', url: `/api/admin/tasks/${taskId}` })
    expect(detail.statusCode).toBe(200)
    const detailBody = parseJsonBody<{ ok: true, data: TaskDetail }>(detail.body)
    expect(detailBody.data.id).toBe(taskId)
    expect(typeof detailBody.data.log).toBe('string')

    const deleteQueued = await testEnv.adminApp.inject({ method: 'DELETE', url: `/api/admin/tasks/${taskId}` })
    expect(deleteQueued.statusCode).toBe(409)
    expect(parseJsonBody<{ error: { code: string } }>(deleteQueued.body).error.code).toBe('TASK_NOT_FINISHED')

    const cancel = await testEnv.adminApp.inject({ method: 'POST', url: `/api/admin/tasks/${taskId}/cancel` })
    expect(cancel.statusCode).toBe(200)
    expect(testEnv.db.getTask(taskId)?.status).toBe('canceled')

    const cancelAgain = await testEnv.adminApp.inject({ method: 'POST', url: `/api/admin/tasks/${taskId}/cancel` })
    expect(cancelAgain.statusCode).toBe(409)
    expect(parseJsonBody<{ error: { code: string } }>(cancelAgain.body).error.code).toBe('TASK_NOT_CANCELABLE')

    const deleted = await testEnv.adminApp.inject({ method: 'DELETE', url: `/api/admin/tasks/${taskId}` })
    expect(deleted.statusCode).toBe(200)
    const missing = await testEnv.adminApp.inject({ method: 'GET', url: `/api/admin/tasks/${taskId}` })
    expect(missing.statusCode).toBe(404)
    expect(parseJsonBody<{ error: { code: string } }>(missing.body).error.code).toBe('TASK_NOT_FOUND')
  })

  it('lists and revokes clients, and reports a missing runtime', async () => {
    const testEnv = await env()
    const token = makeToken()
    await pairTestClient(testEnv, token, 'client-revoke', 'Revocable Browser')

    const clients = await testEnv.adminApp.inject({ method: 'GET', url: '/api/admin/clients' })
    expect(clients.statusCode).toBe(200)
    const clientRows = parseJsonBody<{ ok: true, data: { id: string, name: string }[] }>(clients.body).data
    expect(clientRows).toHaveLength(1)
    expect(clientRows[0]).toMatchObject({ id: 'client-revoke', name: 'Revocable Browser' })
    expect(clientRows[0]).not.toHaveProperty('tokenHash')

    const revoke = await testEnv.adminApp.inject({ method: 'DELETE', url: '/api/admin/clients/client-revoke' })
    expect(revoke.statusCode).toBe(200)
    const submitAfterRevoke = await testEnv.submitApp.inject({
      method: 'POST',
      url: '/api/v1/submit',
      headers: { authorization: `Bearer ${token}` },
      payload: { protocolVersion: 1, clientId: 'client-revoke', url: 'https://example.com/video', cookies: [] },
    })
    expect(submitAfterRevoke.statusCode).toBe(401)

    const missingRuntime = await testEnv.adminApp.inject({
      method: 'POST',
      url: '/api/admin/runtime/test',
      payload: { path: path.join(testEnv.dir, 'missing') },
    })
    expect(missingRuntime.statusCode).toBe(400)
    expect(parseJsonBody<{ error: { code: string } }>(missingRuntime.body).error.code).toBe('RUNTIME_NOT_FOUND')
  })

  it.skipIf(process.platform === 'win32')('tests a working yt-dlp runtime', async () => {
    const testEnv = await env()
    const script = await writeExecutableScript(
      path.join(testEnv.dir, 'fake-version.sh'),
      '#!/bin/sh\necho "2026.99.1"\n',
    )
    const runtime = await testEnv.adminApp.inject({
      method: 'POST',
      url: '/api/admin/runtime/test',
      payload: { path: script },
    })
    expect(runtime.statusCode).toBe(200)
    const runtimeBody = parseJsonBody<{ ok: true, data: { version: string, resolvedPath: string } }>(runtime.body)
    expect(runtimeBody.data.version).toBe('2026.99.1')
    expect(runtimeBody.data.resolvedPath).toBe(script)
  })

  it('manages pairing codes through the admin API', async () => {
    const testEnv = await env()
    const initial = await testEnv.adminApp.inject({ method: 'GET', url: '/api/admin/pairing' })
    expect(parseJsonBody<{ data: { state: string } }>(initial.body).data.state).toBe('none')

    const generated = await testEnv.adminApp.inject({ method: 'POST', url: '/api/admin/pairing/code' })
    const generatedBody = parseJsonBody<{ data: { state: string, code: string } }>(generated.body)
    expect(generatedBody.data.state).toBe('active')
    expect(generatedBody.data.code).toMatch(/^\d{6}$/)

    const closed = await testEnv.adminApp.inject({ method: 'DELETE', url: '/api/admin/pairing' })
    expect(parseJsonBody<{ data: { state: string } }>(closed.body).data.state).toBe('none')

    const token = makeToken()
    const code = await generatePairCode(testEnv)
    const badCode = code === '000000' ? '000001' : '000000'
    const wrong = await testEnv.submitApp.inject({
      method: 'POST',
      url: '/api/v1/pair',
      payload: { protocolVersion: 1, code: badCode, token, client: { id: 'client-x' } },
    })
    expect(wrong.statusCode).toBe(400)
    expect(parseJsonBody<{ error: { code: string } }>(wrong.body).error.code).toBe('PAIR_CODE_INVALID')
  })

  it('stores MediaDownloader preset args in a queued task', async () => {
    const testEnv = await env()
    const configResponse = await testEnv.adminApp.inject({ method: 'GET', url: '/api/admin/config' })
    const config = parseJsonBody<{ ok: true, data: AdminConfigData }>(configResponse.body).data
    const editable: EditableConfig = {
      download: { ...config.download },
      ytdlp: { ...config.ytdlp, preset: 'other-best-av', extraArgs: ['--global-extra'] },
      cookies: { ...config.cookies },
      profiles: [{
        name: 'example',
        match: ['example.com'],
        downloadDirectory: '',
        ytdlp: '',
        preset: '',
        cookieMode: '',
        cookiesFile: '',
        extraArgs: ['--profile-extra'],
        referer: '',
      }],
    }
    const saved = await testEnv.adminApp.inject({ method: 'PUT', url: '/api/admin/config', payload: editable })
    expect(saved.statusCode).toBe(200)

    const submit = await testEnv.adminApp.inject({
      method: 'POST',
      url: '/api/admin/tasks',
      payload: { url: 'https://example.com/video/preset' },
    })
    expect(submit.statusCode).toBe(200)
    const taskId = parseJsonBody<{ data: { taskId: string } }>(submit.body).data.taskId
    const expectedPresetArgs = findBuiltinPreset('other-best-av')?.args ?? []
    const task = testEnv.db.getTask(taskId)
    expect(task?.extraArgs).toEqual(['--global-extra', ...expectedPresetArgs, '--profile-extra'])

    const detail = await testEnv.adminApp.inject({ method: 'GET', url: `/api/admin/tasks/${taskId}` })
    const detailData = parseJsonBody<{ ok: true, data: TaskDetail }>(detail.body).data
    expect(detailData.hasCookies).toBe(false)
    expect(detailData.extraArgs).toEqual(task?.extraArgs)
  })
})

describe('queue limit and manual cookie file', () => {
  it('manual submit uses the configured cookie file', async () => {
    const testEnv = await env({
      configure: async (dir, config) => {
        const cookieFile = path.join(dir, 'cookies.txt')
        await writeFile(cookieFile, '# Netscape HTTP Cookie File\n.example.com\tTRUE\t/\tFALSE\t0\tmanual\tcookie\n', 'utf8')
        config.cookies = { mode: 'file', file: cookieFile }
      },
    })
    const submit = await testEnv.adminApp.inject({
      method: 'POST',
      url: '/api/admin/tasks',
      payload: { url: 'https://example.com/video/7' },
    })
    expect(submit.statusCode).toBe(200)
    const taskId = parseJsonBody<{ data: { taskId: string } }>(submit.body).data.taskId
    const task = testEnv.db.getTask(taskId)
    expect(task?.hasCookies).toBe(true)
    const cookieFile = cookieFilePath(testEnv.paths, taskId)
    expect(existsSync(cookieFile)).toBe(true)
    const text = await readFile(cookieFile, 'utf8')
    expect(text).toContain('manual\tcookie')
  })
})

describe('task summary shape', () => {
  it('does not expose cookie content in task summaries', async () => {
    const testEnv = await env()
    const token = makeToken()
    await pairTestClient(testEnv, token)
    const submit = await testEnv.submitApp.inject({
      method: 'POST',
      url: '/api/v1/submit',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        protocolVersion: 1,
        clientId: 'test-client',
        url: 'https://example.com/video/secret',
        cookies: [{
          name: 'secret-cookie',
          value: 'very-secret-value',
          domain: '.example.com',
          path: '/',
          secure: false,
          httpOnly: false,
          session: true,
        }],
      },
    })
    expect(submit.statusCode).toBe(200)
    const list = await testEnv.adminApp.inject({ method: 'GET', url: '/api/admin/tasks' })
    expect(list.body).not.toContain('very-secret-value')
    const items = parseJsonBody<{ data: TaskListData }>(list.body).data.items
    const summary: TaskSummary | undefined = items[0]
    expect(summary).toBeDefined()
    const detail = await testEnv.adminApp.inject({ method: 'GET', url: `/api/admin/tasks/${summary?.id}` })
    expect(detail.body).not.toContain('very-secret-value')
  })
})

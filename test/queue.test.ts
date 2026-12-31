import { existsSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { writeNetscapeCookies } from '../src/server/cookies'
import { cookieFilePath } from '../src/server/paths'
import {
  createTestEnv,
  makeToken,
  pairTestClient,
  parseJsonBody,
  waitForTask,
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

const skipOnWindows = process.platform === 'win32'

describe.skipIf(skipOnWindows)('task queue with fake yt-dlp', () => {
  it('runs a task, passes profile settings and merged cookies, then deletes the temp cookie file', async () => {
    let scriptPath = ''
    const testEnv = await env({
      startQueue: true,
      configure: async (dir, config) => {
        scriptPath = await writeExecutableScript(path.join(dir, 'fake-yt-dlp.sh'), `#!/bin/sh
outdir=""
cookiefile=""
prev=""
for arg in "$@"; do
  if [ "$prev" = "-P" ]; then outdir="$arg"; fi
  if [ "$prev" = "--cookies" ]; then cookiefile="$arg"; fi
  prev="$arg"
done
mkdir -p "$outdir"
printf '%s\\n' "$@" > "$outdir/args.txt"
if [ -n "$cookiefile" ]; then cp "$cookiefile" "$outdir/captured-cookies.txt"; fi
echo "[download]  50.0% of 1MiB at 1MiB/s ETA 00:01"
echo "[download] Destination: $outdir/video.mp4"
echo "[download] 100% of 1MiB in 00:01"
exit 0
`)
        config.ytdlp.path = scriptPath
        config.cookies.mode = 'merge'
        const cookieFile = path.join(dir, 'cookies.txt')
        await writeFile(cookieFile, writeNetscapeCookies([
          {
            name: 'shared',
            value: 'from-file',
            domain: '.example.com',
            path: '/',
            secure: false,
            httpOnly: false,
            session: true,
          },
          {
            name: 'fileonly',
            value: 'file-value',
            domain: '.example.com',
            path: '/',
            secure: false,
            httpOnly: false,
            session: true,
          },
        ]), 'utf8')
        config.cookies.file = cookieFile
        config.profiles.example = {
          match: ['example.com'],
          downloadDirectory: path.join(dir, 'profile-downloads'),
          ytdlp: '',
          preset: '',
          cookieMode: '',
          cookiesFile: '',
          extraArgs: ['--write-subs'],
          referer: '',
        }
      },
    })

    const token = makeToken()
    await pairTestClient(testEnv, token)
    const submit = await testEnv.app.inject({
      method: 'POST',
      url: '/api/v1/submit',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        protocolVersion: 1,
        clientId: 'test-client',
        url: 'https://www.example.com/video/1',
        pageUrl: 'https://www.example.com/watch/1',
        title: 'Flow video',
        cookies: [{
          name: 'shared',
          value: 'from-browser',
          domain: '.example.com',
          path: '/',
          secure: false,
          httpOnly: true,
          session: true,
        }],
      },
    })
    expect(submit.statusCode).toBe(200)
    const taskId = parseJsonBody<{ taskId: string }>(submit.body).taskId

    const task = await waitForTask(testEnv, taskId, current => current.status === 'succeeded')
    expect(task).toMatchObject({
      status: 'succeeded',
      exitCode: 0,
      progress: 100,
      profileName: 'example',
      ytdlpPath: scriptPath,
      downloadDirectory: path.join(testEnv.dir, 'profile-downloads'),
      outputPath: path.join(testEnv.dir, 'profile-downloads', 'video.mp4'),
    })
    expect(task.log).toContain('[download]  50.0%')
    expect(existsSync(cookieFilePath(testEnv.paths, taskId))).toBe(false)

    const argsText = await readFile(path.join(testEnv.dir, 'profile-downloads', 'args.txt'), 'utf8')
    const args = argsText.split('\n').filter(Boolean)
    expect(args).toContain('--ignore-config')
    expect(args).toContain('--no-playlist')
    expect(args[args.indexOf('--encoding') + 1]).toBe('utf-8')
    expect(args).toContain('--write-subs')
    expect(args).toContain('--referer')
    expect(args).toContain('https://www.example.com/watch/1')
    expect(args).toContain('https://www.example.com/video/1')
    expect(args[args.indexOf('-P') + 1]).toBe(path.join(testEnv.dir, 'profile-downloads'))

    const captured = await readFile(path.join(testEnv.dir, 'profile-downloads', 'captured-cookies.txt'), 'utf8')
    expect(captured).toContain('#HttpOnly_.example.com\tTRUE\t/\tFALSE\t0\tshared\tfrom-browser')
    expect(captured).toContain('fileonly\tfile-value')
    expect(captured).not.toContain('shared\tfrom-file')
  })

  it('marks a failing yt-dlp process as failed and keeps the log tail', async () => {
    const testEnv = await env({
      startQueue: true,
      configure: async (dir, config) => {
        config.ytdlp.path = await writeExecutableScript(path.join(dir, 'fail.sh'), `#!/bin/sh
echo "[download]  20.0% of 1MiB at 1MiB/s ETA 00:01"
echo "ERROR: boom" >&2
exit 3
`)
      },
    })
    const submit = await testEnv.app.inject({
      method: 'POST',
      url: '/api/admin/tasks',
      payload: { url: 'https://example.com/video/2' },
    })
    const taskId = parseJsonBody<{ data: { taskId: string } }>(submit.body).data.taskId
    const task = await waitForTask(testEnv, taskId, current => current.status === 'failed')
    expect(task.exitCode).toBe(3)
    expect(task.progress).toBe(20)
    expect(task.error).toContain('yt-dlp 退出（3）')
    expect(task.error).toContain('ERROR: boom')
    expect(task.log).toContain('[download]  20.0%')
    expect(task.log).toContain('ERROR: boom')
  })

  it('cancels a running task and terminates the process', async () => {
    const testEnv = await env({
      startQueue: true,
      configure: async (dir, config) => {
        config.ytdlp.path = await writeExecutableScript(path.join(dir, 'slow.sh'), `#!/bin/sh
echo "[download]  10.0% of 1MiB at 1MiB/s ETA 00:10"
exec sleep 30
`)
      },
    })
    const submit = await testEnv.app.inject({
      method: 'POST',
      url: '/api/admin/tasks',
      payload: { url: 'https://example.com/video/3' },
    })
    const taskId = parseJsonBody<{ data: { taskId: string } }>(submit.body).data.taskId
    await waitForTask(testEnv, taskId, current => current.status === 'running')

    const cancel = await testEnv.app.inject({ method: 'POST', url: `/api/admin/tasks/${taskId}/cancel` })
    expect(cancel.statusCode).toBe(200)
    const task = await waitForTask(testEnv, taskId, current => current.status === 'canceled')
    expect(task.error).toBe('已取消')
  })
})

describe('queue recovery and queued cancellation', () => {
  it('marks running tasks as interrupted on startup and removes their cookie files', async () => {
    const testEnv = await env()
    const token = makeToken()
    await pairTestClient(testEnv, token)
    const submit = await testEnv.app.inject({
      method: 'POST',
      url: '/api/v1/submit',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        protocolVersion: 1,
        clientId: 'test-client',
        url: 'https://example.com/video/4',
        cookies: [{
          name: 'recovery',
          value: 'value',
          domain: '.example.com',
          path: '/',
          secure: false,
          httpOnly: false,
          session: true,
        }],
      },
    })
    const taskId = parseJsonBody<{ taskId: string }>(submit.body).taskId
    const cookieFile = cookieFilePath(testEnv.paths, taskId)
    expect(existsSync(cookieFile)).toBe(true)

    const claimed = testEnv.db.claimNextQueued(new Date().toISOString())
    expect(claimed?.id).toBe(taskId)
    expect(claimed?.status).toBe('running')
    expect(existsSync(cookieFile)).toBe(true)

    await testEnv.context.queue.start()
    const task = testEnv.db.getTask(taskId)
    expect(task?.status).toBe('failed')
    expect(task?.error).toContain('接收端重启')
    expect(existsSync(cookieFile)).toBe(false)
  })

  it('cancels a queued task and deletes its cookie file', async () => {
    const testEnv = await env()
    const token = makeToken()
    await pairTestClient(testEnv, token)
    const submit = await testEnv.app.inject({
      method: 'POST',
      url: '/api/v1/submit',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        protocolVersion: 1,
        clientId: 'test-client',
        url: 'https://example.com/video/5',
        cookies: [{
          name: 'queued',
          value: 'value',
          domain: '.example.com',
          path: '/',
          secure: false,
          httpOnly: false,
          session: true,
        }],
      },
    })
    const taskId = parseJsonBody<{ taskId: string }>(submit.body).taskId
    const cookieFile = cookieFilePath(testEnv.paths, taskId)
    expect(existsSync(cookieFile)).toBe(true)

    expect(await testEnv.context.queue.cancelTask(taskId)).toBe('canceled')
    expect(testEnv.db.getTask(taskId)?.status).toBe('canceled')
    expect(existsSync(cookieFile)).toBe(false)
    expect(await testEnv.context.queue.cancelTask('missing-task')).toBe('not-found')
  })
})

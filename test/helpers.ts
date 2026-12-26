import type { TaskRecord } from '../src/server/db'
import type { ProfileSettings, ReceiverConfig } from '../src/shared/types'
import { randomBytes } from 'node:crypto'
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { buildAdminApp, buildSubmitApp } from '../src/server/app'
import { ConfigStore, defaultConfig, serializeConfig } from '../src/server/config'
import { createReceiverContext } from '../src/server/context'
import { ReceiverDatabase } from '../src/server/db'
import { PairingManager } from '../src/server/pairing'
import { createDataPaths } from '../src/server/paths'

export interface TestEnvOptions {
  startQueue?: boolean
  maxConcurrent?: number
  maxPending?: number
  configure?: (dir: string, config: ReceiverConfig) => void | Promise<void>
}

export type TestEnv = Awaited<ReturnType<typeof createTestEnv>>

export async function createTestEnv(options: TestEnvOptions = {}): Promise<{
  dir: string
  paths: ReturnType<typeof createDataPaths>
  configStore: ConfigStore
  db: ReceiverDatabase
  pairing: PairingManager
  context: ReturnType<typeof createReceiverContext>
  submitApp: Awaited<ReturnType<typeof buildSubmitApp>>
  adminApp: Awaited<ReturnType<typeof buildAdminApp>>
  cleanup: () => Promise<void>
}> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'yt-dlp-bridge-test-'))
  const paths = createDataPaths(path.join(dir, 'data'))
  const config = defaultConfig()
  config.download.directory = path.join(dir, 'downloads')
  config.download.maxConcurrent = options.maxConcurrent ?? 1
  config.download.maxPending = options.maxPending ?? 10
  config.ytdlp.path = process.execPath

  if (options.configure) await options.configure(dir, config)

  await mkdir(path.dirname(paths.configPath), { recursive: true })
  await writeFile(paths.configPath, serializeConfig(config), 'utf8')

  const configStore = await ConfigStore.open(paths.configPath)
  const db = new ReceiverDatabase(paths.dbPath)
  const pairing = new PairingManager()
  const context = createReceiverContext({
    version: '0.1.0-test',
    configStore,
    db,
    pairing,
    paths,
  })
  const submitApp = await buildSubmitApp(context)
  const adminApp = await buildAdminApp(context)
  if (options.startQueue) await context.queue.start()

  const cleanup = async (): Promise<void> => {
    await context.queue.stop()
    await Promise.allSettled([submitApp.close(), adminApp.close()])
    db.close()
    await rm(dir, { recursive: true, force: true })
  }

  return { dir, paths, configStore, db, pairing, context, submitApp, adminApp, cleanup }
}

export async function writeExecutableScript(filePath: string, content: string): Promise<string> {
  await mkdir(path.dirname(filePath), { recursive: true })
  await writeFile(filePath, content, 'utf8')
  await chmod(filePath, 0o755)
  return filePath
}

export function parseJsonBody<T>(body: string): T {
  return JSON.parse(body) as T
}

export function makeToken(): string {
  return randomBytes(32).toString('hex')
}

export async function generatePairCode(env: TestEnv): Promise<string> {
  const response = await env.adminApp.inject({ method: 'POST', url: '/api/admin/pairing/code' })
  const body = parseJsonBody<{ ok: boolean, data?: { code?: string } }>(response.body)
  if (response.statusCode !== 200 || !body.data?.code) {
    throw new Error(`生成配对码失败：${response.statusCode} ${response.body}`)
  }
  return body.data.code
}

export async function pairTestClient(
  env: TestEnv,
  token: string,
  clientId = 'test-client',
  name = 'Test Browser',
): Promise<void> {
  const code = await generatePairCode(env)
  const response = await env.submitApp.inject({
    method: 'POST',
    url: '/api/v1/pair',
    payload: {
      protocolVersion: 1,
      code,
      token,
      client: { id: clientId, name },
    },
  })
  if (response.statusCode !== 200) {
    throw new Error(`配对失败：${response.statusCode} ${response.body}`)
  }
}

export async function waitForTask(
  env: TestEnv,
  taskId: string,
  predicate: (task: TaskRecord) => boolean,
  timeoutMs = 10000,
): Promise<TaskRecord> {
  const startedAt = Date.now()
  while (Date.now() - startedAt < timeoutMs) {
    const task = env.db.getTask(taskId)
    if (task && predicate(task)) return task
    await new Promise(resolve => setTimeout(resolve, 50))
  }
  throw new Error(`等待任务超时：${taskId}（${env.db.getTask(taskId)?.status ?? '不存在'}）`)
}

export function makeProfile(overrides: Partial<ProfileSettings> = {}): ProfileSettings {
  return {
    match: ['example.com'],
    downloadDirectory: '',
    ytdlp: '',
    preset: '',
    cookieMode: '',
    cookiesFile: '',
    extraArgs: [],
    referer: '',
    ...overrides,
  }
}

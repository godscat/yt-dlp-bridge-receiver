import type { ClientSummary, TaskSource, TaskStatus } from '../shared/types'
import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

export interface ClientRecord {
  id: string
  name: string
  tokenHash: string
  pairedAt: string
  lastSeenAt: string | null
}

export interface TaskRecord {
  id: string
  createdAt: string
  updatedAt: string
  startedAt: string | null
  finishedAt: string | null
  status: TaskStatus
  source: TaskSource
  url: string
  pageUrl: string | null
  site: string
  title: string | null
  clientId: string | null
  profileName: string | null
  downloadDirectory: string
  filenameTemplate: string
  ytdlpPath: string
  extraArgs: string[]
  referer: string | null
  hasCookies: boolean
  progress: number | null
  exitCode: number | null
  error: string | null
  outputPath: string | null
  log: string
}

export interface TaskListFilter {
  status?: TaskStatus
  limit: number
  offset: number
}

export interface TaskFinishInput {
  status: 'succeeded' | 'failed' | 'canceled'
  exitCode: number | null
  error: string | null
  outputPath: string | null
  progress: number | null
  log: string
  finishedAt: string
}

const SCHEMA_VERSION = 1

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS clients (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  token_hash TEXT NOT NULL,
  paired_at TEXT NOT NULL,
  last_seen_at TEXT
);

CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  started_at TEXT,
  finished_at TEXT,
  status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'succeeded', 'failed', 'canceled')),
  source TEXT NOT NULL CHECK (source IN ('sender', 'manual')),
  url TEXT NOT NULL,
  page_url TEXT,
  site TEXT NOT NULL,
  title TEXT,
  client_id TEXT,
  profile_name TEXT,
  download_directory TEXT NOT NULL,
  filename_template TEXT NOT NULL,
  ytdlp_path TEXT NOT NULL,
  extra_args TEXT NOT NULL,
  referer TEXT,
  has_cookies INTEGER NOT NULL DEFAULT 0,
  progress REAL,
  exit_code INTEGER,
  error TEXT,
  output_path TEXT,
  log TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_tasks_status_created ON tasks (status, created_at);
`

function text(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function nullableText(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}

function nullableNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function parseExtraArgs(value: unknown): string[] {
  if (typeof value !== 'string' || !value) return []
  try {
    const parsed: unknown = JSON.parse(value)
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : []
  }
  catch {
    return []
  }
}

function toTaskRecord(row: Record<string, unknown>): TaskRecord {
  return {
    id: text(row.id),
    createdAt: text(row.created_at),
    updatedAt: text(row.updated_at),
    startedAt: nullableText(row.started_at),
    finishedAt: nullableText(row.finished_at),
    status: text(row.status) as TaskStatus,
    source: text(row.source) as TaskSource,
    url: text(row.url),
    pageUrl: nullableText(row.page_url),
    site: text(row.site),
    title: nullableText(row.title),
    clientId: nullableText(row.client_id),
    profileName: nullableText(row.profile_name),
    downloadDirectory: text(row.download_directory),
    filenameTemplate: text(row.filename_template),
    ytdlpPath: text(row.ytdlp_path),
    extraArgs: parseExtraArgs(row.extra_args),
    referer: nullableText(row.referer),
    hasCookies: Number(row.has_cookies) === 1,
    progress: nullableNumber(row.progress),
    exitCode: nullableNumber(row.exit_code),
    error: nullableText(row.error),
    outputPath: nullableText(row.output_path),
    log: text(row.log),
  }
}

function toClientRecord(row: Record<string, unknown>): ClientRecord {
  return {
    id: text(row.id),
    name: text(row.name),
    tokenHash: text(row.token_hash),
    pairedAt: text(row.paired_at),
    lastSeenAt: nullableText(row.last_seen_at),
  }
}

export class ReceiverDatabase {
  private readonly db: DatabaseSync

  constructor(dbPath: string) {
    mkdirSync(path.dirname(dbPath), { recursive: true })
    this.db = new DatabaseSync(dbPath)
    this.db.exec('PRAGMA journal_mode = WAL')
    this.db.exec('PRAGMA busy_timeout = 5000')
    this.db.exec('PRAGMA foreign_keys = ON')
    this.migrate()
  }

  private migrate(): void {
    const row = this.db.prepare('PRAGMA user_version').get() as { user_version?: number } | undefined
    const version = row?.user_version ?? 0
    if (version === SCHEMA_VERSION) return
    if (version > SCHEMA_VERSION) {
      throw new Error(`数据库版本 ${version} 高于接收端支持的版本 ${SCHEMA_VERSION}`)
    }
    this.db.exec('BEGIN IMMEDIATE')
    try {
      this.db.exec(SCHEMA_SQL)
      this.db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`)
      this.db.exec('COMMIT')
    }
    catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  close(): void {
    this.db.close()
  }

  upsertClient(input: { id: string, name: string, tokenHash: string, pairedAt: string }): void {
    this.db.prepare(`
      INSERT INTO clients (id, name, token_hash, paired_at, last_seen_at)
      VALUES (?, ?, ?, ?, NULL)
      ON CONFLICT(id) DO UPDATE SET
        name = excluded.name,
        token_hash = excluded.token_hash,
        paired_at = excluded.paired_at,
        last_seen_at = NULL
    `).run(input.id, input.name, input.tokenHash, input.pairedAt)
  }

  getClient(id: string): ClientRecord | null {
    const row = this.db.prepare('SELECT * FROM clients WHERE id = ?').get(id)
    return row ? toClientRecord(row as Record<string, unknown>) : null
  }

  listClients(): ClientSummary[] {
    const rows = this.db.prepare('SELECT * FROM clients ORDER BY paired_at DESC').all() as Record<string, unknown>[]
    return rows.map((row) => {
      const client = toClientRecord(row)
      return {
        id: client.id,
        name: client.name,
        pairedAt: client.pairedAt,
        lastSeenAt: client.lastSeenAt,
      }
    })
  }

  deleteClient(id: string): boolean {
    const result = this.db.prepare('DELETE FROM clients WHERE id = ?').run(id)
    return Number(result.changes) > 0
  }

  touchClient(id: string, seenAt: string): void {
    this.db.prepare('UPDATE clients SET last_seen_at = ? WHERE id = ?').run(seenAt, id)
  }

  insertTask(task: TaskRecord): void {
    this.db.prepare(`
      INSERT INTO tasks (
        id, created_at, updated_at, started_at, finished_at, status, source,
        url, page_url, site, title, client_id, profile_name,
        download_directory, filename_template, ytdlp_path, extra_args,
        referer, has_cookies, progress, exit_code, error, output_path, log
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      task.id,
      task.createdAt,
      task.updatedAt,
      task.startedAt,
      task.finishedAt,
      task.status,
      task.source,
      task.url,
      task.pageUrl,
      task.site,
      task.title,
      task.clientId,
      task.profileName,
      task.downloadDirectory,
      task.filenameTemplate,
      task.ytdlpPath,
      JSON.stringify(task.extraArgs),
      task.referer,
      task.hasCookies ? 1 : 0,
      task.progress,
      task.exitCode,
      task.error,
      task.outputPath,
      task.log,
    )
  }

  getTask(id: string): TaskRecord | null {
    const row = this.db.prepare('SELECT * FROM tasks WHERE id = ?').get(id)
    return row ? toTaskRecord(row as Record<string, unknown>) : null
  }

  listTasks(filter: TaskListFilter): { items: TaskRecord[], total: number } {
    const where = filter.status ? 'WHERE status = ?' : ''
    const params: (string | number)[] = filter.status ? [filter.status] : []
    const totalRow = this.db.prepare(`SELECT COUNT(*) AS total FROM tasks ${where}`).get(...params) as { total?: number } | undefined
    const rows = this.db.prepare(`SELECT * FROM tasks ${where} ORDER BY created_at DESC, rowid DESC LIMIT ? OFFSET ?`)
      .all(...params, filter.limit, filter.offset) as Record<string, unknown>[]
    return {
      items: rows.map(toTaskRecord),
      total: Number(totalRow?.total ?? 0),
    }
  }

  countByStatus(): Record<TaskStatus, number> {
    const counts: Record<TaskStatus, number> = {
      queued: 0,
      running: 0,
      succeeded: 0,
      failed: 0,
      canceled: 0,
    }
    const rows = this.db.prepare('SELECT status, COUNT(*) AS count FROM tasks GROUP BY status').all() as { status?: string, count?: number }[]
    for (const row of rows) {
      if (row.status && row.status in counts) counts[row.status as TaskStatus] = Number(row.count ?? 0)
    }
    return counts
  }

  countQueued(): number {
    const row = this.db.prepare('SELECT COUNT(*) AS total FROM tasks WHERE status = \'queued\'').get() as { total?: number } | undefined
    return Number(row?.total ?? 0)
  }

  claimNextQueued(at: string): TaskRecord | null {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const row = this.db.prepare('SELECT * FROM tasks WHERE status = \'queued\' ORDER BY created_at ASC, rowid ASC LIMIT 1').get()
      if (!row) {
        this.db.exec('COMMIT')
        return null
      }
      const task = toTaskRecord(row as Record<string, unknown>)
      const result = this.db.prepare('UPDATE tasks SET status = \'running\', started_at = ?, updated_at = ? WHERE id = ? AND status = \'queued\'')
        .run(at, at, task.id)
      this.db.exec('COMMIT')
      if (Number(result.changes) !== 1) return null
      return { ...task, status: 'running', startedAt: at, updatedAt: at }
    }
    catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  updateTaskProgress(id: string, progress: number | null, log: string, updatedAt: string): void {
    this.db.prepare('UPDATE tasks SET progress = ?, log = ?, updated_at = ? WHERE id = ? AND status = \'running\'')
      .run(progress, log, updatedAt, id)
  }

  finishTask(id: string, finish: TaskFinishInput): boolean {
    const result = this.db.prepare(`
      UPDATE tasks SET
        status = ?, finished_at = ?, updated_at = ?, exit_code = ?, error = ?,
        output_path = ?, progress = ?, log = ?
      WHERE id = ? AND status = 'running'
    `).run(
      finish.status,
      finish.finishedAt,
      finish.finishedAt,
      finish.exitCode,
      finish.error,
      finish.outputPath,
      finish.progress,
      finish.log,
      id,
    )
    return Number(result.changes) > 0
  }

  cancelQueuedTask(id: string, at: string): boolean {
    const result = this.db.prepare(`
      UPDATE tasks SET status = 'canceled', finished_at = ?, updated_at = ?, error = '已取消'
      WHERE id = ? AND status = 'queued'
    `).run(at, at, id)
    return Number(result.changes) > 0
  }

  deleteTask(id: string): boolean {
    const result = this.db.prepare('DELETE FROM tasks WHERE id = ?').run(id)
    return Number(result.changes) > 0
  }

  cleanupSucceededTasks(): number {
    const result = this.db.prepare('DELETE FROM tasks WHERE status = \'succeeded\'').run()
    return Number(result.changes)
  }

  markRunningInterrupted(at: string): number {
    const result = this.db.prepare(`
      UPDATE tasks SET status = 'failed', finished_at = ?, updated_at = ?,
        error = '接收端重启，任务已中断，请重新提交'
      WHERE status = 'running'
    `).run(at, at)
    return Number(result.changes)
  }

  listQueuedTaskIds(): string[] {
    const rows = this.db.prepare('SELECT id FROM tasks WHERE status = \'queued\'').all() as { id?: string }[]
    return rows.map(row => row.id).filter((id): id is string => typeof id === 'string')
  }
}

export const PROTOCOL_VERSION = 1 as const

export const DEFAULT_SUBMIT_PORT = 17826
export const DEFAULT_ADMIN_PORT = 17827
export const DEFAULT_SERVICE_NAME = 'yt-dlp-bridge'

export type CookieMode = 'merge' | 'browser' | 'file' | 'none'

export const COOKIE_MODES: readonly CookieMode[] = ['merge', 'browser', 'file', 'none']

export type TaskStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'canceled'

export type TaskSource = 'sender' | 'manual'

export interface BridgeCookie {
  name: string
  value: string
  domain: string
  path: string
  secure: boolean
  httpOnly: boolean
  session: boolean
  expirationDate?: number
}

export interface PairRequest {
  protocolVersion: number
  code: string
  token: string
  client: {
    id: string
    name?: string
  }
}

export interface SubmitRequest {
  protocolVersion: number
  clientId: string
  url: string
  pageUrl?: string
  site?: string
  title?: string
  cookies?: BridgeCookie[]
}

export interface PairResponse {
  ok: true
  message?: string
}

export interface SubmitResponse {
  ok: true
  taskId?: string
  message?: string
}

export interface HealthResponse {
  ok: true
  protocolVersion: number
  service: string
}

export interface ApiErrorDetail {
  code: string
  message: string
}

export interface ApiErrorBody {
  ok: false
  error: ApiErrorDetail
}

export interface ApiErrorEnvelope extends ApiErrorBody {
  message?: string
}

export interface ApiSuccess<T> {
  ok: true
  data: T
}

export type ApiEnvelope<T> = ApiSuccess<T> | ApiErrorBody

export interface ServerConfig {
  submitHost: string
  submitPort: number
  adminHost: string
  adminPort: number
}

export interface DownloadConfig {
  directory: string
  filenameTemplate: string
  maxConcurrent: number
  maxPending: number
}

export interface YtdlpConfig {
  path: string
  /** Built-in preset id, empty/none for no preset */
  preset: string
  extraArgs: string[]
  usePageReferer: boolean
}

export interface CookiesConfig {
  mode: CookieMode
  file: string
}

export interface ProfileSettings {
  match: string[]
  downloadDirectory: string
  ytdlp: string
  /** Empty inherits the global preset, "none" disables it */
  preset: string
  cookieMode: CookieMode | ''
  cookiesFile: string
  extraArgs: string[]
  referer: string
}

export interface ProfileConfig extends ProfileSettings {
  name: string
}

export interface ReceiverConfig {
  server: ServerConfig
  download: DownloadConfig
  ytdlp: YtdlpConfig
  cookies: CookiesConfig
  profiles: Record<string, ProfileSettings>
}

export interface EditableConfig {
  download: DownloadConfig
  ytdlp: YtdlpConfig
  cookies: CookiesConfig
  profiles: ProfileConfig[]
}

export interface AdminConfigData extends EditableConfig {
  server: ServerConfig
  configPath: string
  dataDir: string
  warnings: string[]
}

export type PairingState = 'none' | 'active' | 'expired' | 'locked'

export interface PairingStatus {
  state: PairingState
  code?: string
  expiresAt?: string
  attemptsRemaining?: number
}

export interface ClientSummary {
  id: string
  name: string
  pairedAt: string
  lastSeenAt: string | null
}

export interface AdminStatusData {
  version: string
  protocolVersion: number
  uptimeSeconds: number
  submitEndpoint: string
  adminEndpoint: string
  queue: Record<TaskStatus, number>
  pairing: PairingStatus
  configPath: string
  dataDir: string
  downloadDirectory: string
  ytdlpPath: string
  warnings: string[]
}

export interface TaskSummary {
  id: string
  status: TaskStatus
  source: TaskSource
  url: string
  pageUrl: string | null
  site: string
  title: string | null
  clientId: string | null
  profileName: string | null
  downloadDirectory: string
  ytdlpPath: string
  progress: number | null
  error: string | null
  exitCode: number | null
  outputPath: string | null
  createdAt: string
  startedAt: string | null
  finishedAt: string | null
}

export interface TaskDetail extends TaskSummary {
  log: string
  extraArgs: string[]
  referer: string | null
  filenameTemplate: string
  hasCookies: boolean
}

export interface TaskListData {
  items: TaskSummary[]
  total: number
  limit: number
  offset: number
}

export interface RuntimeTestResult {
  version: string
  path: string
  resolvedPath: string
}

export interface AdminTaskCreated {
  taskId: string
  message: string
}

export interface AdminCancelResult {
  taskId: string
  status: TaskStatus
}

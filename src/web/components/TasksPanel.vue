<script setup lang="ts">
import type { AdminTaskCreated, TaskDetail, TaskListData, TaskStatus, TaskSummary } from '../../shared/types'
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { apiGet, apiSend, errorText } from '../api'

const limit = 20

const tasks = ref<TaskSummary[]>([])
const total = ref(0)
const offset = ref(0)
const statusFilter = ref<'all' | TaskStatus>('all')
const loading = ref(false)
const error = ref('')
const message = ref('')
const selectedId = ref('')
const detail = ref<TaskDetail | null>(null)
const busyId = ref('')
const cleanupBusy = ref(false)
const manualUrl = ref('')
const manualTitle = ref('')
const manualBusy = ref(false)
let timer: number | undefined
let refreshing = false

const statusLabels: Record<TaskStatus, string> = {
  queued: '排队中',
  running: '下载中',
  succeeded: '已完成',
  failed: '失败',
  canceled: '已取消',
}

const statusFilters: { value: 'all' | TaskStatus, label: string }[] = [
  { value: 'all', label: '全部' },
  { value: 'queued', label: '排队中' },
  { value: 'running', label: '下载中' },
  { value: 'succeeded', label: '已完成' },
  { value: 'failed', label: '失败' },
  { value: 'canceled', label: '已取消' },
]

const currentPage = computed(() => Math.floor(offset.value / limit) + 1)
const pageCount = computed(() => Math.max(1, Math.ceil(total.value / limit)))

function formatDateTime(value: string | null | undefined): string {
  if (!value) return '—'
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('zh-CN', { hour12: false })
}

function progressPercent(task: TaskSummary): number {
  if (task.status === 'succeeded') return 100
  if (task.progress === null) return 0
  return Math.min(100, Math.max(0, task.progress))
}

function sourceLabel(source: TaskSummary['source']): string {
  return source === 'sender' ? '浏览器' : '手动'
}

function fileStatusText(value: boolean | null): string {
  if (value === true) return '文件存在'
  if (value === false) return '文件不存在'
  return '无输出文件'
}

function taskFileUrl(taskId: string): string {
  return `/api/admin/tasks/${encodeURIComponent(taskId)}/file`
}

function quoteArg(arg: string): string {
  return /[\s"]/u.test(arg) ? `"${arg.replaceAll('"', '\\"')}"` : arg
}

function formatArgs(args: string[]): string {
  return args.map(quoteArg).join(' ')
}

const detailArgs = computed(() => {
  const task = detail.value
  if (!task) return []
  const args = ['--ignore-config', '--newline', '--no-playlist', '--encoding', 'utf-8']
  args.push('-P', task.downloadDirectory, '-o', task.filenameTemplate)
  if (task.hasCookies) args.push('--cookies', '<任务临时Cookie文件>')
  if (task.referer) args.push('--referer', task.referer)
  args.push(...task.extraArgs, task.url)
  return args
})

async function loadDetail(id: string, silent = false): Promise<void> {
  try {
    const data = await apiGet<TaskDetail>(`/api/admin/tasks/${encodeURIComponent(id)}`)
    if (selectedId.value === id) detail.value = data
  }
  catch (caught) {
    if (!silent) error.value = errorText(caught)
  }
}

async function loadList(silent = false): Promise<void> {
  if (refreshing) return
  refreshing = true
  if (!silent) loading.value = true
  try {
    const params = new URLSearchParams({
      limit: String(limit),
      offset: String(offset.value),
    })
    if (statusFilter.value !== 'all') params.set('status', statusFilter.value)
    const data = await apiGet<TaskListData>(`/api/admin/tasks?${params.toString()}`)
    tasks.value = data.items
    total.value = data.total
    if (selectedId.value) await loadDetail(selectedId.value, true)
    error.value = ''
  }
  catch (caught) {
    error.value = errorText(caught)
  }
  finally {
    refreshing = false
    loading.value = false
  }
}

function openDetail(task: TaskSummary): void {
  selectedId.value = task.id
  detail.value = null
  void loadDetail(task.id)
}

function closeDetail(): void {
  selectedId.value = ''
  detail.value = null
}

function goPage(delta: number): void {
  const next = Math.min(pageCount.value, Math.max(1, currentPage.value + delta))
  if (next === currentPage.value) return
  offset.value = (next - 1) * limit
  void loadList()
}

async function submitManual(): Promise<void> {
  const url = manualUrl.value.trim()
  if (!url) {
    error.value = '请输入要下载的 URL'
    return
  }
  manualBusy.value = true
  error.value = ''
  message.value = ''
  try {
    const result = await apiSend<AdminTaskCreated>('/api/admin/tasks', 'POST', {
      url,
      title: manualTitle.value.trim() || undefined,
    })
    message.value = `已加入下载队列（任务 ${result.taskId.slice(0, 8)}…）`
    manualUrl.value = ''
    manualTitle.value = ''
    offset.value = 0
    await loadList()
  }
  catch (caught) {
    error.value = errorText(caught)
  }
  finally {
    manualBusy.value = false
  }
}

async function cancelTask(taskId: string): Promise<void> {
  busyId.value = taskId
  error.value = ''
  message.value = ''
  try {
    await apiSend(`/api/admin/tasks/${encodeURIComponent(taskId)}/cancel`, 'POST')
    message.value = '已请求取消任务'
    await loadList(true)
  }
  catch (caught) {
    error.value = errorText(caught)
  }
  finally {
    busyId.value = ''
  }
}

async function deleteTask(task: TaskSummary): Promise<void> {
  if (!window.confirm('删除这条任务记录？已下载的文件不会被删除。')) return
  busyId.value = task.id
  error.value = ''
  message.value = ''
  try {
    await apiSend(`/api/admin/tasks/${encodeURIComponent(task.id)}`, 'DELETE')
    if (selectedId.value === task.id) closeDetail()
    if (tasks.value.length === 1 && offset.value > 0) offset.value = Math.max(0, offset.value - limit)
    message.value = '已删除任务记录'
    await loadList()
  }
  catch (caught) {
    error.value = errorText(caught)
  }
  finally {
    busyId.value = ''
  }
}

async function cleanupSucceededTasks(): Promise<void> {
  if (!window.confirm('清理所有已完成任务记录，已下载的文件不会被删除。')) return
  cleanupBusy.value = true
  error.value = ''
  message.value = ''
  try {
    const result = await apiSend<{ deleted: number }>('/api/admin/tasks/cleanup', 'POST')
    const selectedTaskDeleted = detail.value?.status === 'succeeded'
      || tasks.value.some(task => task.id === selectedId.value && task.status === 'succeeded')
    if (selectedTaskDeleted) closeDetail()
    offset.value = 0
    message.value = `已清理 ${result.deleted} 条已完成任务记录`
    await loadList()
  }
  catch (caught) {
    error.value = errorText(caught)
  }
  finally {
    cleanupBusy.value = false
  }
}

watch(statusFilter, () => {
  offset.value = 0
  void loadList()
})

onMounted(() => {
  void loadList()
  timer = window.setInterval(() => {
    void loadList(true)
  }, 2000)
})

onUnmounted(() => {
  if (timer) window.clearInterval(timer)
})
</script>

<template>
  <div class="tasks-panel">
    <section class="card">
      <h2>手动提交下载</h2>
      <p class="muted">
        手动提交不会携带浏览器 Cookie，使用站点配置或全局 Cookie 文件（若已配置）。
      </p>
      <form class="manual-form" @submit.prevent="submitManual">
        <div class="field field-grow">
          <label for="manual-url">视频页面 URL</label>
          <input
            id="manual-url"
            v-model="manualUrl"
            type="url"
            placeholder="https://www.douyin.com/video/..."
            autocomplete="off"
          >
        </div>
        <div class="field field-grow">
          <label for="manual-title">标题（可选）</label>
          <input
            id="manual-title"
            v-model="manualTitle"
            type="text"
            placeholder="仅用于任务历史显示"
            autocomplete="off"
          >
        </div>
        <button class="btn btn-primary" type="submit" :disabled="manualBusy">
          {{ manualBusy ? '提交中…' : '加入下载队列' }}
        </button>
      </form>
    </section>

    <div v-if="error" class="notice notice-error">
      {{ error }}
    </div>
    <div v-if="message" class="notice notice-success">
      {{ message }}
    </div>

    <section class="card">
      <div class="card-head">
        <div>
          <h2>任务历史</h2>
          <p class="muted">
            共 {{ total }} 个任务，每 2 秒自动刷新。
          </p>
        </div>
        <div class="toolbar">
          <select v-model="statusFilter" class="select-inline" aria-label="状态过滤">
            <option v-for="filter in statusFilters" :key="filter.value" :value="filter.value">
              {{ filter.label }}
            </option>
          </select>
          <button class="btn btn-small btn-secondary" type="button" :disabled="loading" @click="loadList()">
            刷新
          </button>
          <button
            class="btn btn-small btn-danger-ghost"
            type="button"
            :disabled="cleanupBusy || loading"
            @click="cleanupSucceededTasks"
          >
            {{ cleanupBusy ? '清理中…' : '清理已完成' }}
          </button>
        </div>
      </div>

      <div v-if="loading && tasks.length === 0" class="empty-state">
        加载中…
      </div>
      <div v-else-if="tasks.length === 0" class="empty-state">
        还没有任务。在浏览器中点击发送，或者在上方手动提交一个 URL。
      </div>
      <div v-else class="table-wrap">
        <table class="data-table task-table">
          <thead>
            <tr>
              <th>任务</th>
              <th>站点 / 配置</th>
              <th>状态</th>
              <th>进度</th>
              <th>创建时间</th>
              <th />
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="task in tasks"
              :key="task.id"
              :class="{ 'row-selected': selectedId === task.id }"
            >
              <td class="task-main-cell">
                <div class="task-title" :title="task.title || task.url">
                  {{ task.title || task.url }}
                </div>
                <div class="task-url" :title="task.url">
                  {{ task.url }}
                </div>
                <div class="task-sub">
                  <span>{{ sourceLabel(task.source) }}</span>
                  <span>·</span>
                  <span>{{ task.id.slice(0, 8) }}</span>
                  <span v-if="task.profileName">· {{ task.profileName }}</span>
                </div>
              </td>
              <td>
                <div>{{ task.site }}</div>
                <div class="task-sub">
                  {{ task.profileName || '默认配置' }}
                </div>
              </td>
              <td>
                <span class="badge" :class="`badge-${task.status}`">
                  {{ statusLabels[task.status] }}
                </span>
                <div
                  v-if="task.status === 'succeeded'"
                  class="task-file-status"
                  :class="{
                    'file-status-existing': task.fileExists === true,
                    'file-status-missing': task.fileExists === false,
                  }"
                >
                  {{ fileStatusText(task.fileExists) }}
                </div>
                <div v-if="task.error" class="task-error" :title="task.error">
                  {{ task.error }}
                </div>
              </td>
              <td class="progress-cell">
                <div class="progress-track">
                  <div
                    class="progress-fill"
                    :class="`progress-${task.status}`"
                    :style="{ width: `${progressPercent(task)}%` }"
                  />
                </div>
                <span class="progress-text">{{ Math.round(progressPercent(task)) }}%</span>
              </td>
              <td class="nowrap">
                {{ formatDateTime(task.createdAt) }}
              </td>
              <td class="cell-actions">
                <button class="btn btn-small btn-secondary" type="button" @click="openDetail(task)">
                  日志
                </button>
                <a
                  v-if="task.status === 'succeeded' && task.fileExists === true"
                  class="btn btn-small btn-secondary"
                  :href="taskFileUrl(task.id)"
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  查看
                </a>
                <button
                  v-if="task.status === 'queued' || task.status === 'running'"
                  class="btn btn-small btn-danger-ghost"
                  type="button"
                  :disabled="busyId === task.id"
                  @click="cancelTask(task.id)"
                >
                  取消
                </button>
                <button
                  v-if="task.status === 'succeeded' || task.status === 'failed' || task.status === 'canceled'"
                  class="btn btn-small btn-danger-ghost"
                  type="button"
                  :disabled="busyId === task.id"
                  @click="deleteTask(task)"
                >
                  删除
                </button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <div v-if="total > limit" class="pagination">
        <button class="btn btn-small btn-secondary" type="button" :disabled="currentPage <= 1" @click="goPage(-1)">
          上一页
        </button>
        <span>第 {{ currentPage }} / {{ pageCount }} 页</span>
        <button class="btn btn-small btn-secondary" type="button" :disabled="currentPage >= pageCount" @click="goPage(1)">
          下一页
        </button>
      </div>
    </section>

    <section v-if="detail" class="card task-detail-card">
      <div class="card-head">
        <div>
          <h2>任务详情</h2>
          <p class="muted">
            {{ detail.id }}
          </p>
        </div>
        <button class="btn btn-small btn-secondary" type="button" @click="closeDetail">
          关闭
        </button>
      </div>
      <div class="detail-meta">
        <div>
          <span class="detail-label">状态</span>
          <span class="badge" :class="`badge-${detail.status}`">{{ statusLabels[detail.status] }}</span>
        </div>
        <div>
          <span class="detail-label">来源</span>
          <span>{{ sourceLabel(detail.source) }}<template v-if="detail.clientId"> / {{ detail.clientId.slice(0, 12) }}…</template></span>
        </div>
        <div v-if="detail.status === 'succeeded'">
          <span class="detail-label">文件状态</span>
          <span
            :class="{
              'file-status-existing': detail.fileExists === true,
              'file-status-missing': detail.fileExists === false,
            }"
          >
            {{ fileStatusText(detail.fileExists) }}
          </span>
        </div>
        <div>
          <span class="detail-label">站点配置</span>
          <span>{{ detail.profileName || '默认配置' }}</span>
        </div>
        <div>
          <span class="detail-label">退出码</span>
          <span>{{ detail.exitCode === null ? '—' : detail.exitCode }}</span>
        </div>
        <div>
          <span class="detail-label">创建</span>
          <span>{{ formatDateTime(detail.createdAt) }}</span>
        </div>
        <div>
          <span class="detail-label">开始</span>
          <span>{{ formatDateTime(detail.startedAt) }}</span>
        </div>
        <div>
          <span class="detail-label">结束</span>
          <span>{{ formatDateTime(detail.finishedAt) }}</span>
        </div>
        <div v-if="detail.referer">
          <span class="detail-label">Referer</span>
          <span class="break-all">{{ detail.referer }}</span>
        </div>
      </div>
      <dl class="info-list">
        <div>
          <dt>URL</dt>
          <dd class="break-all">
            {{ detail.url }}
          </dd>
        </div>
        <div v-if="detail.outputPath">
          <dt>输出文件</dt>
          <dd class="break-all">
            <code>{{ detail.outputPath }}</code>
          </dd>
        </div>
        <div>
          <dt>下载目录</dt>
          <dd class="break-all">
            <code>{{ detail.downloadDirectory }}</code>
          </dd>
        </div>
        <div>
          <dt>yt-dlp</dt>
          <dd class="break-all">
            <code>{{ detail.ytdlpPath }}</code>
          </dd>
        </div>
        <div v-if="detail.extraArgs.length > 0">
          <dt>额外参数（含预设）</dt>
          <dd><code>{{ detail.extraArgs.join(' ') }}</code></dd>
        </div>
        <div v-if="detail.error">
          <dt>错误</dt>
          <dd class="error-text">
            {{ detail.error }}
          </dd>
        </div>
      </dl>
      <h3>实际传给 yt-dlp 的参数</h3>
      <p class="hint">
        Cookie 路径是任务专用临时文件，运行时创建、任务结束后删除；预设参数已经包含在“额外参数”里。
      </p>
      <pre class="args-view">yt-dlp {{ formatArgs(detailArgs) }}</pre>
      <h3>yt-dlp 输出（末尾最多 64 KiB）</h3>
      <pre v-if="detail.log" class="log-view">{{ detail.log }}</pre>
      <div v-else class="empty-state">
        暂无输出。
      </div>
    </section>
  </div>
</template>

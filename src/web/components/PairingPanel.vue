<script setup lang="ts">
import type { ClientSummary, PairingStatus } from '../../shared/types'
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { apiSend, errorText } from '../api'

const props = defineProps<{
  pairing: PairingStatus
  clients: ClientSummary[]
}>()

const emit = defineEmits<{
  refresh: []
}>()

const now = ref(Date.now())
const busy = ref(false)
const error = ref('')
const message = ref('')
let timer: number | undefined

const remainingSeconds = computed(() => {
  if (!props.pairing.expiresAt || props.pairing.state !== 'active') return 0
  return Math.max(0, Math.ceil((new Date(props.pairing.expiresAt).getTime() - now.value) / 1000))
})

const remainingLabel = computed(() => {
  const minutes = Math.floor(remainingSeconds.value / 60)
  const seconds = remainingSeconds.value % 60
  return `${minutes}:${String(seconds).padStart(2, '0')}`
})

const codeLabel = computed(() => {
  const code = props.pairing.code
  return code ? `${code.slice(0, 3)} ${code.slice(3)}` : ''
})

const pairingStateLabels: Record<string, string> = {
  none: '未开启配对',
  active: '等待发送端配对',
  expired: '配对码已过期或已使用',
  locked: '尝试次数过多，配对码已锁定',
}

function formatDateTime(value: string | null | undefined): string {
  if (!value) return '—'
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('zh-CN', { hour12: false })
}

async function runAction(action: () => Promise<unknown>, successMessage: string): Promise<void> {
  busy.value = true
  error.value = ''
  message.value = ''
  try {
    await action()
    message.value = successMessage
    emit('refresh')
  }
  catch (caught) {
    error.value = errorText(caught)
  }
  finally {
    busy.value = false
  }
}

function generate(): void {
  void runAction(() => apiSend('/api/admin/pairing/code', 'POST'), '已生成新的配对码')
}

function closePairing(): void {
  void runAction(() => apiSend('/api/admin/pairing', 'DELETE'), '已关闭配对')
}

function revokeClient(client: ClientSummary): void {
  if (!window.confirm(`撤销客户端“${client.name}”的配对？对方需要重新配对。`)) return
  void runAction(
    () => apiSend(`/api/admin/clients/${encodeURIComponent(client.id)}`, 'DELETE'),
    '已撤销客户端配对',
  )
}

onMounted(() => {
  now.value = Date.now()
  timer = window.setInterval(() => {
    now.value = Date.now()
  }, 1000)
})

onUnmounted(() => {
  if (timer) window.clearInterval(timer)
})
</script>

<template>
  <div class="pairing-panel">
    <section class="card">
      <div class="card-head">
        <div>
          <h2>配对浏览器</h2>
          <p class="muted">
            在发送端填入下面的配对码。配对码 5 分钟内有效，使用一次后立即失效。
          </p>
        </div>
      </div>

      <div v-if="error" class="notice notice-error">
        {{ error }}
      </div>
      <div v-if="message" class="notice notice-success">
        {{ message }}
      </div>

      <div v-if="pairing.state === 'active' && pairing.code" class="pair-code-box">
        <span class="pair-code">{{ codeLabel }}</span>
        <div class="pair-meta">
          <span>剩余时间 <strong>{{ remainingLabel }}</strong></span>
          <span>剩余尝试次数 <strong>{{ pairing.attemptsRemaining ?? 0 }}</strong></span>
        </div>
      </div>

      <div v-else class="pair-placeholder">
        <p class="pair-state">
          {{ pairingStateLabels[pairing.state] ?? pairing.state }}
        </p>
        <p v-if="pairing.state === 'active' && !pairing.code" class="muted">
          配对码状态正在刷新，请稍候。
        </p>
      </div>

      <div class="button-row">
        <button
          class="btn btn-primary"
          type="button"
          :disabled="busy"
          @click="generate"
        >
          {{ pairing.state === 'none' ? '生成配对码' : '重新生成配对码' }}
        </button>
        <button
          v-if="pairing.state === 'active' || pairing.state === 'locked'"
          class="btn btn-secondary"
          type="button"
          :disabled="busy"
          @click="closePairing"
        >
          关闭配对
        </button>
      </div>

      <ol class="steps">
        <li>打开浏览器里的 yt-dlp Bridge 发送端菜单。</li>
        <li>接收端地址保持默认 <code>http://127.0.0.1:17826</code>（或使用概览页显示的接收端地址）。</li>
        <li>填入上面的 6 位配对码并确认配对。</li>
      </ol>
    </section>

    <section class="card">
      <h2>已配对客户端</h2>
      <p class="muted">
        发送端保存的 token 不会显示在这里。撤销后，该浏览器下次提交会收到 401 并需要重新配对。
      </p>
      <div v-if="clients.length === 0" class="empty-state">
        还没有客户端配对。
      </div>
      <div v-else class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>名称</th>
              <th>客户端 ID</th>
              <th>配对时间</th>
              <th>最近提交</th>
              <th />
            </tr>
          </thead>
          <tbody>
            <tr v-for="client in clients" :key="client.id">
              <td>{{ client.name }}</td>
              <td><code :title="client.id">{{ client.id.slice(0, 12) }}…</code></td>
              <td>{{ formatDateTime(client.pairedAt) }}</td>
              <td>{{ formatDateTime(client.lastSeenAt) }}</td>
              <td class="cell-actions">
                <button
                  class="btn btn-small btn-danger-ghost"
                  type="button"
                  :disabled="busy"
                  @click="revokeClient(client)"
                >
                  撤销
                </button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>
  </div>
</template>

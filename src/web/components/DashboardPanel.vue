<script setup lang="ts">
import type { AdminStatusData } from '../../shared/types'

defineProps<{
  status: AdminStatusData
}>()

const emit = defineEmits<{
  navigate: [tab: 'tasks' | 'pairing' | 'settings']
}>()

const pairingLabels: Record<string, string> = {
  none: '未开启',
  active: '等待配对',
  expired: '已过期',
  locked: '尝试次数过多',
}

function formatUptime(totalSeconds: number): string {
  const days = Math.floor(totalSeconds / 86400)
  const hours = Math.floor((totalSeconds % 86400) / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = totalSeconds % 60
  if (days > 0) return `${days} 天 ${hours} 小时`
  if (hours > 0) return `${hours} 小时 ${minutes} 分钟`
  if (minutes > 0) return `${minutes} 分钟 ${seconds} 秒`
  return `${seconds} 秒`
}
</script>

<template>
  <div class="dashboard">
    <section class="card">
      <div class="card-head">
        <div>
          <h2>接收端正在运行</h2>
          <p class="muted">
            已运行 {{ formatUptime(status.uptimeSeconds) }}，协议版本 {{ status.protocolVersion }}
          </p>
        </div>
        <div class="quick-actions">
          <button class="btn btn-primary" type="button" @click="emit('navigate', 'pairing')">
            配对新浏览器
          </button>
          <button class="btn btn-secondary" type="button" @click="emit('navigate', 'settings')">
            打开设置
          </button>
        </div>
      </div>
      <div class="endpoint-grid">
        <div class="endpoint">
          <span class="endpoint-label">发送端提交地址</span>
          <code>{{ status.submitEndpoint }}</code>
        </div>
        <div class="endpoint">
          <span class="endpoint-label">本管理界面</span>
          <code>{{ status.adminEndpoint }}</code>
        </div>
        <div class="endpoint">
          <span class="endpoint-label">配对状态</span>
          <span class="pairing-state">{{ pairingLabels[status.pairing.state] ?? status.pairing.state }}</span>
        </div>
      </div>
    </section>

    <section class="stats-grid" aria-label="队列统计">
      <div class="stat-card">
        <span class="stat-label">排队中</span>
        <strong>{{ status.queue.queued }}</strong>
      </div>
      <div class="stat-card stat-running">
        <span class="stat-label">下载中</span>
        <strong>{{ status.queue.running }}</strong>
      </div>
      <div class="stat-card stat-success">
        <span class="stat-label">已完成</span>
        <strong>{{ status.queue.succeeded }}</strong>
      </div>
      <div class="stat-card stat-failed">
        <span class="stat-label">失败</span>
        <strong>{{ status.queue.failed }}</strong>
      </div>
      <div class="stat-card">
        <span class="stat-label">已取消</span>
        <strong>{{ status.queue.canceled }}</strong>
      </div>
    </section>

    <section v-if="status.warnings.length > 0" class="card warning-card">
      <h2>需要检查的配置</h2>
      <ul class="warning-list">
        <li v-for="warning in status.warnings" :key="warning">
          {{ warning }}
        </li>
      </ul>
      <button class="btn btn-secondary" type="button" @click="emit('navigate', 'settings')">
        前往配置
      </button>
    </section>

    <section class="card">
      <div class="card-head">
        <h2>当前配置</h2>
        <button class="btn btn-small btn-secondary" type="button" @click="emit('navigate', 'tasks')">
          查看下载任务
        </button>
      </div>
      <dl class="info-list">
        <div>
          <dt>默认下载目录</dt>
          <dd><code>{{ status.downloadDirectory }}</code></dd>
        </div>
        <div>
          <dt>默认 yt-dlp</dt>
          <dd><code>{{ status.ytdlpPath }}</code></dd>
        </div>
        <div>
          <dt>配置文件</dt>
          <dd><code>{{ status.configPath }}</code></dd>
        </div>
        <div>
          <dt>数据目录</dt>
          <dd><code>{{ status.dataDir }}</code></dd>
        </div>
      </dl>
    </section>

    <section class="card hint-card">
      <h2>安全说明</h2>
      <ul class="plain-list">
        <li>提交接口与管理界面都只监听回环地址，不对局域网或公网开放。</li>
        <li>发送端提供的 token 只以 SHA-256 哈希保存，不写入日志。</li>
        <li>浏览器 Cookie 只写入任务专用的临时 Netscape 文件，任务结束后删除。</li>
      </ul>
    </section>
  </div>
</template>

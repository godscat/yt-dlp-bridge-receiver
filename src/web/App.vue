<script setup lang="ts">
import type { AdminStatusData, ClientSummary } from '../shared/types'
import { onMounted, onUnmounted, ref } from 'vue'
import { apiGet, errorText } from './api'
import DashboardPanel from './components/DashboardPanel.vue'
import PairingPanel from './components/PairingPanel.vue'
import SettingsPanel from './components/SettingsPanel.vue'
import TasksPanel from './components/TasksPanel.vue'

const tabDefinitions = [
  { id: 'dashboard', label: '概览' },
  { id: 'tasks', label: '下载任务' },
  { id: 'pairing', label: '配对' },
  { id: 'settings', label: '配置' },
] as const

type TabId = (typeof tabDefinitions)[number]['id']

const activeTab = ref<TabId>('dashboard')
const status = ref<AdminStatusData | null>(null)
const clients = ref<ClientSummary[]>([])
const statusError = ref('')
let timer: number | undefined
let refreshing = false

async function refresh(): Promise<void> {
  if (refreshing) return
  refreshing = true
  try {
    status.value = await apiGet<AdminStatusData>('/api/admin/status')
    statusError.value = ''
    if (activeTab.value === 'pairing') {
      clients.value = await apiGet<ClientSummary[]>('/api/admin/clients')
    }
  }
  catch (error) {
    statusError.value = errorText(error)
  }
  finally {
    refreshing = false
  }
}

function navigate(tab: TabId): void {
  activeTab.value = tab
  void refresh()
}

onMounted(() => {
  void refresh()
  timer = window.setInterval(() => {
    void refresh()
  }, 2000)
})

onUnmounted(() => {
  if (timer) window.clearInterval(timer)
})
</script>

<template>
  <div class="app-shell">
    <header class="app-header">
      <div>
        <h1>yt-dlp Bridge <span class="title-accent">Receiver</span></h1>
        <p class="subtitle">
          浏览器发送的视频，在本机交给 yt-dlp 下载
        </p>
      </div>
      <div class="header-meta">
        <span v-if="status" class="version-pill">v{{ status.version }}</span>
        <span class="status-dot" :class="{ 'status-dot-offline': statusError || !status }" />
        <span class="status-text">{{ statusError ? '连接异常' : (status ? '运行中' : '连接中…') }}</span>
      </div>
    </header>

    <nav class="tabs" aria-label="主导航">
      <button
        v-for="tab in tabDefinitions"
        :key="tab.id"
        class="tab"
        :class="{ active: activeTab === tab.id }"
        type="button"
        @click="navigate(tab.id)"
      >
        {{ tab.label }}
      </button>
    </nav>

    <div v-if="statusError" class="notice notice-error">
      无法获取接收端状态：{{ statusError }}
      <button class="btn btn-small btn-secondary" type="button" @click="refresh()">
        重试
      </button>
    </div>

    <div v-if="!status && !statusError" class="card loading-card">
      正在连接接收端…
    </div>

    <main v-if="status" class="tab-content">
      <DashboardPanel
        v-if="activeTab === 'dashboard'"
        :status="status"
        @navigate="navigate"
      />
      <TasksPanel v-else-if="activeTab === 'tasks'" />
      <PairingPanel
        v-else-if="activeTab === 'pairing'"
        :pairing="status.pairing"
        :clients="clients"
        @refresh="refresh()"
      />
      <SettingsPanel v-else-if="activeTab === 'settings'" />
    </main>
  </div>
</template>

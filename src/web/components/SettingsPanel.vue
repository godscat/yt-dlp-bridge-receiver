<script setup lang="ts">
import type { AdminConfigData, CookieMode, EditableConfig, ProfileConfig, RuntimeTestResult, ServerConfig } from '../../shared/types'
import { computed, onMounted, ref } from 'vue'
import { BUILTIN_PRESETS, findBuiltinPreset, PRESET_NONE } from '../../shared/presets'
import { apiGet, apiSend, errorText } from '../api'

interface ProfileForm {
  name: string
  matchText: string
  downloadDirectory: string
  ytdlp: string
  preset: string
  cookieMode: CookieMode | ''
  cookiesFile: string
  extraArgsText: string
  referer: string
}

interface SettingsForm {
  download: {
    directory: string
    filenameTemplate: string
    maxConcurrent: number
    maxPending: number
  }
  ytdlp: {
    path: string
    preset: string
    extraArgsText: string
    usePageReferer: boolean
  }
  cookies: {
    mode: CookieMode
    file: string
  }
  profiles: ProfileForm[]
}

const form = ref<SettingsForm | null>(null)
const server = ref<ServerConfig | null>(null)
const configPath = ref('')
const dataDir = ref('')
const warnings = ref<string[]>([])
const loading = ref(false)
const saving = ref(false)
const error = ref('')
const message = ref('')
const runtimeTesting = ref(false)
const runtimeTest = ref<RuntimeTestResult | null>(null)
const runtimeError = ref('')

const inheritedDownloadPlaceholder = computed(() => {
  const directory = form.value?.download.directory.trim()
  return directory ? `留空继承：${directory}` : '留空继承默认下载目录'
})

const inheritedYtdlpPlaceholder = computed(() => {
  const path = form.value?.ytdlp.path.trim()
  return path ? `留空继承：${path}` : '留空继承默认 yt-dlp 路径'
})

const inheritedCookieFilePlaceholder = computed(() => {
  const file = form.value?.cookies.file.trim()
  return file ? `留空继承：${file}` : '留空继承（全局未配置 Cookie 文件）'
})

const globalCookieModes: { value: CookieMode, label: string }[] = [
  { value: 'merge', label: '合并：文件 + 浏览器（浏览器优先）' },
  { value: 'browser', label: '仅浏览器 Cookie' },
  { value: 'file', label: '仅 Cookie 文件' },
  { value: 'none', label: '不使用 Cookie' },
]

const profileCookieModes: { value: CookieMode | '', label: string }[] = [
  { value: '', label: '继承全局设置' },
  { value: 'merge', label: '合并：文件 + 浏览器（浏览器优先）' },
  { value: 'browser', label: '仅浏览器 Cookie' },
  { value: 'file', label: '仅 Cookie 文件' },
  { value: 'none', label: '不使用 Cookie' },
]

const presetGroups = [...new Set(BUILTIN_PRESETS.map(preset => preset.group))].map(group => ({
  label: group,
  presets: BUILTIN_PRESETS.filter(preset => preset.group === group),
}))

const globalPresetArgs = computed(() => presetArgsText(form.value?.ytdlp.preset ?? ''))

function presetArgsText(id: string): string {
  if (!id || id === PRESET_NONE) return ''
  return findBuiltinPreset(id)?.args.join(' ') ?? ''
}

function profilePresetArgs(profile: ProfileForm): string {
  const globalPreset = form.value?.ytdlp.preset ?? ''
  const selected = profile.preset === PRESET_NONE ? '' : (profile.preset || globalPreset)
  return presetArgsText(selected)
}

function splitLines(text: string): string[] {
  return text.split(/\r?\n/).map(item => item.trim()).filter(Boolean)
}

function splitMatch(text: string): string[] {
  return text.split(/[\s,]+/).map(item => item.trim()).filter(Boolean)
}

function toForm(data: AdminConfigData): SettingsForm {
  return {
    download: { ...data.download },
    ytdlp: {
      path: data.ytdlp.path,
      preset: data.ytdlp.preset === PRESET_NONE ? '' : data.ytdlp.preset,
      extraArgsText: data.ytdlp.extraArgs.join('\n'),
      usePageReferer: data.ytdlp.usePageReferer,
    },
    cookies: { ...data.cookies },
    profiles: data.profiles.map(profile => ({
      name: profile.name,
      matchText: profile.match.join(', '),
      downloadDirectory: profile.downloadDirectory,
      ytdlp: profile.ytdlp,
      preset: profile.preset,
      cookieMode: profile.cookieMode,
      cookiesFile: profile.cookiesFile,
      extraArgsText: profile.extraArgs.join('\n'),
      referer: profile.referer,
    })),
  }
}

function applyConfigData(data: AdminConfigData): void {
  form.value = toForm(data)
  server.value = { ...data.server }
  configPath.value = data.configPath
  dataDir.value = data.dataDir
  warnings.value = data.warnings
}

async function load(): Promise<void> {
  loading.value = true
  error.value = ''
  message.value = ''
  runtimeTest.value = null
  runtimeError.value = ''
  try {
    applyConfigData(await apiGet<AdminConfigData>('/api/admin/config'))
  }
  catch (caught) {
    error.value = errorText(caught)
  }
  finally {
    loading.value = false
  }
}

function addProfile(): void {
  if (!form.value) return
  form.value.profiles.push({
    name: '',
    matchText: '',
    downloadDirectory: '',
    ytdlp: '',
    preset: '',
    cookieMode: '',
    cookiesFile: '',
    extraArgsText: '',
    referer: '',
  })
}

function removeProfile(index: number): void {
  if (!form.value) return
  form.value.profiles.splice(index, 1)
}

function buildEditable(current: SettingsForm): EditableConfig {
  const profiles: ProfileConfig[] = current.profiles.map(profile => ({
    name: profile.name.trim(),
    match: splitMatch(profile.matchText),
    downloadDirectory: profile.downloadDirectory.trim(),
    ytdlp: profile.ytdlp.trim(),
    preset: profile.preset,
    cookieMode: profile.cookieMode,
    cookiesFile: profile.cookiesFile.trim(),
    extraArgs: splitLines(profile.extraArgsText),
    referer: profile.referer.trim(),
  }))
  return {
    download: { ...current.download },
    ytdlp: {
      path: current.ytdlp.path.trim(),
      preset: current.ytdlp.preset,
      extraArgs: splitLines(current.ytdlp.extraArgsText),
      usePageReferer: current.ytdlp.usePageReferer,
    },
    cookies: { ...current.cookies },
    profiles,
  }
}

async function save(): Promise<void> {
  if (!form.value) return
  saving.value = true
  error.value = ''
  message.value = ''
  try {
    const data = await apiSend<AdminConfigData>('/api/admin/config', 'PUT', buildEditable(form.value))
    applyConfigData(data)
    message.value = '配置已保存并写入 config.toml'
    runtimeTest.value = null
  }
  catch (caught) {
    error.value = errorText(caught)
  }
  finally {
    saving.value = false
  }
}

async function testRuntime(): Promise<void> {
  if (!form.value) return
  runtimeTesting.value = true
  runtimeError.value = ''
  runtimeTest.value = null
  try {
    const path = form.value.ytdlp.path.trim()
    runtimeTest.value = await apiSend<RuntimeTestResult>('/api/admin/runtime/test', 'POST', path ? { path } : {})
  }
  catch (caught) {
    runtimeError.value = errorText(caught)
  }
  finally {
    runtimeTesting.value = false
  }
}

onMounted(() => {
  void load()
})
</script>

<template>
  <div class="settings-panel">
    <div v-if="error" class="notice notice-error">
      {{ error }}
    </div>
    <div v-if="message" class="notice notice-success">
      {{ message }}
    </div>
    <div v-if="warnings.length > 0" class="notice notice-warning">
      <div>当前配置存在问题：</div>
      <ul>
        <li v-for="warning in warnings" :key="warning">
          {{ warning }}
        </li>
      </ul>
    </div>
    <div v-if="loading" class="card loading-card">
      正在读取配置…
    </div>

    <template v-if="form && !loading">
      <section class="card">
        <div class="card-head">
          <div>
            <h2>接收端</h2>
            <p class="muted">
              监听地址和端口在 config.toml 中修改，重启接收端后生效。
            </p>
          </div>
        </div>
        <dl class="info-list">
          <div v-if="server">
            <dt>监听地址</dt>
            <dd>
              <code>提交 {{ server.submitHost }}:{{ server.submitPort }} · 管理 {{ server.adminHost }}:{{ server.adminPort }}</code>
            </dd>
          </div>
          <div>
            <dt>配置文件</dt>
            <dd><code>{{ configPath }}</code></dd>
          </div>
          <div>
            <dt>数据目录</dt>
            <dd><code>{{ dataDir }}</code></dd>
          </div>
        </dl>
      </section>

      <section class="card">
        <h2>下载设置</h2>
        <div class="form-grid">
          <div class="field field-wide">
            <label for="download-directory">默认下载目录</label>
            <input id="download-directory" v-model="form.download.directory" type="text" placeholder="例如：D:/Downloads/yt-dlp-bridge">
            <p class="hint">
              保存时会创建并检查目录是否可写；站点配置可以单独覆盖。
            </p>
          </div>
          <div class="field field-wide">
            <label for="filename-template">文件名模板（yt-dlp -o）</label>
            <input id="filename-template" v-model="form.download.filenameTemplate" type="text">
            <p class="hint">
              默认模板会限制标题长度，避免 Windows 路径过长。
            </p>
          </div>
          <div class="field">
            <label for="max-concurrent">最大并发下载数</label>
            <input id="max-concurrent" v-model.number="form.download.maxConcurrent" type="number" min="1" max="16">
          </div>
          <div class="field">
            <label for="max-pending">最多等待任务数</label>
            <input id="max-pending" v-model.number="form.download.maxPending" type="number" min="1" max="1000">
          </div>
        </div>
      </section>

      <section class="card">
        <h2>yt-dlp 设置</h2>
        <div class="form-grid">
          <div class="field field-wide">
            <label for="ytdlp-path">默认 yt-dlp 可执行文件</label>
            <div class="input-with-button">
              <input id="ytdlp-path" v-model="form.ytdlp.path" type="text" placeholder="例如：D:/app/MediaDownloader/local/bin/yt-dlp.exe 或 yt-dlp">
              <button class="btn btn-secondary" type="button" :disabled="runtimeTesting" @click="testRuntime">
                {{ runtimeTesting ? '测试中…' : '测试运行' }}
              </button>
            </div>
            <p class="hint">
              可以填写完整路径，也可以填写 PATH 中的命令名。
            </p>
            <div v-if="runtimeTest" class="runtime-result">
              <span class="badge badge-succeeded">可用</span>
              <span>版本 <strong>{{ runtimeTest.version }}</strong></span>
              <code>{{ runtimeTest.resolvedPath }}</code>
            </div>
            <div v-if="runtimeError" class="notice notice-error">
              {{ runtimeError }}
            </div>
          </div>
          <div class="field field-wide">
            <label for="global-extra-args">额外参数（每行一个）</label>
            <textarea id="global-extra-args" v-model="form.ytdlp.extraArgsText" rows="3" placeholder="--js-runtimes deno&#10;--ffmpeg-location D:/app/MediaDownloader/local/bin" />
            <p class="hint">
              接收端始终传入 --ignore-config；需要 yt-dlp 用户配置时请通过这里显式传参。
            </p>
          </div>
          <div class="field field-wide">
            <label for="global-preset">默认预设（MediaDownloader 默认参数）</label>
            <select id="global-preset" v-model="form.ytdlp.preset">
              <option value="">
                不使用预设
              </option>
              <optgroup v-for="group in presetGroups" :key="group.label" :label="group.label">
                <option v-for="preset in group.presets" :key="preset.id" :value="preset.id">
                  {{ preset.label }}
                </option>
              </optgroup>
            </select>
            <p class="hint">
              预设参数追加在全局额外参数之后、站点额外参数之前；站点配置可以选择其他预设或关闭。
            </p>
            <p v-if="globalPresetArgs" class="hint">
              当前预设参数：<code>{{ globalPresetArgs }}</code>
            </p>
          </div>
          <div class="field field-wide">
            <label class="checkbox-label">
              <input v-model="form.ytdlp.usePageReferer" type="checkbox">
              把发送端的页面地址作为 --referer（站点配置可以覆盖）
            </label>
          </div>
        </div>
      </section>

      <section class="card">
        <h2>Cookie 设置</h2>
        <div class="form-grid">
          <div class="field field-wide">
            <label for="cookie-mode">全局 Cookie 模式</label>
            <select id="cookie-mode" v-model="form.cookies.mode">
              <option v-for="mode in globalCookieModes" :key="mode.value" :value="mode.value">
                {{ mode.label }}
              </option>
            </select>
            <p class="hint">
              merge 模式下，同一 domain/path/name 的浏览器 Cookie 覆盖文件 Cookie；浏览器没有提供的 Cookie 由文件补齐。
              发送端未提供 Cookie 时，merge 和 file 都会使用文件。
            </p>
          </div>
          <div class="field field-wide">
            <label for="cookie-file">全局 Cookie 文件（Netscape 格式）</label>
            <input id="cookie-file" v-model="form.cookies.file" type="text" placeholder="留空表示不配置全局 Cookie 文件">
            <p class="hint">
              文件会在提交时被读取，合并后写入任务专用临时文件，不会直接传给 yt-dlp 原始路径。
            </p>
          </div>
        </div>
      </section>

      <section class="card">
        <div class="card-head">
          <div>
            <h2>站点配置</h2>
            <p class="muted">
              按 URL 的主机名匹配；更具体的站点优先（精确主机 &gt; 子域后缀 &gt; 通配）。未配置的站点使用默认设置。
            </p>
            <p class="muted">
              占位提示只是示例或当前继承值，不会被保存；留空表示继承上面的默认设置。
            </p>
          </div>
          <button class="btn btn-secondary" type="button" @click="addProfile">
            添加站点配置
          </button>
        </div>

        <div v-if="form.profiles.length === 0" class="empty-state">
          还没有站点配置。所有站点都使用上面的默认下载目录和 yt-dlp。
        </div>

        <div v-for="(profile, index) in form.profiles" :key="index" class="profile-card">
          <div class="profile-head">
            <h3>站点配置 {{ index + 1 }}</h3>
            <button class="btn btn-small btn-danger-ghost" type="button" @click="removeProfile(index)">
              移除
            </button>
          </div>
          <div class="form-grid">
            <div class="field">
              <label :for="`profile-name-${index}`">配置名称</label>
              <input :id="`profile-name-${index}`" v-model="profile.name" type="text" placeholder="例如：douyin">
            </div>
            <div class="field">
              <label :for="`profile-match-${index}`">主机匹配（逗号或换行分隔）</label>
              <input :id="`profile-match-${index}`" v-model="profile.matchText" type="text" placeholder="例如：douyin.com, *.douyin.com">
            </div>
            <div class="field field-wide">
              <label :for="`profile-dir-${index}`">下载目录覆盖（留空继承）</label>
              <input :id="`profile-dir-${index}`" v-model="profile.downloadDirectory" type="text" :placeholder="inheritedDownloadPlaceholder">
            </div>
            <div class="field field-wide">
              <label :for="`profile-ytdlp-${index}`">yt-dlp 路径覆盖（留空继承）</label>
              <input :id="`profile-ytdlp-${index}`" v-model="profile.ytdlp" type="text" :placeholder="inheritedYtdlpPlaceholder">
            </div>
            <div class="field field-wide">
              <label :for="`profile-preset-${index}`">参数预设</label>
              <select :id="`profile-preset-${index}`" v-model="profile.preset">
                <option value="">
                  继承全局
                </option>
                <option value="none">
                  不使用预设
                </option>
                <optgroup v-for="group in presetGroups" :key="group.label" :label="group.label">
                  <option v-for="preset in group.presets" :key="preset.id" :value="preset.id">
                    {{ preset.label }}
                  </option>
                </optgroup>
              </select>
              <p class="hint">
                继承全局时使用上面的默认预设；选择“不使用预设”可以关闭全局预设。
              </p>
              <p v-if="profilePresetArgs(profile)" class="hint">
                当前预设参数：<code>{{ profilePresetArgs(profile) }}</code>
              </p>
            </div>
            <div class="field">
              <label :for="`profile-cookie-mode-${index}`">Cookie 模式</label>
              <select :id="`profile-cookie-mode-${index}`" v-model="profile.cookieMode">
                <option v-for="mode in profileCookieModes" :key="mode.value" :value="mode.value">
                  {{ mode.label }}
                </option>
              </select>
            </div>
            <div class="field">
              <label :for="`profile-cookie-file-${index}`">Cookie 文件覆盖（留空继承）</label>
              <input :id="`profile-cookie-file-${index}`" v-model="profile.cookiesFile" type="text" :placeholder="inheritedCookieFilePlaceholder">
            </div>
            <div class="field field-wide">
              <label :for="`profile-referer-${index}`">固定 Referer（留空使用页面地址）</label>
              <input :id="`profile-referer-${index}`" v-model="profile.referer" type="text" placeholder="留空时使用发送端页面地址">
            </div>
            <div class="field field-wide">
              <label :for="`profile-args-${index}`">额外参数（每行一个）</label>
              <textarea :id="`profile-args-${index}`" v-model="profile.extraArgsText" rows="2" placeholder="每行一个参数，例如：--write-subs" />
            </div>
          </div>
        </div>
      </section>

      <div class="sticky-save-bar">
        <button class="btn btn-primary" type="button" :disabled="saving" @click="save">
          {{ saving ? '保存中…' : '保存配置' }}
        </button>
        <button class="btn btn-secondary" type="button" :disabled="saving" @click="load">
          放弃修改并重新加载
        </button>
        <span class="muted">保存会校验 yt-dlp 路径、下载目录和 Cookie 文件。</span>
      </div>
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed, defineAsyncComponent, onBeforeUnmount, onMounted, ref, shallowRef, watch, type Component } from 'vue'
import MineScene from './MineScene.vue'
import SceneBoundary from './components/SceneBoundary.vue'
import UiIcon from './components/UiIcon.vue'
import TopicPanel from './components/TopicPanel.vue'
import { request, type Download, type Result, type Topic } from './topics'

import ModuleNav, { type Workspace } from './components/ModuleNav.vue'
import CloudPanel from './components/CloudPanel.vue'
import { loadCloud, loadSurface, type Cloud } from './cloud'
import { stopMeasure } from './measure'
import { stopSectionSelection } from './cloudSectionSelection'

const cloud = shallowRef<Cloud>()
const cloudStatus = ref('正在读取井巷点云…')
const collapsed = ref(false)
const selected = ref<Workspace>()
const sidebar = ref<HTMLElement>()
const active = computed<Workspace>(() => selected.value ?? 'presentation')
const topic = computed(() => topics.value.find(item => item.id === current.value))

function openWorkspace(workspace: Workspace, topicId?: string) {
  selected.value = workspace
  if (cloud.value && workspace !== 'cloud') cloud.value.clip = false
  if (topicId && topicId !== current.value) {
    current.value = topicId
    load()
  }
  sidebar.value?.scrollTo(0, 0)
}
const picker = ref<HTMLInputElement>()
const cloudBusy = ref(false)
let cloudAbort: AbortController | undefined
let surfaceAbort: AbortController | undefined

function readSurface(next: Cloud) {
  surfaceAbort?.abort()
  surfaceAbort = new AbortController()
  void loadSurface(next, surfaceAbort.signal)
}
function retrySurface() {
  if (cloud.value && !cloudBusy.value) readSurface(cloud.value)
}
async function readCloud(file?: File) {
  cloudAbort?.abort()
  cloudAbort = new AbortController()
  const { signal } = cloudAbort
  cloudBusy.value = true
  cloudStatus.value = '正在提取巷道轴线、断面和模型…'
  try {
    const next = await loadCloud(signal, file)
    if (signal.aborted) return
    if (!next) {
      cloudStatus.value = ''
      return
    }
    cloud.value = next
    cloudStatus.value = ''
    if (file) openWorkspace('cloud')
    readSurface(next)
  } catch (err) {
    if (!signal.aborted) cloudStatus.value = err instanceof Error ? err.message : '点云读取失败'
  } finally {
    if (!signal.aborted) cloudBusy.value = false
  }
}
function importFile() {
  const file = picker.value?.files?.[0]
  if (file) void readCloud(file)
  if (picker.value) picker.value.value = ''
}
onMounted(() => readCloud())
onBeforeUnmount(() => {
  cloudAbort?.abort()
  surfaceAbort?.abort()
})
watch(active, (next, previous) => {
  if (previous === 'cloud' && next !== 'cloud' && cloud.value) {
    stopMeasure(cloud.value)
    stopSectionSelection(cloud.value)
  }
})

const views = ['全景', '地面', '地下']
const view = ref('全景')
const sceneView = computed(() => (
  active.value === 'presentation' ? view.value : active.value === 'cloud' ? '地下' : '全景'
))
const sceneKey = computed(() => (
  active.value + ':' + (cloud.value?.survey.dataset_id ?? (cloud.value ? 'default' : 'none'))
))
const badge = computed(() => {
  if (active.value === 'presentation') return cloud.value ? '三维展示 · 点云重建' : '三维展示 · 示意场景'
  if (active.value === 'cloud') return cloud.value ? '点云工程 · 地下实测点云' : '点云工程 · 等待导入'
  return '专题分析 · 三维示意模型'
})
const topics = ref<Topic[]>([])
const current = ref('')
const result = shallowRef<Result>()
const question = ref('')
const useAI = ref(false)
const reply = ref('')
const files = ref<Download[]>([])
const pending = ref('')
const error = ref('')
const enabled = computed(() => !!result.value && !pending.value)
const panels = import.meta.glob<{ default: Component }>('./modules/*/Panel.vue')
const panel = computed(() => {
  const load = panels['./modules/' + current.value + '/Panel.vue']
  return load ? defineAsyncComponent(load) : null
})
let controller: AbortController | undefined

async function run(label: string, task: (signal: AbortSignal) => Promise<void>) {
  controller?.abort()
  controller = new AbortController()
  const { signal } = controller
  error.value = ''
  pending.value = label
  try {
    await task(signal)
  } catch (err) {
    if (!signal.aborted) error.value = err instanceof Error ? err.message : '请求失败'
  } finally {
    if (!signal.aborted) pending.value = ''
  }
}

function load(refresh = false) {
  result.value = undefined
  reply.value = question.value = ''
  files.value = []
  useAI.value = false
  void run('读取专题', async signal => {
    if (refresh) {
      const list = await request<Topic[]>('topics', signal)
      if (signal.aborted) return
      topics.value = list
      if (!list.length && selected.value === 'topic') selected.value = undefined
      if (!list.some(item => item.id === current.value)) current.value = list[0]?.id ?? ''
    }
    if (current.value) {
      const next = await request<Result>('topics/' + current.value, signal)
      if (!signal.aborted) result.value = next
    }
  })
}

function submit(kind: 'query' | 'map' | 'report' | 'report_map') {
  if (!enabled.value || !result.value) return
  const selection = { topic_id: current.value, revision: result.value.revision }
  if (kind === 'query') {
    if (!question.value.trim()) return
    reply.value = ''
    void run('正在查询', async signal => {
      const res = await request<{ mode: string; answer: string }>('query', signal, {
        ...selection, text: question.value.trim(), use_ai: useAI.value,
      })
      if (!signal.aborted) reply.value = res.mode + ' · ' + res.answer
    })
  } else {
    void run('正在生成文件', async signal => {
      const res = await request<{ files: Download[] }>('exports', signal, { ...selection, kind })
      if (!signal.aborted) files.value = [...res.files, ...files.value]
    })
  }
}

onMounted(() => load(true))
onBeforeUnmount(() => controller?.abort())
</script>

<template>
  <div class="workbench" :class="{ compact: collapsed, presentation: active === 'presentation' }">
  <header>
    <UiIcon name="arch" :size="25" />
    <h1>矿井空间信息平台</h1>
    <span class="badge">{{ badge }}</span>
  </header>
  <main>
    <ModuleNav :active="active" :topics="topics" :current="current"
      :collapsed="collapsed" @open="openWorkspace" @toggle="collapsed = !collapsed" />
    <div class="stage">
      <SceneBoundary>
        <MineScene :key="sceneKey" :cloud="active === 'presentation' || active === 'cloud' ? cloud : undefined"
          :points="active === 'presentation' || active === 'cloud' ? [] : result?.data.points ?? []"
          :targets="[]" :view="sceneView" :presentation="active === 'presentation'" :engineering="active === 'cloud'">
          <template #view-controls>
            <nav v-if="active === 'presentation'" class="view-switch" aria-label="场景视角"
              @pointerdown.stop @click.stop>
              <button v-for="item in views" :key="item" type="button" :aria-pressed="view === item"
                @click="view = item">{{ item }}</button>
            </nav>
          </template>
        </MineScene>
      </SceneBoundary>
      <div v-if="active === 'presentation'" class="stage-notes">
        <p v-if="cloudStatus" class="stage-note" :class="{ 'is-error': !cloudBusy }" :role="cloudBusy ? 'status' : 'alert'">{{ cloudStatus }}</p>
        <template v-if="cloud">
          <p v-if="cloud.surfaceLoading" class="stage-note" role="status">正在加载展示表面…</p>
          <p v-else-if="cloud.surfaceError" class="stage-note is-error" role="alert">
            展示表面不可用：{{ cloud.surfaceError }}。原始点云与工程计量不受影响。
            <button type="button" @click="retrySurface">重试</button>
          </p>
          <p v-else-if="cloud.surface" class="stage-note">展示表面仅供浏览，不参与工程计量。</p>
          <p v-else class="stage-note" role="status">正在加载展示表面…</p>
        </template>
        <p v-else-if="!cloudStatus" class="stage-note">
          暂无实测点云，当前为示意场景。
          <button type="button" @click="openWorkspace('cloud')">去点云工程导入</button>
        </p>
      </div>
    </div>
    <aside v-if="active !== 'presentation'" ref="sidebar" class="sidebar scroll-slim" aria-label="当前功能">
      <div v-if="active === 'cloud'" class="importer">
        <div class="row">
          <span :title="cloud?.survey.filename">{{ cloud?.survey.filename || '本地井巷点云' }}</span>
          <input ref="picker" hidden type="file" accept=".las" @change="importFile">
          <button :disabled="cloudBusy" @click="picker?.click()">导入 LAS</button>
        </div>
        <p v-if="!cloud">选择米制井巷点云，程序将自动分巷和建模。支持未压缩 LAS，最大 256 MiB、800 万点。</p>
        <p v-else-if="cloud.query">临时导入 · 刷新页面后恢复默认工程</p>
      </div>
      <p v-if="cloudStatus" class="status" :role="cloudBusy ? 'status' : 'alert'">{{ cloudStatus }}</p>
      <CloudPanel v-if="cloud" :key="cloud.query" v-show="active === 'cloud'" :cloud="cloud" />
      <div v-show="active !== 'cloud'">
      <section>
        <div class="row">
          <h2>{{ active === 'topic' ? topic?.name : '专题数据' }}</h2>
          <button @click="load(true)"><UiIcon name="refresh" :size="14" />刷新</button>
        </div>
        <select v-if="topics.length && active !== 'topic'" v-model="current" aria-label="选择专题" @change="load()">
          <option v-for="item in topics" :key="item.id" :value="item.id">{{ item.name }}（{{ item.unit }}）</option>
        </select>
        <p v-if="active === 'topic' && topic">{{ topic.owner }} · 单位 {{ topic.unit }}</p>
        <template v-if="result">
          <strong>{{ result.data.demo ? '模拟数据 · ' : '' }}{{ result.data.epoch }} · {{ result.data.points.length }} 个点</strong>
          <p>来源 · {{ result.data.source }}<br>算法 · {{ result.data.algorithm }}</p>
          <p>蓝色为观测点，橙色为异常，灰色为缺测。点位透视显示。</p>
          <TopicPanel v-if="panel" v-show="active === 'topic'" :key="current" :panel="panel" :snapshot="result.data" />
        </template>
        <p v-else-if="!pending && !error">暂无专题接入。接入后可查询数据、制图和生成报告。</p>
        <p v-if="pending" role="status">{{ pending }}…</p>
        <p v-if="error" role="alert">{{ error }}</p>
      </section>
      <section v-show="active === 'qa'">
        <h2>智能问答</h2>
        <form @submit.prevent="submit('query')">
          <textarea v-model="question" :disabled="!enabled" maxlength="500" aria-label="专题问题" placeholder="输入点号，或询问平均值、极值、缺测情况…" />
          <div class="row">
            <label><input v-model="useAI" type="checkbox" :disabled="!enabled"> DeepSeek 识别问题</label>
            <button class="send" :disabled="!enabled || !question.trim()">发送</button>
          </div>
        </form>
        <p>{{ useAI ? '配置密钥后仅发送问题文本，请勿填写敏感信息。' : '默认本地查询，问答不会生成文件。' }}</p>
        <div v-if="reply" role="status">{{ reply }}</div>
      </section>
      <section v-show="active === 'exports'">
        <h2>制图与报告</h2>
        <div class="actions">
          <button :disabled="!enabled || !result?.data.points.length" @click="submit('map')">专题图</button>
          <button :disabled="!enabled || !result?.data.points.length" @click="submit('report')">文字简报</button>
          <button :disabled="!enabled || !result?.data.points.length" @click="submit('report_map')">图文报告</button>
        </div>
        <p>按当前专题生成，不覆盖历史文件。</p>
        <a v-for="file in files" :key="file.url" :href="file.url" :download="file.name">{{ file.name }}</a>
      </section>
      </div>
    </aside>
  </main>
  </div>
</template>

<style scoped>
.importer { padding: 14px 0; border-bottom: 1px solid var(--line); }
.importer span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--text-2); }
.importer p { margin-top: 6px; }
.status { margin-top: 16px; }
button, .row, .actions, label { display: flex; align-items: center; gap: 8px; }
.workbench { height: 100%; --columns: var(--nav-width) minmax(0,1fr) 364px; --nav-width: 164px; }
.workbench.compact { --nav-width: 62px; }
.workbench.presentation { --columns: var(--nav-width) minmax(0,1fr); }
.workbench.presentation header { grid-template-columns: var(--nav-width) minmax(0,1fr) auto; }
header, main { display: grid; grid-template-columns: var(--columns); }
header { height: 58px; align-items: center; border-bottom: 1px solid var(--line); }
header > svg { grid-area: 1 / 1; margin-left: 18px; }
h1 { grid-area: 1 / 1 / 2 / 3; margin-left: 52px; width: fit-content; font-size: var(--font-lg); }
h2 { font-size: var(--font-md); }
.badge { grid-area: 1 / 3; justify-self: end; margin-right: 20px; color: var(--amber); font-size: var(--font-xs); }
.view-switch {
  display: flex; align-items: center; gap: 2px; padding: 3px;
  border: 1px solid var(--line); border-radius: var(--radius-sm);
  background: rgba(15, 17, 19, 0.94);
}
.view-switch button {
  height: 30px; padding: 0 10px; border-color: transparent; border-radius: 6px;
  background: transparent; color: var(--text-2); font-size: var(--font-xs); font-weight: 500;
  line-height: 1; white-space: nowrap;
}
.view-switch button:hover:enabled:not([aria-pressed=true]) { border-color: transparent; background: var(--surface-soft); color: var(--text-1); }
.view-switch button[aria-pressed=true],
.view-switch button[aria-pressed=true]:hover:enabled { color: var(--accent); background: var(--accent-soft); border-color: var(--accent-line); }
button, textarea, select {
  background: var(--surface-raised); border: 1px solid var(--line-strong);
  border-radius: var(--radius-sm); padding: 7px 12px;
}
button { justify-content: center; }
button:hover:enabled { border-color: var(--text-3); }
button:disabled { opacity: .45; }
button[aria-pressed=true] { color: var(--accent); background: var(--accent-soft); border-color: var(--accent-line); }
main { height: calc(100% - 58px); grid-template-rows: minmax(0,1fr); }
.stage { position: relative; min-width: 0; min-height: 0; height: 100%; }
.stage-notes {
  position: absolute; left: 16px; bottom: 16px; z-index: 12; display: flex; flex-direction: column;
  align-items: flex-start; gap: 8px; max-width: min(520px, calc(100% - 32px)); pointer-events: none;
}
.stage-note {
  display: flex; align-items: center; flex-wrap: wrap; gap: 8px; padding: 9px 12px;
  border: 1px solid var(--line); border-radius: var(--radius-sm); background: rgba(15, 17, 19, 0.94);
  color: var(--text-2); font-size: var(--font-xs); line-height: 1.55; pointer-events: none;
}
.stage-note.is-error { border-color: rgba(255, 189, 105, 0.3); color: var(--amber); }
.stage-note button { pointer-events: auto; padding: 4px 9px; font-size: var(--font-xs); }
/* 展示页右下角让出视角/指南针/复位控件的宽度；窄屏折成两排后只需更小的让位。 */
@media (max-width: 1100px) {
  .stage-notes { max-width: min(520px, calc(100% - 360px)); }
}
@media (max-width: 924px) {
  .stage-notes { max-width: min(520px, calc(100% - 190px)); }
}
.sidebar { overflow: auto; padding: 0 20px; background: var(--surface); border-left: 1px solid var(--line); overflow-wrap: anywhere; }
section { padding: 20px 0; display: grid; grid-template-columns: minmax(0,1fr); gap: 12px; }
section + section { border-top: 1px solid var(--line); }
.row { justify-content: space-between; }
.row button { flex-shrink: 0; }
textarea, select { width: 100%; }
textarea { resize: vertical; min-height: 82px; margin-bottom: 8px; }
label, p { color: var(--text-2); font-size: var(--font-xs); }
.send { background: var(--accent); color: var(--accent-ink); padding-inline: 20px; }
.actions button { flex: 1; padding-inline: 4px; }
[role=alert] { color: var(--danger); }
a { color: var(--accent); font-size: var(--font-xs); }
</style>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { Cloud } from '../cloud'
import { request } from '../topics'
import { beginMeasure, selectAnalysisRoute, stopMeasure } from '../measure'
import { clearSectionSelection, projectSectionPoint, stopSectionSelection } from '../cloudSectionSelection'
import CloudMeasure from './CloudMeasure.vue'
import CloudLongitudinal from './CloudLongitudinal.vue'
import CloudProfile from './CloudProfile.vue'

const props = defineProps<{ cloud: Cloud }>()
const emit = defineEmits<{ focus: [] }>()
const c = props.cloud
const volumeMeasure = computed(() => c.measure && c.measureMode === 'volume')
const sectionProjection = computed<[number, number] | null>(() => {
  const pick = c.sectionPick
  if (!pick || pick.route !== c.route || pick.station !== c.station) return null
  return projectSectionPoint(c.row, pick.point)
})
const tab = ref('剖面')
const rows = computed(() => c.segment.stations)
const last = computed(() => rows.value.length - 1)
const samples = ref<number[][]>([])
const base = ref(c.segment.stations.find(r => r.valid)?.s ?? 0)
const start = ref(0)
const end = ref(last.value)
const area = ref(10)
const sectionError = ref('')
const error = ref('')
const volume = ref<{ volume: number; excess: number; deficit: number; covered: number; skipped: number }>()
const reference = computed(() => {
  if (!c.row.valid || tab.value !== '形变') return []
  if (c.survey.reference) return c.row.previous
  return rows.value[base.value]?.outline ?? []
})
const change = computed(() => {
  if (!reference.value.length) return null
  const delta = c.row.outline.map((pair,i) => Math.hypot(...pair) - Math.hypot(...reference.value[i]!))
  return { max: Math.max(...delta)*1000, min: Math.min(...delta)*1000,
    rms: Math.sqrt(delta.reduce((sum,x) => sum+x*x,0)/delta.length)*1000 }
})

function setMode(mode: string) {
  if (c.mode === mode) return
  if (c.measure || c.picks.length) stopMeasure(c)
  stopSectionSelection(c)
  c.mode = mode
}
function startMeasure() {
  if (c.measure) return
  stopSectionSelection(c)
  if (c.mode === '模型') c.mode = '高程'
  beginMeasure(c)
}
function toggleSectionSelect(): void {
  if (c.selectingSection) {
    stopSectionSelection(c)
    return
  }
  if (c.measure || c.picks.length) stopMeasure(c)
  if (c.mode === '模型') c.mode = '高程'
  clearSectionSelection(c)
  c.selectingSection = true
}
function changeAnalysisRoute(event: Event): void {
  const next = Number((event.target as HTMLSelectElement).value)
  selectAnalysisRoute(c, c.survey.routes, next)
}

function sectionCoordinate(value: number): string {
  return (Math.abs(value) < 0.0005 ? 0 : value).toFixed(3)
}

watch(() => c.sectionPick, (pick) => {
  if (!pick) return
  const route = c.survey.routes[pick.route]
  if (!route || !Number.isInteger(pick.station) || pick.station < 0 || pick.station >= route.stations.length) return
  c.route = pick.route
  c.station = pick.station
  tab.value = '剖面'
})

watch(rows, () => {
  base.value = Math.max(0, rows.value.findIndex(r => r.valid))
  start.value = 0
  end.value = last.value
  const pick = c.sectionPick
  if (pick && pick.route === c.route && Number.isInteger(pick.station)
    && pick.station >= 0 && pick.station < rows.value.length) {
    c.station = pick.station
    return
  }
  const mid = rows.value.find(r => r.valid && r.s >= last.value/3)
  c.station = mid?.s ?? base.value
})
watch(() => [c.route, c.station], async (_, __, cleanup) => {
  const pick = c.sectionPick
  const pickedHere = !!pick && pick.route === c.route && pick.station === c.station
  if (!pickedHere) clearSectionSelection(c)
  if (c.clip && !c.selectingSection && !pickedHere && c.row.center) c.focus++
  const controller = new AbortController()
  cleanup(() => controller.abort())
  sectionError.value = ''
  samples.value = []
  try {
    const pts = await request<number[][]>('cloud/section/' + c.route + '/' + c.station + c.query, controller.signal)
    if (!controller.signal.aborted) samples.value = pts
  } catch {
    if (!controller.signal.aborted) sectionError.value = '断面散点读取失败，请重新导入'
  }
}, { immediate: true })

// 体积量测时隐藏并暂停原断面方量分析，避免自动识别换巷触发额外请求；退出后恢复。
watch(() => [tab.value, start.value, end.value, area.value, c.route, volumeMeasure.value], async (_, __, cleanup) => {
  volume.value = undefined
  if (volumeMeasure.value || tab.value !== '方量') return
  error.value = ''
  if (!(Number.isFinite(start.value) && start.value >= 0 && end.value > start.value &&
    end.value <= last.value && area.value > 0 && area.value <= 10000)) {
    error.value = '请检查起止里程和参考面积'
    return
  }
  const controller = new AbortController()
  cleanup(() => controller.abort())
  try {
    const data = await request<NonNullable<typeof volume.value>>('cloud/volume' + c.query, controller.signal, {
      route: c.route, start: start.value, end: end.value, reference_area: area.value,
    })
    if (!controller.signal.aborted) volume.value = data
  } catch {
    if (!controller.signal.aborted) error.value = '方量计算失败'
  }
})
</script>

<template>
  <div class="engineering">
    <div class="row">
      <h2>井巷点云</h2>
      <small>{{ c.survey.count.toLocaleString() }} 点</small>
    </div>
    <div class="switch">
      <button v-for="mode in c.survey.rgb ? ['高程','原色','模型'] : ['高程','模型']" :key="mode" :aria-pressed="c.mode===mode"
        @click="setMode(mode)">{{ mode === '模型' ? '巷道模型' : mode + '点云' }}</button>
    </div>
    <div class="tool-row">
      <button type="button" class="section-select-entry" :aria-pressed="c.selectingSection"
        title="单击原始点云选择断面" @click="toggleSectionSelect">
        <svg viewBox="0 0 16 16" aria-hidden="true">
          <path d="M2.8 1.4v11.3l2.9-2.6 1.9 4.3 2-.9-1.9-4.1h4L2.8 1.4Z" />
        </svg>
        <span>选择断面</span>
      </button>
      <button type="button" class="measure-entry" :aria-pressed="c.measure" data-measure-entry
        title="在原始点云上量测距离、面积与采方体积" @click="startMeasure">量测</button>
    </div>
    <p v-if="c.sectionHint" class="section-hint" role="status" aria-live="polite" data-section-hint>{{ c.sectionHint }}</p>
    <CloudMeasure v-if="c.measure" :cloud="c" />
    <small v-else-if="c.selectingSection && !c.sectionHint">单击点云选择断面，拖动旋转视角。</small>
    <small v-else-if="!c.selectingSection">量测只在原始点云上进行：可测两点距离、多点面积与采方体积。</small>
    <template v-if="!volumeMeasure">
    <small>自动分巷 · {{ c.survey.routes.length }} 个可建模巷段 / {{ c.survey.candidates }} 个候选</small>
    <select :value="c.route" aria-label="分析巷段" @change="changeAnalysisRoute">
      <option v-for="(route,i) in c.survey.routes" :key="route.name" :value="i">
        {{ route.name }}　·　{{ route.stations.length-1 }} m
      </option>
    </select>
    <div class="row">
      <strong>断面　{{ c.station }} m</strong>
      <button :aria-pressed="c.clip" :disabled="!c.row.center && !c.clip"
        @click="c.clip=!c.clip; if (c.clip) { emit('focus'); c.focus++ }">{{ c.clip ? '取消剖切' : '三维剖切' }}</button>
      <button :disabled="!c.row.center" @click="emit('focus'); c.focus++">定位断面</button>
    </div>
    <input v-model.number="c.station" type="range" min="0" :max="last" aria-label="断面里程">
    <div class="ticks">
      <i v-for="r in rows" :key="r.s" :class="{ skipped: !r.valid }"></i>
    </div>
    <small>0 m　·　间隔 1 m　·　灰段不计量　·　{{ last }} m</small>
    <div class="switch analysis">
      <button v-for="item in ['剖面','纵剖','形变','方量']" :key="item" :aria-pressed="tab===item" @click="tab=item">{{ item }}</button>
    </div>
    <CloudLongitudinal v-if="tab==='纵剖'" :cloud="c"/>
    <template v-else-if="tab !== '方量'">
      <p v-if="!c.row.valid" class="warn">{{ c.row.reason }}，该断面不参与建模与计量</p>
      <label v-if="tab==='形变' && !c.survey.reference" class="row">同巷参考断面
        <select v-model.number="base" aria-label="参考断面">
          <option v-for="r in rows.filter(row=>row.valid)" :key="r.s" :value="r.s">{{ r.s }} m</option>
        </select>
      </label>
      <small v-if="tab==='形变'" class="warn">{{ c.survey.reference ? '对比已配准参考期，正值表示向外。' : '单期轮廓偏差 · 不代表时序形变' }}</small>
      <CloudProfile :outline="c.row.outline" :samples="samples" :reference="reference"
        :deviation="tab==='形变'" :projection="tab==='剖面' ? sectionProjection : null" />
      <p v-if="sectionError">{{ sectionError }}</p>
      <template v-if="tab==='剖面'">
        <p v-if="c.sectionPick" class="section-point" data-section-point>
          <span>原始点 #{{ c.sectionPick.index }} · 局部坐标</span>
          <span>东 <strong>{{ sectionCoordinate(c.sectionPick.point[0]) }}</strong> m</span>
          <span>北 <strong>{{ sectionCoordinate(c.sectionPick.point[1]) }}</strong> m</span>
          <span>高 <strong>{{ sectionCoordinate(c.sectionPick.point[2]) }}</strong> m</span>
        </p>
        <div class="metrics" v-if="c.row.valid">
          <div><small>跨度 m</small>{{ c.row.width?.toFixed(2) }}</div>
          <div><small>高度 m</small>{{ c.row.height?.toFixed(2) }}</div>
          <div><small>面积 m²</small>{{ c.row.area?.toFixed(2) }}</div>
        </div>
        <small>切片厚 0.60 m · {{ c.row.count }} 点 · 相对断面中心</small>
      </template>
      <template v-else-if="change">
        <div class="metrics">
          <div><small>最小 mm</small>{{ change.min.toFixed(1) }}</div>
          <div><small>最大 mm</small>{{ change.max.toFixed(1) }}</div>
          <div><small>均方根 mm</small>{{ change.rms.toFixed(1) }}</div>
        </div>
        <small>青色为当前轮廓，橙色虚线为参考轮廓。按 48 个方向计算半径差。</small>
      </template>
      <small v-else>无可比较的有效断面</small>
    </template>
    <template v-else>
      <div class="metrics inputs">
        <label>起点 m<input type="number" v-model.number="start" min="0" :max="last"></label>
        <label>终点 m<input type="number" v-model.number="end" min="0" :max="last"></label>
        <label>参考 m²<input type="number" v-model.number="area" min="0.01" step="0.1"></label>
      </div>
      <p v-if="error" class="warn">{{ error }}</p>
      <template v-if="volume">
        <small>有效 {{ volume.covered.toFixed(2) }} m　排除 {{ volume.skipped.toFixed(2) }} m</small>
        <template v-if="volume.covered > 0">
          <div class="row">净空体积估算 <strong>{{ volume.volume.toFixed(2) }} m³</strong></div>
          <div class="row">高于参考面积的体积 <b>{{ volume.excess.toFixed(2) }} m³</b></div>
          <div class="row">低于参考面积的体积 <b>{{ volume.deficit.toFixed(2) }} m³</b></div>
        </template>
        <p v-else class="warn">所选区间缺少连续有效断面</p>
      </template>
      <small>仅统计连续有效断面；默认 10 m² 仅作比较，非设计值。</small>
    </template>
    <a :href="'/api/cloud/stations/' + c.route + '.csv' + c.query" download>导出本巷断面 CSV ↓</a>
    <p class="basis"><strong>计量口径</strong>　方量按相邻有效断面的净空面积沿水平里程梯形积分；疑似交叉口、缺测断面所在区间不计入。参考面积 10 m² 仅作比较，非设计值。轴线和断面由程序自动提取，结果仅供联调，不作为结算依据。展示表面仅供浏览，不参与计量。</p>
    </template>
  </div>
</template>

<style scoped>
.engineering { display:grid; gap:10px; grid-template-columns:minmax(0,1fr); padding-block:18px; font-variant-numeric:tabular-nums; }
.row,.switch,.ticks { display:flex;align-items:center;justify-content:space-between;gap:6px; }
h2,strong { font-size:var(--font-md); }
small,.inputs { color:var(--text-2);font-size:var(--font-xs); }
small { display:block; }
button,select,input[type=number] { padding:6px 8px;border:1px solid var(--line-strong);border-radius:var(--radius-sm);background:var(--surface-raised); }
button:hover,select:hover { border-color:var(--text-3); }
button:disabled { opacity:.45; }
.switch button { flex:1; }
button[aria-pressed=true] { color:var(--accent);border-color:var(--accent-line);background:var(--accent-soft); }
.measure-entry { width:100%; color:var(--text-1); }
.measure-entry[aria-pressed=true] { color:var(--accent); }
.tool-row { display:flex; gap:6px; }
.tool-row button {
  display:inline-flex;
  flex:1 1 0;
  width:auto;
  min-width:0;
  align-items:center;
  justify-content:center;
  gap:5px;
  color:var(--text-1);
  white-space:nowrap;
}
.tool-row button[aria-pressed=true] { color:var(--accent); }
.tool-row svg { width:14px; height:14px; flex:none; fill:currentColor; }
.section-hint { color:var(--amber); font-size:var(--font-xs); line-height:1.55; }
.section-point {
  display:flex;
  flex-wrap:wrap;
  align-items:baseline;
  gap:2px 8px;
  padding:6px 8px;
  border:1px solid rgba(255, 209, 102, 0.22);
  border-radius:var(--radius-sm);
  background:rgba(255, 209, 102, 0.07);
  color:var(--text-2);
  font-size:11px;
  line-height:1.5;
  font-variant-numeric:tabular-nums;
}
.section-point span { white-space:nowrap; }
.section-point strong { color:#ffe6a8; font-size:inherit; font-weight:600; }
.analysis { padding-top:14px;border-top:1px solid var(--line); }
input { width:100%;accent-color:var(--accent); }
.ticks { gap:1px;margin-top:-8px; }
.ticks i { flex:1;height:4px;background:#408979; }
.ticks i.skipped { background:#515659; }
.metrics { display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px;font-weight:600; }
.metrics small { font-weight:400; }
.warn { color:var(--amber); }
a { color:var(--accent);font-size:var(--font-sm); }
.basis { padding-top:12px; border-top:1px solid var(--line); color:var(--text-2); font-size:var(--font-xs); line-height:1.7; }
.basis strong { color:var(--text-1); font-size:var(--font-xs); }
</style>

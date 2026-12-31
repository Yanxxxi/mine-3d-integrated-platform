<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { Cloud } from '../cloud'
import { request } from '../topics'
import { stopMeasure } from '../measure'
import CloudMeasure from './CloudMeasure.vue'
import CloudLongitudinal from './CloudLongitudinal.vue'
import CloudProfile from './CloudProfile.vue'

const props = defineProps<{ cloud: Cloud }>()
const emit = defineEmits<{ focus: [] }>()
const c = props.cloud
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
  c.mode = mode
}
function startMeasure() {
  if (c.measure) return
  if (c.mode === '模型') c.mode = '高程'
  c.picks = []
  c.pickHint = '在场景中点击原始点云，拾取点 1'
  c.measure = true
}
watch(rows, () => {
  base.value = Math.max(0, rows.value.findIndex(r => r.valid))
  const mid = rows.value.find(r => r.valid && r.s >= last.value/3)
  c.station = mid?.s ?? base.value
  start.value = 0
  end.value = last.value
})
watch(() => [c.route, c.station], async (_, __, cleanup) => {
  if (c.clip && c.row.center) c.focus++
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

watch(() => [tab.value, start.value, end.value, area.value, c.route], async (_, __, cleanup) => {
  volume.value = undefined
  if (tab.value !== '方量') return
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
    <button type="button" class="measure-entry" :aria-pressed="c.measure" title="在原始点云上拾取两点量测"
      @click="startMeasure">量测</button>
    <CloudMeasure v-if="c.measure" :cloud="c" />
    <small v-else>量测只在原始点云上进行：拾取两个真实点，读取局部坐标、距离与坡度。</small>
    <small>自动分巷 · {{ c.survey.routes.length }} 个可建模巷段 / {{ c.survey.candidates }} 个候选</small>
    <select v-model.number="c.route" aria-label="分析巷段">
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
      <CloudProfile :outline="c.row.outline" :samples="samples" :reference="reference" :deviation="tab==='形变'" />
      <p v-if="sectionError">{{ sectionError }}</p>
      <template v-if="tab==='剖面'">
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

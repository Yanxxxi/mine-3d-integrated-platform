<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch, watchEffect } from 'vue'
import type { Cloud } from '../cloud'
import { request } from '../topics'
import {
  MAX_REGION_PICKS,
  chooseVolumeEnd,
  chooseVolumeStart,
  clearVolumeSelection,
  clearMeasurePicks,
  isValidVolumeRange,
  isWholeVolumeRange,
  measurePoints,
  resetVolumeRange,
  selectAnalysisRoute,
  stopMeasure,
  switchMeasureMode,
  undoMeasurePick,
  type LocalPoint,
  type MeasureMode,
} from '../measure'
import { measureRegion } from '../regionMeasure'

const props = defineProps<{ cloud: Cloud }>()
const c = props.cloud

const modes: ReadonlyArray<{ value: MeasureMode; label: string }> = [
  { value: 'distance', label: '距离' },
  { value: 'area', label: '面积' },
  { value: 'volume', label: '采方体积' },
]

const mode = computed<MeasureMode>(() => c.measureMode ?? 'distance')
const first = computed<LocalPoint | undefined>(() => c.picks[0])
const second = computed<LocalPoint | undefined>(() => c.picks[1])
const lastPick = computed<LocalPoint | undefined>(() => c.picks[c.picks.length - 1])
const metrics = computed(() => (first.value && second.value ? measurePoints(first.value, second.value) : null))

function number(value: number, digits = 3): string {
  const normalized = Math.abs(value) < 0.5 * 10 ** -digits ? 0 : value
  return normalized.toFixed(digits)
}

function signed(value: number, digits = 3): string {
  const normalized = Math.abs(value) < 0.5 * 10 ** -digits ? 0 : value
  return (normalized > 0 ? '+' : '') + normalized.toFixed(digits)
}

function meters(value: number): string {
  return number(value) + ' m'
}

function squareMeters(value: number): string {
  return number(value) + ' m²'
}

function mileage(value: number): string {
  return number(value, 2)
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback
}

type RegionMetrics = ReturnType<typeof measureRegion>

const region = computed<{ metrics: RegionMetrics | null; error: string }>(() => {
  if (mode.value !== 'area' || c.picks.length < 3) return { metrics: null, error: '' }
  try {
    const result = measureRegion(c.picks)
    if (![result.area, result.horizontal, result.perimeter].every(Number.isFinite)) {
      throw new Error('选区量测结果无效，请检查边界点')
    }
    return { metrics: result, error: '' }
  } catch (error) {
    return { metrics: null, error: errorMessage(error, '选区无效，请检查边界点是否重合或共线') }
  }
})

// ---------------------------------------------------------------------------
// 采方体积：按当前巷段的一组断面里程，自动调用原有断面方量接口
// ---------------------------------------------------------------------------

interface VolumeResponse {
  volume: number
  covered: number
  skipped: number
  excess: number
  deficit: number
}

const stations = computed(() => c.segment.stations)
const lastStationS = computed(() => stations.value[stations.value.length - 1]?.s)
const volumeRangeValid = computed(() => isValidVolumeRange(c.volumeRange, stations.value))
const wholeRange = computed(() => isWholeVolumeRange(c.volumeRange, stations.value))
const startStation = computed<number | undefined>(() => c.volumeRange?.[0])
const endStation = computed<number | undefined>(() => (
  c.volumeRange?.length === 2 ? c.volumeRange[1] : undefined
))

const volumeKey = computed(() => {
  if (!c.measure || mode.value !== 'volume' || !volumeRangeValid.value) return ''
  return JSON.stringify([c.route, c.volumeRange[0], c.volumeRange[1]])
})

const volumeLoading = ref(false)
const volumeResponse = ref<{ key: string; data: VolumeResponse } | null>(null)
const volumeRequestError = ref<{ key: string; message: string } | null>(null)

const shownVolume = computed(() => (
  volumeResponse.value?.key === volumeKey.value ? volumeResponse.value.data : null
))
const shownRequestError = computed(() => (
  volumeRequestError.value?.key === volumeKey.value ? volumeRequestError.value.message : ''
))
const volumePending = computed(() => volumeLoading.value && volumeKey.value !== '')

function validVolumeResponse(value: VolumeResponse): boolean {
  if (!value) return false
  return [value.volume, value.covered, value.skipped, value.excess, value.deficit]
    .every(part => typeof part === 'number' && Number.isFinite(part))
    && value.volume >= 0 && value.covered >= 0 && value.skipped >= 0
}

watch([volumeKey, () => c.volumeRange], ([key], _previous, onCleanup) => {
  volumeResponse.value = null
  volumeRequestError.value = null
  volumeLoading.value = false
  if (!key) return

  const [start, end] = c.volumeRange
  if (typeof start !== 'number' || typeof end !== 'number') return
  const controller = new AbortController()
  onCleanup(() => controller.abort())
  volumeLoading.value = true

  void request<VolumeResponse>('cloud/volume' + c.query, controller.signal, {
    route: c.route,
    start,
    end,
    reference_area: 10,
  }).then((data) => {
    if (controller.signal.aborted || key !== volumeKey.value) return
    volumeLoading.value = false
    if (!validVolumeResponse(data)) {
      volumeRequestError.value = { key, message: '采方体积结果格式无效，请重试' }
      return
    }
    volumeResponse.value = { key, data }
  }).catch((error: unknown) => {
    if (controller.signal.aborted || key !== volumeKey.value) return
    volumeLoading.value = false
    volumeRequestError.value = { key, message: errorMessage(error, '采方体积计算失败，请重试') }
  })
}, { immediate: true })

const volumeValidationError = computed(() => {
  if (!c.measure || mode.value !== 'volume') return ''
  const rows = stations.value
  const range = c.volumeRange
  if (!rows.length) return '当前巷段没有可分析的断面'
  if (!range.length) {
    return rows.length < 2 ? '当前巷段没有可分析的连续断面' : ''
  }
  if (range.length === 1) {
    return rows.some(row => row.s === range[0]) ? '' : '所选起点断面不属于当前巷段'
  }
  if (range.length !== 2) return '起止断面无效，请重新选择'
  const [start, end] = range
  if (typeof start !== 'number' || typeof end !== 'number'
    || !Number.isFinite(start) || !Number.isFinite(end)) return '起止里程无效，请重新选择'
  if (!rows.some(row => row.s === start) || !rows.some(row => row.s === end)) {
    return '所选断面不属于当前巷段，请重新选择'
  }
  if (!(start < end)) return '终点里程必须大于起点里程'
  return ''
})

const volumeErrorText = computed(() => {
  if (!c.measure || mode.value !== 'volume') return ''
  if (volumeValidationError.value) return volumeValidationError.value
  const data = shownVolume.value
  if (data && !(data.covered > 0)) {
    return data.skipped > 0
      ? `所选区间没有连续有效断面，无法估算采方体积（已排除 ${number(data.skipped)} m）。`
      : '所选区间没有连续有效断面，无法估算采方体积。'
  }
  return shownRequestError.value
})

const fallbackHint = computed(() => {
  const count = c.picks.length
  if (mode.value === 'distance') {
    if (!first.value) return '在场景中点击原始点云，拾取点 1'
    if (!second.value) return '继续点击原始点云，拾取点 2'
    return '已拾取两点，可重测或结束量测'
  }
  if (mode.value === 'area') {
    if (!count) return `在场景中点击原始点云，圈选边界；至少拾取 3 点（最多 ${MAX_REGION_PICKS} 点）`
    if (count === 1) return '已拾取 1 点，继续圈选边界（至少 3 点）'
    if (count === 2) return '已拾取 2 点，再拾取 1 点自动闭合并预览'
    if (count >= MAX_REGION_PICKS) return `已拾取 ${MAX_REGION_PICKS} 点，已达上限，可撤销、重测或结束量测`
    return `已拾取 ${count} 点，已自动闭合预览；继续点击可追加边界点`
  }

  if (c.volumeRange.length === 1) {
    if (c.volumeOrigin) return `已识别 ${c.segment.name} · 起点 ${mileage(c.volumeRange[0]!)} m，请点选终点。`
    return `已选起点 ${mileage(c.volumeRange[0]!)} m，请继续点选终点。`
  }
  return '直接在点云上点选起点和终点，自动识别巷段'
})

watchEffect(() => {
  if (!c.measure || mode.value === 'distance') {
    c.measureLabel = ''
    return
  }
  if (mode.value === 'area') {
    const selection = region.value.metrics
    c.measureLabel = selection && selection.area > 0 ? `面积 ${number(selection.area)} m²` : ''
    return
  }
  const volume = shownVolume.value
  c.measureLabel = volume && volume.covered > 0 ? `采方体积 ${number(volume.volume)} m³` : ''
})

function selectMode(next: MeasureMode): void {
  if (mode.value === next) return
  switchMeasureMode(c, next)
}

function undo(): void {
  undoMeasurePick(c)
}

function restart(): void {
  clearMeasurePicks(c)
}

function finish(): void {
  stopMeasure(c)
}

function changeRoute(event: Event): void {
  const raw = (event.target as HTMLSelectElement).value
  if (raw === '') return
  selectAnalysisRoute(c, c.survey.routes, Number(raw))
}

function changeStart(event: Event): void {
  const raw = (event.target as HTMLSelectElement).value
  if (raw === '') return
  chooseVolumeStart(c, stations.value, Number(raw))
}

function changeEnd(event: Event): void {
  const raw = (event.target as HTMLSelectElement).value
  if (raw === '') return
  chooseVolumeEnd(c, stations.value, Number(raw))
}

function selectWholeRange(): void {
  resetVolumeRange(c, stations.value)
}

function reselectVolume(): void {
  clearVolumeSelection(c)
}

// 进入体积模式只关闭剖切，保留当前相机；不因自动识别出的巷段而重置范围。
watch(mode, (next) => {
  if (next === 'volume') c.clip = false
}, { immediate: true })

onBeforeUnmount(() => {
  c.measureLabel = ''
  c.volumeRange = []
  c.volumeOrigin = null
})
</script>

<template>
  <section class="measure" aria-label="点云工程量测">
    <div class="mode-switch" role="group" aria-label="量测模式">
      <button
        v-for="item in modes"
        :key="item.value"
        type="button"
        :aria-pressed="mode === item.value"
        :data-measure-mode="item.value"
        @click="selectMode(item.value)"
      >{{ item.label }}</button>
    </div>

    <p class="hint" role="status" aria-live="polite" data-measure="hint">
      {{ c.pickHint || fallbackHint }}
    </p>

    <div class="actions">
      <template v-if="mode !== 'volume'">
        <button type="button" data-measure-action="undo" :disabled="!c.picks.length" @click="undo">撤销</button>
        <button type="button" data-measure-action="restart" :disabled="!c.picks.length" @click="restart">重测</button>
      </template>
      <button
        v-if="mode === 'volume'"
        type="button"
        data-measure-action="reselect"
        :disabled="!c.volumeRange.length"
        @click="reselectVolume"
      >重选</button>
      <button type="button" data-measure-action="finish" @click="finish">结束量测</button>
    </div>

    <template v-if="mode === 'distance'">
      <div class="picks">
        <div class="pick" data-pick="1" :data-picked="first ? 'true' : 'false'">
          <span class="pick-title">点1 · 局部坐标</span>
          <template v-if="first">
            <span><i>东</i><b>{{ meters(first[0]) }}</b></span>
            <span><i>北</i><b>{{ meters(first[1]) }}</b></span>
            <span><i>高</i><b>{{ meters(first[2]) }}</b></span>
          </template>
          <span v-else class="empty">待拾取</span>
        </div>
        <div class="pick" data-pick="2" :data-picked="second ? 'true' : 'false'">
          <span class="pick-title">点2 · 局部坐标</span>
          <template v-if="second">
            <span><i>东</i><b>{{ meters(second[0]) }}</b></span>
            <span><i>北</i><b>{{ meters(second[1]) }}</b></span>
            <span><i>高</i><b>{{ meters(second[2]) }}</b></span>
          </template>
          <span v-else class="empty">待拾取</span>
        </div>
      </div>
      <dl v-if="metrics" class="results" data-measure="results">
        <div><dt>空间距离</dt><dd>{{ meters(metrics.spatial) }}</dd></div>
        <div><dt>水平距离</dt><dd>{{ meters(metrics.horizontal) }}</dd></div>
        <div><dt>有符号高差 <small>点2−点1</small></dt><dd>{{ signed(metrics.vertical) }} m</dd></div>
        <div>
          <dt>坡度 <small>高差 ÷ 水平距离</small></dt>
          <dd v-if="metrics.grade !== null">
            {{ signed(metrics.grade, 2) }}%<small>{{ signed(metrics.angle ?? 0, 1) }}°</small>
          </dd>
          <dd v-else>—</dd>
        </div>
      </dl>
      <p v-else class="pending" data-measure="pending">拾取两点后显示空间距离、水平距离、有符号高差和坡度。</p>
      <p class="basis">坐标取自拾取的原始点，局部东、北、高（m）；高差 = 点2 − 点1，坡度 = 高差 ÷ 水平距离。展示网格不参与量测。</p>
    </template>

    <template v-else-if="mode === 'area'">
      <div class="multi-picks">
        <div class="pick-meta">
          <span>边界点 · 局部坐标（东、北、高，m）</span>
          <span><b>{{ c.picks.length }}</b> / {{ MAX_REGION_PICKS }}<em v-if="c.picks.length >= 3">已闭合</em></span>
        </div>
        <div v-if="lastPick" class="last-pick" data-measure="last-pick">
          <span class="point-number">点 {{ c.picks.length }}</span>
          <span><i>东</i><b>{{ meters(lastPick[0]) }}</b></span>
          <span><i>北</i><b>{{ meters(lastPick[1]) }}</b></span>
          <span><i>高</i><b>{{ meters(lastPick[2]) }}</b></span>
        </div>
        <p v-else class="empty-line" data-measure="last-pick">尚未拾取边界点。</p>
        <details v-if="c.picks.length > 1" class="pick-list">
          <summary>全部边界点坐标（{{ c.picks.length }}）</summary>
          <ol aria-label="已拾取边界点坐标">
            <li v-for="(point, index) in c.picks" :key="index">
              <span>#{{ index + 1 }}</span>
              <span>东 {{ meters(point[0]) }}</span>
              <span>北 {{ meters(point[1]) }}</span>
              <span>高 {{ meters(point[2]) }}</span>
            </li>
          </ol>
        </details>
      </div>

      <dl v-if="region.metrics" class="results region-results" data-measure="region-results">
        <div><dt>空间面积</dt><dd>{{ squareMeters(region.metrics.area) }}</dd></div>
        <div><dt>水平投影面积</dt><dd>{{ squareMeters(region.metrics.horizontal) }}</dd></div>
        <div><dt>空间周长</dt><dd>{{ meters(region.metrics.perimeter) }}</dd></div>
      </dl>
      <p v-else-if="region.error" class="error" role="alert" data-measure="region-error">{{ region.error }}</p>
      <p v-else class="pending" data-measure="pending">拾取至少 3 个边界点后自动闭合并预览面积。</p>
      <p class="basis">长度为空间长度（m）。空间面积按空间多边形在主投影平面上的矢量面积计算，竖面同样有效；非平面边界按主投影平面投影，不表示展开后的真实表面积。水平投影面积按局部东—北平面计算；周长含自动闭合的首尾边。边界无需点回首点。</p>
    </template>

    <template v-else>
      <div class="volume-controls">
        <label class="field">
          <span>分析巷段</span>
          <select :value="c.volumeRange.length ? c.route : ''" aria-label="分析巷段" @change="changeRoute">
            <option value="" disabled>自动识别（可手动选择）</option>
            <option v-for="(route, index) in c.survey.routes" :key="route.name" :value="index">
              {{ route.name }} · {{ route.stations.length - 1 }} m
            </option>
          </select>
        </label>
        <div class="range-row">
          <label class="field">
            <span>起点里程 <small>m</small></span>
            <select :value="startStation ?? ''" aria-label="起点里程" :disabled="!c.volumeRange.length" @change="changeStart">
              <option value="" disabled>请选择</option>
              <option v-for="station in stations" :key="station.s" :value="station.s" :disabled="station.s === lastStationS">{{ station.s }} m</option>
            </select>
          </label>
          <label class="field">
            <span>终点里程 <small>m</small></span>
            <select :value="endStation ?? ''" aria-label="终点里程" :disabled="startStation === undefined" @change="changeEnd">
              <option value="" disabled>请选择</option>
              <option
                v-for="station in stations"
                :key="station.s"
                :value="station.s"
                :disabled="startStation !== undefined && station.s <= startStation"
              >{{ station.s }} m</option>
            </select>
          </label>
          <button
            type="button"
            class="whole-button"
            :aria-pressed="wholeRange"
            :disabled="!c.volumeRange.length"
            @click="selectWholeRange"
          >整段</button>
        </div>
      </div>

      <template v-if="shownVolume && shownVolume.covered > 0">
        <div class="volume-results" data-measure="volume-results">
          <div class="volume-main">
            <span>采方体积</span>
            <strong><span data-measure="volume-value">{{ number(shownVolume.volume) }}</span><small>m³</small></strong>
          </div>
          <dl class="volume-lengths">
            <div><dt>有效长度</dt><dd>{{ meters(shownVolume.covered) }}</dd></div>
            <div><dt>排除长度</dt><dd>{{ meters(shownVolume.skipped) }}</dd></div>
          </dl>
        </div>
        <p v-if="shownVolume.skipped > 0" class="partial" role="status" data-measure="volume-partial">
          部分统计：缺测或无效段不计入。
        </p>
      </template>
      <p v-else-if="volumePending" class="pending" role="status" data-measure="volume-loading">正在计算采方体积…</p>
      <p v-else-if="volumeErrorText" class="error" role="alert" data-measure="volume-error">{{ volumeErrorText }}</p>
      <p v-else-if="!c.volumeRange.length" class="pending" data-measure="pending">也可用下拉手动选择巷段和里程。</p>

      <p class="basis">按实测断面估算巷道净空体积，仅供参考。</p>
    </template>
  </section>
</template>

<style scoped>
.measure {
  display: grid;
  gap: 8px;
  grid-template-columns: minmax(0, 1fr);
  padding: 10px;
  border: 1px solid var(--accent-line);
  border-radius: var(--radius-sm);
  background: var(--accent-soft);
  font-variant-numeric: tabular-nums;
}
.measure button { cursor: pointer; }
.measure button:disabled { cursor: not-allowed; opacity: 0.45; }
.mode-switch {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 3px;
  padding: 2px;
  border: 1px solid var(--line);
  border-radius: var(--radius-sm);
  background: rgba(0, 0, 0, 0.18);
}
.mode-switch button {
  padding: 4px 5px;
  border: 1px solid transparent;
  border-radius: 6px;
  color: var(--text-2);
  font-size: var(--font-xs);
  line-height: 1.4;
}
.mode-switch button:hover { color: var(--text-1); }
.mode-switch button[aria-pressed="true"] {
  border-color: var(--accent-line);
  background: var(--accent-soft);
  color: var(--accent-strong);
  font-weight: 600;
}
.hint { color: var(--text-1); font-size: var(--font-xs); line-height: 1.55; overflow-wrap: anywhere; }
.actions { display: flex; gap: 6px; }
.actions button {
  flex: 1;
  padding: 5px 6px;
  border: 1px solid var(--line-strong);
  border-radius: var(--radius-sm);
  background: var(--surface-raised);
  color: var(--text-1);
  font-size: var(--font-xs);
  line-height: 1.45;
}
.actions button:hover:enabled { border-color: var(--text-3); }
.actions button[data-measure-action="finish"] { color: var(--text-2); }
.picks, .results { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 6px; }
.pick {
  display: grid;
  gap: 2px;
  align-content: start;
  padding: 7px 8px;
  border: 1px solid var(--line);
  border-radius: var(--radius-sm);
  background: rgba(0, 0, 0, 0.16);
  font-size: var(--font-xs);
}
.pick-title { margin-bottom: 2px; color: var(--accent-strong); font-weight: 600; }
.pick > span:not(.pick-title) { display: flex; justify-content: space-between; gap: 6px; min-width: 0; }
.pick i { color: var(--text-3); font-style: normal; }
.pick b { font-weight: 500; overflow-wrap: anywhere; text-align: right; }
.empty { color: var(--text-3); }
.multi-picks { display: grid; gap: 5px; min-width: 0; }
.pick-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  color: var(--text-2);
  font-size: var(--font-xs);
}
.pick-meta > span:first-child { min-width: 0; overflow-wrap: anywhere; }
.pick-meta > span:last-child { flex: none; white-space: nowrap; }
.pick-meta b { color: var(--text-1); font-weight: 600; }
.pick-meta em {
  margin-left: 4px;
  padding: 1px 5px;
  border-radius: 999px;
  background: var(--accent-soft);
  color: var(--accent);
  font-size: 11px;
  font-style: normal;
}
.last-pick {
  display: grid;
  grid-template-columns: auto repeat(3, minmax(0, 1fr));
  gap: 5px 7px;
  align-items: baseline;
  padding: 6px 8px;
  border: 1px solid var(--line);
  border-radius: var(--radius-sm);
  background: rgba(0, 0, 0, 0.16);
  font-size: var(--font-xs);
}
.last-pick .point-number { color: var(--accent-strong); font-weight: 600; white-space: nowrap; }
.last-pick > span:not(.point-number) { display: grid; gap: 1px; min-width: 0; }
.last-pick i { color: var(--text-3); font-size: 11px; font-style: normal; }
.last-pick b { font-weight: 500; white-space: nowrap; overflow-wrap: anywhere; }
.empty-line { color: var(--text-3); font-size: var(--font-xs); }
.pick-list { padding-top: 4px; border-top: 1px dashed var(--line); color: var(--text-2); font-size: var(--font-xs); }
.pick-list summary { cursor: pointer; user-select: none; }
.pick-list ol {
  display: grid;
  gap: 2px;
  max-height: 108px;
  margin-top: 4px;
  overflow: auto;
  scrollbar-color: rgba(255, 255, 255, 0.2) transparent;
  scrollbar-width: thin;
}
.pick-list li {
  display: grid;
  grid-template-columns: 24px repeat(3, minmax(0, 1fr));
  gap: 3px;
  align-items: baseline;
  color: var(--text-2);
  font-size: 11px;
}
.pick-list li > span:first-child { color: var(--text-3); }
.results { margin: 0; }
.results > div {
  display: grid;
  gap: 1px;
  align-content: start;
  min-width: 0;
  padding: 7px 8px;
  border-radius: var(--radius-sm);
  background: rgba(0, 0, 0, 0.16);
}
.results dt { color: var(--text-3); font-size: var(--font-xs); }
.results dt small, .results dd small { color: var(--text-3); font-size: 11px; font-weight: 400; }
.results dd { margin: 0; color: var(--text-1); font-size: var(--font-sm); font-weight: 600; overflow-wrap: anywhere; }
.results dd small { margin-left: 4px; }
.region-results { grid-template-columns: repeat(3, minmax(0, 1fr)); }
.region-results > div { padding: 6px 7px; }
.region-results dd { font-size: 13px; white-space: nowrap; }
.volume-controls { display: grid; gap: 7px; }
.field { display: grid; gap: 3px; min-width: 0; color: var(--text-2); font-size: var(--font-xs); }
.field small { color: var(--text-3); font-size: 11px; }
.field select {
  width: 100%;
  min-width: 0;
  height: 30px;
  padding: 4px 6px;
  border: 1px solid var(--line-strong);
  border-radius: var(--radius-sm);
  background: var(--surface-raised);
  color: var(--text-1);
  font-size: var(--font-xs);
}
.field select:disabled { opacity: 0.45; }
.range-row { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) auto; gap: 6px; align-items: end; }
.whole-button {
  height: 30px;
  padding: 0 9px;
  border: 1px solid var(--line-strong);
  border-radius: var(--radius-sm);
  background: var(--surface-raised);
  color: var(--text-1);
  font-size: var(--font-xs);
  white-space: nowrap;
}
.whole-button:hover { border-color: var(--text-3); }
.whole-button[aria-pressed="true"] {
  border-color: var(--accent-line);
  background: var(--accent-soft);
  color: var(--accent);
}
.volume-results {
  display: grid;
  gap: 7px;
  padding: 10px;
  border: 1px solid var(--accent-line);
  border-radius: var(--radius-sm);
  background: rgba(0, 0, 0, 0.18);
}
.volume-main { display: grid; gap: 2px; color: var(--text-2); font-size: var(--font-xs); }
.volume-main strong { color: var(--accent-strong); font-size: 24px; font-weight: 650; line-height: 1.2; white-space: nowrap; }
.volume-main strong small { margin-left: 4px; color: var(--text-2); font-size: var(--font-xs); font-weight: 500; }
.volume-lengths { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 6px; margin: 0; }
.volume-lengths div {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 6px;
  padding-top: 6px;
  border-top: 1px solid var(--line);
}
.volume-lengths dt { color: var(--text-3); font-size: var(--font-xs); }
.volume-lengths dd { margin: 0; color: var(--text-1); font-size: var(--font-xs); font-weight: 600; white-space: nowrap; }
.partial { color: var(--amber); font-size: var(--font-xs); line-height: 1.55; }
.pending, .basis { color: var(--text-2); font-size: var(--font-xs); }
.basis { line-height: 1.6; }
.error { color: var(--amber); font-size: var(--font-xs); line-height: 1.55; overflow-wrap: anywhere; }
</style>

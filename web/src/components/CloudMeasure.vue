<script setup lang="ts">
import { computed } from 'vue'
import type { Cloud } from '../cloud'
import { measurePoints, stopMeasure, type LocalPoint } from '../measure'

const props = defineProps<{ cloud: Cloud }>()
const c = props.cloud

const first = computed<LocalPoint | undefined>(() => c.picks[0])
const second = computed<LocalPoint | undefined>(() => c.picks[1])
const metrics = computed(() => (first.value && second.value ? measurePoints(first.value, second.value) : null))
const fallbackHint = computed(() => {
  if (!first.value) return '在场景中点击原始点云，拾取点 1'
  if (!second.value) return '继续点击原始点云，拾取点 2'
  return '已拾取两点，可重测或结束量测'
})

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

function restart(): void {
  c.picks = []
  c.pickHint = '在场景中点击原始点云，拾取点 1'
}

function finish(): void {
  stopMeasure(c)
}
</script>

<template>
  <section class="measure" aria-label="原始点量测">
    <p class="hint" role="status" aria-live="polite" data-measure="hint">
      {{ c.pickHint || fallbackHint }}
    </p>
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
    <div class="actions">
      <button type="button" :disabled="!c.picks.length" @click="restart">重测</button>
      <button type="button" @click="finish">结束量测</button>
    </div>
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
.hint { color: var(--text-1); font-size: var(--font-xs); }
.picks, .results { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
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
.results { margin: 0; }
.results > div {
  display: grid;
  gap: 1px;
  align-content: start;
  padding: 7px 8px;
  border-radius: var(--radius-sm);
  background: rgba(0, 0, 0, 0.16);
}
.results dt { color: var(--text-3); font-size: var(--font-xs); }
.results dt small, .results dd small { color: var(--text-3); font-size: 11px; font-weight: 400; }
.results dd { margin: 0; color: var(--text-1); font-size: var(--font-sm); font-weight: 600; overflow-wrap: anywhere; }
.results dd small { margin-left: 4px; }
.pending, .basis { color: var(--text-2); font-size: var(--font-xs); }
.basis { line-height: 1.6; }
.actions { display: flex; gap: 8px; }
.actions button {
  flex: 1;
  padding: 6px 8px;
  border: 1px solid var(--line-strong);
  border-radius: var(--radius-sm);
  background: var(--surface-raised);
  color: var(--text-1);
  font-size: var(--font-xs);
}
.actions button:hover:enabled { border-color: var(--text-3); }
.actions button:disabled { opacity: 0.45; }
</style>

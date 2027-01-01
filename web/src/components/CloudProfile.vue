<script setup lang="ts">
import { computed } from 'vue'

const props = defineProps<{
  outline: number[][]
  samples: number[][]
  reference: number[][]
  deviation: boolean
  projection?: readonly [number, number] | null
}>()

type Point = readonly [number, number]
type TickAnchor = 'start' | 'middle' | 'end'

interface Tick {
  key: string
  value: number
  position: number
  label: string
  anchor: TickAnchor
}

const PLOT_LEFT = 44
const PLOT_RIGHT = 305
const PLOT_TOP = 23
const PLOT_BOTTOM = 181
const PLOT_WIDTH = PLOT_RIGHT - PLOT_LEFT
const PLOT_HEIGHT = PLOT_BOTTOM - PLOT_TOP
const PLOT_ASPECT = PLOT_WIDTH / PLOT_HEIGHT
const TICK_TARGET = 4

function toPoints(rows: number[][]): Point[] {
  const points: Point[] = []
  for (const row of rows) {
    if (!Array.isArray(row)) continue
    const x: unknown = row[0]
    const z: unknown = row[1]
    if (typeof x === 'number' && typeof z === 'number' && Number.isFinite(x) && Number.isFinite(z)) {
      points.push([x, z])
    }
  }
  return points
}

function toProjection(raw: readonly [number, number] | null | undefined): Point | null {
  if (!raw) return null
  const [x, z] = raw
  return Number.isFinite(x) && Number.isFinite(z) ? [x, z] : null
}

function niceStep(span: number): number {
  const rough = span / TICK_TARGET
  const magnitude = 10 ** Math.floor(Math.log10(rough))
  const fraction = rough / magnitude
  let multiple: number
  if (fraction < 1.5) multiple = 1
  else if (fraction < 2.25) multiple = 2
  else if (fraction < 3.5) multiple = 2.5
  else if (fraction < 7.5) multiple = 5
  else multiple = 10
  return multiple * magnitude
}

function tickDecimals(step: number): number {
  const exponent = Math.floor(Math.log10(step))
  const fraction = step / 10 ** exponent
  const needsExtraDecimal = Math.abs(fraction - Math.round(fraction)) > 1e-8
  return Math.min(8, Math.max(0, -exponent + (needsExtraDecimal ? 1 : 0)))
}

function buildTicks(min: number, max: number, step: number): { value: number; label: string }[] {
  const decimals = tickDecimals(step)
  const epsilon = step * 1e-9
  const first = Math.ceil((min - epsilon) / step)
  const last = Math.floor((max + epsilon) / step)
  const ticks: { value: number; label: string }[] = []

  for (let index = first; index <= last && ticks.length < 16; index += 1) {
    const value = index === 0 ? 0 : index * step
    const label = value.toFixed(decimals)
    ticks.push({ value, label: /^-0(?:\.0+)?$/.test(label) ? label.slice(1) : label })
  }
  return ticks
}

function xLabelAnchor(label: string, position: number): TickAnchor {
  const halfWidth = label.length * 2.8
  if (position + halfWidth > 312) return 'end'
  if (position - halfWidth < 3) return 'start'
  return 'middle'
}

const outlinePoints = computed(() => toPoints(props.outline))
const samplePoints = computed(() => toPoints(props.samples))
const referencePoints = computed(() => toPoints(props.reference))
const projectionPoint = computed<Point | null>(() => toProjection(props.projection))
const hasVisibleData = computed(
  () =>
    outlinePoints.value.length > 0 ||
    samplePoints.value.length > 0 ||
    (props.deviation && referencePoints.value.length > 0) ||
    projectionPoint.value !== null,
)

const chart = computed(() => {
  if (!hasVisibleData.value) return null

  const outline = outlinePoints.value
  const samples = samplePoints.value
  const reference = referencePoints.value
  const projection = projectionPoint.value
  // 参考环也参与公共范围计算，切换 deviation 时坐标比例不跳动。
  // 投影点只参与视图范围，不并入真实散点、轮廓或计量。
  const extent = [...outline, ...samples, ...reference, ...(projection ? [projection] : [])]

  let minX = Infinity
  let maxX = -Infinity
  let minZ = Infinity
  let maxZ = -Infinity
  for (const [x, z] of extent) {
    if (x < minX) minX = x
    if (x > maxX) maxX = x
    if (z < minZ) minZ = z
    if (z > maxZ) maxZ = z
  }

  const spanX = maxX - minX
  const spanZ = maxZ - minZ
  const flat = spanX === 0 && spanZ === 0
  const centerX = (minX + maxX) / 2
  const centerZ = (minZ + maxZ) / 2
  const paddedHalfX = flat ? 1 : spanX * 0.58
  const paddedHalfZ = flat ? 1 : spanZ * 0.58
  const viewHalfX = Math.max(paddedHalfX, paddedHalfZ * PLOT_ASPECT)
  const viewHalfZ = viewHalfX / PLOT_ASPECT
  const scale = PLOT_WIDTH / (viewHalfX * 2)
  const viewMinX = centerX - viewHalfX
  const viewMaxX = centerX + viewHalfX
  const viewMinZ = centerZ - viewHalfZ
  const viewMaxZ = centerZ + viewHalfZ

  const xAt = (x: number) => PLOT_LEFT + (x - viewMinX) * scale
  const yAt = (z: number) => PLOT_TOP + (viewMaxZ - z) * scale
  const toPolygon = (points: readonly Point[]) =>
    points.map(([x, z]) => `${xAt(x).toFixed(2)},${yAt(z).toFixed(2)}`).join(' ')

  let projectionMarker: {
    cx: number
    cy: number
    labelX: number
    labelY: number
    anchor: 'start' | 'end'
  } | null = null
  if (projection) {
    const cx = xAt(projection[0])
    const cy = yAt(projection[1])
    if (Number.isFinite(cx) && Number.isFinite(cy)) {
      const onLeft = cx > PLOT_RIGHT - 26
      projectionMarker = {
        cx,
        cy,
        labelX: cx + (onLeft ? -7 : 7),
        labelY: cy < PLOT_TOP + 12 ? cy + 12 : cy - 6,
        anchor: onLeft ? 'end' : 'start',
      }
    }
  }

  const xTicks: Tick[] = buildTicks(viewMinX, viewMaxX, niceStep(viewMaxX - viewMinX)).map(
    (tick, index) => {
      const position = xAt(tick.value)
      return {
        key: `x-${index}`,
        value: tick.value,
        position,
        label: tick.label,
        anchor: xLabelAnchor(tick.label, position),
      }
    },
  )
  const zTicks: Tick[] = buildTicks(viewMinZ, viewMaxZ, niceStep(viewMaxZ - viewMinZ)).map(
    (tick, index) => ({
      key: `z-${index}`,
      value: tick.value,
      position: yAt(tick.value),
      label: tick.label,
      anchor: 'end',
    }),
  )

  return {
    xTicks,
    zTicks,
    samples: samples.map(([x, z]) => ({ cx: xAt(x), cy: yAt(z) })),
    outlinePolygon: outline.length > 0 ? toPolygon(outline) : '',
    referencePolygon: props.deviation && reference.length > 0 ? toPolygon(reference) : '',
    projection: projectionMarker,
  }
})
</script>

<template>
  <div class="cloud-profile">
    <svg
      v-if="chart"
      class="profile-plot"
      viewBox="0 0 315 210"
      preserveAspectRatio="xMidYMid meet"
      role="img"
      aria-label="矿井断面图，横轴 x、纵轴 z，单位均为米"
    >
      <rect
        class="plot-bg"
        :x="PLOT_LEFT"
        :y="PLOT_TOP"
        :width="PLOT_WIDTH"
        :height="PLOT_HEIGHT"
      />

      <g class="grid" aria-hidden="true">
        <line
          v-for="tick in chart.xTicks"
          :key="`grid-${tick.key}`"
          class="grid-line"
          :x1="tick.position"
          :x2="tick.position"
          :y1="PLOT_TOP"
          :y2="PLOT_BOTTOM"
        />
        <line
          v-for="tick in chart.zTicks"
          :key="`grid-${tick.key}`"
          class="grid-line"
          :x1="PLOT_LEFT"
          :x2="PLOT_RIGHT"
          :y1="tick.position"
          :y2="tick.position"
        />
      </g>
      <rect
        class="plot-frame"
        :x="PLOT_LEFT"
        :y="PLOT_TOP"
        :width="PLOT_WIDTH"
        :height="PLOT_HEIGHT"
      />

      <g class="axes" aria-hidden="true">
        <line
          v-for="tick in chart.xTicks"
          :key="`mark-${tick.key}`"
          class="axis-mark"
          :x1="tick.position"
          :x2="tick.position"
          :y1="PLOT_BOTTOM"
          :y2="PLOT_BOTTOM + 3.5"
        />
        <text
          v-for="tick in chart.xTicks"
          :key="`label-${tick.key}`"
          class="tick-label"
          :x="tick.position"
          :y="PLOT_BOTTOM + 14.5"
          :text-anchor="tick.anchor"
        >
          {{ tick.label }}
        </text>
        <line
          v-for="tick in chart.zTicks"
          :key="`mark-${tick.key}`"
          class="axis-mark"
          :x1="PLOT_LEFT"
          :x2="PLOT_LEFT - 3.5"
          :y1="tick.position"
          :y2="tick.position"
        />
        <text
          v-for="tick in chart.zTicks"
          :key="`label-${tick.key}`"
          class="tick-label"
          :x="PLOT_LEFT - 8"
          :y="tick.position"
          dy="0.34em"
          text-anchor="end"
        >
          {{ tick.label }}
        </text>
        <text class="axis-unit" x="10" y="12.5">z / m</text>
        <text class="axis-unit" :x="PLOT_RIGHT" y="205.5" text-anchor="end">x / m</text>
      </g>

      <polygon
        v-if="chart.outlinePolygon"
        class="outline-area"
        :points="chart.outlinePolygon"
      />
      <g class="samples">
        <circle
          v-for="(point, index) in chart.samples"
          :key="index"
          class="sample-point"
          :cx="point.cx"
          :cy="point.cy"
          r="1.6"
        />
      </g>
      <polygon
        v-if="chart.referencePolygon"
        class="reference-ring"
        :points="chart.referencePolygon"
      />
      <polygon
        v-if="chart.outlinePolygon"
        class="outline-ring"
        :points="chart.outlinePolygon"
      />
      <g
        v-if="chart.projection"
        class="section-projection"
        data-section-projection
        aria-label="所点击原始点在断面上的投影"
      >
        <circle
          class="projection-halo"
          :cx="chart.projection.cx"
          :cy="chart.projection.cy"
          r="5.6"
        />
        <circle
          class="projection-dot"
          :cx="chart.projection.cx"
          :cy="chart.projection.cy"
          r="2.7"
        />
        <text
          class="projection-label"
          :x="chart.projection.labelX"
          :y="chart.projection.labelY"
          :text-anchor="chart.projection.anchor"
        >投影</text>
      </g>
    </svg>

    <div v-else class="profile-empty" role="status">
      <svg class="empty-mark" viewBox="0 0 42 32" aria-hidden="true">
        <polygon
          class="empty-ring"
          points="20,3 32,8 36,19 28,28 14,28 6,20 7,9"
        />
        <circle class="empty-dot" cx="18" cy="12" r="1.3" />
        <circle class="empty-dot" cx="27" cy="13" r="1.1" />
        <circle class="empty-dot" cx="22" cy="21" r="1.3" />
        <circle class="empty-dot" cx="13" cy="20" r="1.1" />
      </svg>
      <span>暂无断面数据</span>
    </div>
  </div>
</template>

<style scoped>
.cloud-profile {
  --profile-grid: rgba(157, 185, 198, 0.12);
  --profile-axis: rgba(157, 185, 198, 0.5);
  --profile-label: #8da2ae;
  --profile-unit: #b7c9d2;
  --profile-sample: #8ecff4;
  --profile-outline: #43dfc5;
  --profile-reference: #ffb45f;

  position: relative;
  box-sizing: border-box;
  width: 100%;
  max-width: 315px;
  min-width: 0;
  aspect-ratio: 315 / 210;
  overflow: hidden;
  border: 1px solid rgba(161, 190, 203, 0.15);
  border-radius: var(--radius-md, 11px);
  background:
    radial-gradient(130% 105% at 14% 0%, rgba(43, 76, 90, 0.3) 0%, rgba(43, 76, 90, 0) 58%),
    linear-gradient(155deg, #111a20 0%, #0d1317 62%, #0b1014 100%);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.035);
  color-scheme: dark;
  font-family:
    "Microsoft YaHei UI", "Microsoft YaHei", "PingFang SC", "Noto Sans SC", sans-serif;
  isolation: isolate;
}

.profile-plot {
  display: block;
  width: 100%;
  height: 100%;
}

.plot-bg {
  fill: rgba(6, 12, 16, 0.36);
}

.grid-line {
  stroke: var(--profile-grid);
  stroke-width: 0.75;
  shape-rendering: crispEdges;
}

.plot-frame {
  fill: none;
  stroke: rgba(160, 189, 202, 0.22);
  stroke-width: 0.8;
}

.axis-mark {
  stroke: var(--profile-axis);
  stroke-width: 0.8;
}

.tick-label {
  fill: var(--profile-label);
  font-size: 10px;
  font-variant-numeric: tabular-nums;
  letter-spacing: 0.01em;
}

.axis-unit {
  fill: var(--profile-unit);
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.02em;
}

.outline-area {
  fill: rgba(67, 223, 197, 0.055);
  stroke: none;
}

.outline-ring {
  fill: none;
  stroke: var(--profile-outline);
  stroke-width: 1.8;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.reference-ring {
  fill: none;
  stroke: var(--profile-reference);
  stroke-width: 1.6;
  stroke-dasharray: 5 3.5;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.sample-point {
  fill: var(--profile-sample);
  fill-opacity: 0.74;
}

.projection-halo {
  fill: rgba(255, 209, 102, 0.2);
  stroke: rgba(255, 209, 102, 0.78);
  stroke-width: 1;
}

.projection-dot {
  fill: #ffd166;
  stroke: #201808;
  stroke-width: 1.1;
}

.projection-label {
  fill: #ffe6a8;
  stroke: rgba(13, 19, 23, 0.92);
  stroke-width: 2.4px;
  stroke-linejoin: round;
  paint-order: stroke;
  font-size: 9px;
  font-weight: 600;
  letter-spacing: 0.02em;
}

.profile-empty {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  color: #91a5b0;
  font-size: 11px;
  letter-spacing: 0.04em;
  line-height: 1.4;
}

.empty-mark {
  width: 42px;
  height: 32px;
}

.empty-ring {
  fill: rgba(67, 223, 197, 0.04);
  stroke: rgba(107, 177, 176, 0.62);
  stroke-width: 1;
  stroke-dasharray: 2.4 2.2;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.empty-dot {
  fill: #7fb7d6;
  fill-opacity: 0.72;
}
</style>

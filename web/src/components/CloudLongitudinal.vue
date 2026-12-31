<script setup lang="ts">
import { computed } from 'vue'
import type { Cloud } from '../cloud'

const props = defineProps<{ cloud: Cloud }>()
const c = props.cloud
const limits = computed(() => {
  const offset = c.survey.minimum - c.survey.bounds[0][2]
  const elevations = c.segment.stations.map(row => {
    if (!row.valid || !row.center) return null
    const levels = row.outline.map(point => point[1]! + row.center![2] + offset)
    return [Math.min(...levels), Math.max(...levels)]
  })
  const values = elevations.flat().filter((z): z is number => z !== null)
  const min = values.length ? Math.floor(Math.min(...values)) : 0
  const max = values.length ? Math.ceil(Math.max(...values)) : 1
  const paths = [0, 1].map(side => elevations.map((pair,i) => {
    if (!pair) return ''
    const y = 144 - 120 * (pair[side]! - min) / (max-min)
    return (elevations[i-1] ? 'L' : 'M') + x(i) + ' ' + y
  }).join(' '))
  return { min, max, paths, elevations }
})
const x = (s:number) => 42 + 250 * s / (c.segment.stations.length - 1)
function seek(event: MouseEvent) {
  const bounds = (event.currentTarget as SVGSVGElement).getBoundingClientRect()
  const fraction = ((event.clientX-bounds.left)*315/bounds.width-42)/250
  c.station = Math.round(Math.max(0,Math.min(1,fraction)) * (c.segment.stations.length-1))
}
</script>

<template>
  <svg viewBox="0 0 315 174" role="img" aria-label="纵剖面，点击切换断面" @click="seek">
    <g v-for="i in [0,1,2,3,4]" :key="i">
      <path :d="'M42 ' + (24+30*i) + 'h250'" stroke="#343e48"/>
      <text x="34" :y="28+30*i" text-anchor="end">{{ (limits.max-(limits.max-limits.min)*i/4).toFixed(1) }}</text>
    </g>
    <path v-for="(line,i) in limits.paths" :key="i" :d="line" :stroke="i ? '#3ee0c5':'#66b6eb'" fill="none" stroke-width="2"/>
    <path :d="'M'+x(c.station)+' 18v130'" stroke="#ffbd69" stroke-dasharray="4 2"/>
    <text x="42" y="163">0 m</text>
    <text x="292" y="163" text-anchor="end">{{ c.segment.stations.length-1 }} m</text>
    <text x="42" y="14">高程 / m</text>
  </svg>
  <div>青色顶界 · 蓝色底界 · 纵向放大</div>
  <div v-if="limits.elevations[c.station]">
    顶界 {{ limits.elevations[c.station]?.[1]?.toFixed(2) }} m　底界 {{ limits.elevations[c.station]?.[0]?.toFixed(2) }} m
  </div>
</template>

<style scoped>
svg { width:100%; cursor:crosshair; background:var(--bg-0); border-radius:var(--radius-sm); }
text,div { fill:var(--text-2); color:var(--text-2); font-size:var(--font-xs); }
</style>

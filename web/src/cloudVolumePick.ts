import type { Station } from './cloud.ts'
import type { LocalPoint } from './measure.ts'

export interface VolumeRoute {
  stations: readonly Station[]
}

export interface VolumeStationMatch {
  station: Station
  index: number
  distance: number
  /** 该断面的拾取距离上限（米），按断面尺寸给出。 */
  limit: number
}

export interface VolumeRouteCandidate extends VolumeStationMatch {
  routeIndex: number
  /** 该点到本巷段最近有效断面的距离是否在可信范围内。 */
  credible: boolean
}

export type VolumeStartResult =
  | { ok: true; routeIndex: number; station: Station; index: number; distance: number }
  | { ok: false; hint: string }

export type VolumeEndResult =
  | {
    ok: true
    routeIndex: number
    /** 第一次点击匹配到的断面。 */
    first: VolumeStationMatch
    /** 第二次点击匹配到的断面。 */
    second: VolumeStationMatch
    /** 升序后的断面里程闭区间。 */
    range: [number, number]
  }
  | { ok: false; hint: string }

/** 两条候选巷道的合距离相差不超过该值（或相对差值）时判为歧义。 */
const VOLUME_ROUTE_AMBIGUITY_MARGIN = 0.35
/** 单端候选与它自己最近可信断面的距离差超过该值（米）时，不参与联合识别。 */
export const VOLUME_ROUTE_CANDIDATE_MARGIN = 0.5

function stationPoint(station: Station, index: number): [number, number, number] {
  const item = station.outline[index]!
  const center = station.center!
  const x = item[0] ?? 0
  const z = item[1] ?? 0
  return [
    center[0] + x * station.right[0],
    center[1] + x * station.right[1],
    center[2] + z,
  ]
}

function segmentDistanceSquared(
  point: LocalPoint,
  a: readonly number[],
  b: readonly number[],
): number {
  const abx = b[0]! - a[0]!
  const aby = b[1]! - a[1]!
  const abz = b[2]! - a[2]!
  const apx = point[0] - a[0]!
  const apy = point[1] - a[1]!
  const apz = point[2] - a[2]!
  const lengthSquared = abx * abx + aby * aby + abz * abz
  const t = lengthSquared > 0
    ? Math.min(1, Math.max(0, (apx * abx + apy * aby + apz * abz) / lengthSquared))
    : 0
  const dx = apx - abx * t
  const dy = apy - aby * t
  const dz = apz - abz * t
  return dx * dx + dy * dy + dz * dz
}

/** 拾取点到断面真实轮廓线的最近距离（局部东、北、高，米）；无效或缺测断面返回 Infinity。 */
export function volumeStationDistance(point: LocalPoint, station: Station): number {
  const count = station.outline.length
  if (!station.valid || !station.center || count < 3) return Number.POSITIVE_INFINITY
  let previous = stationPoint(station, count - 1)
  let best = Number.POSITIVE_INFINITY
  for (let index = 0; index < count; index += 1) {
    const current = stationPoint(station, index)
    best = Math.min(best, segmentDistanceSquared(point, previous, current))
    previous = current
  }
  return Math.sqrt(best)
}

/** 断面匹配的距离上限：按断面跨度给出，避免把远处或别条巷段的点当作断面。 */
export function volumeStationLimit(station: Station): number {
  const width = typeof station.width === 'number' && Number.isFinite(station.width) ? station.width : 0
  const height = typeof station.height === 'number' && Number.isFinite(station.height) ? station.height : 0
  return Math.max(1.5, Math.max(width, height) * 0.75)
}

/**
 * 在给定巷段的真实有效断面中，按原始点位置找轮廓线最近的断面。
 * 只统计 valid 且有中心和轮廓的断面；不判断是否超过距离上限。
 */
export function nearestVolumeStation(
  point: LocalPoint,
  stations: readonly Station[],
): VolumeStationMatch | null {
  let best: VolumeStationMatch | null = null
  for (let index = 0; index < stations.length; index += 1) {
    const station = stations[index]!
    const distance = volumeStationDistance(point, station)
    if (!Number.isFinite(distance)) continue
    if (!best || distance < best.distance) {
      best = { station, index, distance, limit: volumeStationLimit(station) }
    }
  }
  return best
}

/**
 * 一个原始点对全部巷段各给出最近断面候选（每个巷段最多一个），按距离升序。
 * 候选的 credible 表示该距离是否在断面匹配阈值内。
 */
export function volumeRouteCandidates(
  point: LocalPoint,
  routes: readonly VolumeRoute[],
): VolumeRouteCandidate[] {
  const candidates: VolumeRouteCandidate[] = []
  for (let routeIndex = 0; routeIndex < routes.length; routeIndex += 1) {
    const match = nearestVolumeStation(point, routes[routeIndex]!.stations)
    if (!match) continue
    candidates.push({
      ...match,
      routeIndex,
      credible: match.distance <= match.limit,
    })
  }
  candidates.sort((a, b) => a.distance - b.distance || a.routeIndex - b.routeIndex)
  return candidates
}

/** 第一击：在全部巷段中匹配最近的可信有效断面，不受当前 c.route 限制。 */
export function matchVolumeStart(point: LocalPoint, routes: readonly VolumeRoute[]): VolumeStartResult {
  const candidate = volumeRouteCandidates(point, routes).find((item) => item.credible)
  if (!candidate) {
    return { ok: false, hint: '附近没有足够近的有效断面（可能过远或位于缺测区域），请靠近巷道原始点重试' }
  }
  return {
    ok: true,
    routeIndex: candidate.routeIndex,
    station: candidate.station,
    index: candidate.index,
    distance: candidate.distance,
  }
}

/**
 * 第二击：用起点和终点两个原始点在所有巷段中联合识别同一条可信巷道。
 * 两个点各自可靠匹配到同一巷段才成立；多巷段同样可信时按合距离判断歧义。
 * 失败详情用于提示重选或分段测量，不改动调用方手中的起点。
 */
export function matchVolumeEnd(
  startPoint: LocalPoint,
  endPoint: LocalPoint,
  routes: readonly VolumeRoute[],
): VolumeEndResult {
  if (routes.length === 0) return { ok: false, hint: '当前点云没有可用的有效断面，请重试' }
  const startCandidates = volumeRouteCandidates(startPoint, routes)
  const endCandidates = volumeRouteCandidates(endPoint, routes)
  const credibleStart = startCandidates.filter((item) => item.credible)
  const credibleEnd = endCandidates.filter((item) => item.credible)
  if (credibleStart.length === 0 || credibleEnd.length === 0) {
    if (credibleStart.length === 0 && credibleEnd.length === 0) {
      return { ok: false, hint: '两点都离有效断面过远或位于缺测区域，请重选起终点' }
    }
    if (credibleStart.length === 0) return { ok: false, hint: '起点附近没有可信的有效断面，请重选起点' }
    return { ok: false, hint: '终点离有效断面过远或位于缺测区域，请重选终点' }
  }

  // 每一端只保留与“该端自己的最近可信候选”足够接近的巷段候选。
  // 这样一端明确落在另一条巷道时，不会因为宽阈值里还包含当前巷道而被错误强行连通；
  // 同时交叉口处两端距离相近的候选都保留，可继续由另一端决定巷段。
  const startBest = credibleStart[0]!.distance
  const endBest = credibleEnd[0]!.distance
  const startRoutes = new Map(
    credibleStart
      .filter((item) => item.distance - startBest <= VOLUME_ROUTE_CANDIDATE_MARGIN)
      .map((item) => [item.routeIndex, item]),
  )
  const endRoutes = new Map(
    credibleEnd
      .filter((item) => item.distance - endBest <= VOLUME_ROUTE_CANDIDATE_MARGIN)
      .map((item) => [item.routeIndex, item]),
  )
  const common: Array<{ first: VolumeRouteCandidate; second: VolumeRouteCandidate; score: number }> = []
  for (const first of startRoutes.values()) {
    const second = endRoutes.get(first.routeIndex)
    if (second) common.push({ first, second, score: first.distance + second.distance })
  }
  if (common.length === 0) {
    return { ok: false, hint: '两点不在同一条可信巷道，请重选或分段测量' }
  }

  common.sort((a, b) => a.score - b.score || a.first.routeIndex - b.first.routeIndex)
  const best = common[0]!
  if (common.length > 1) {
    const next = common[1]!
    const margin = Math.max(VOLUME_ROUTE_AMBIGUITY_MARGIN, best.score * 0.25)
    if (next.score - best.score <= margin) {
      return { ok: false, hint: '两点附近有多条可信巷道，无法判断所属巷道，请重选起终点或分段测量' }
    }
  }
  if (best.first.station.s === best.second.station.s) {
    return { ok: false, hint: `两次点到同一断面（${best.first.station.s} m），请选择另一个断面` }
  }
  const startS = best.first.station.s
  const endS = best.second.station.s
  return {
    ok: true,
    routeIndex: best.first.routeIndex,
    first: {
      station: best.first.station,
      index: best.first.index,
      distance: best.first.distance,
      limit: best.first.limit,
    },
    second: {
      station: best.second.station,
      index: best.second.index,
      distance: best.second.distance,
      limit: best.second.limit,
    },
    range: [Math.min(startS, endS), Math.max(startS, endS)],
  }
}

/**
 * 手动下拉只设置了一个起点（volumeOrigin 为空）时，在当前巷段内选终点。
 * 返回最接近且可信的有效断面；失败由调用方给提示并保持起点。
 */
export function matchVolumeEndpoint(
  point: LocalPoint,
  stations: readonly Station[],
): VolumeStationMatch | null {
  const match = nearestVolumeStation(point, stations)
  return match && match.distance <= match.limit ? match : null
}

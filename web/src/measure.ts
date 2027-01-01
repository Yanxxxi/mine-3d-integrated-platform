/** 点云量测用的局部坐标 [东, 北, 高]，单位米。 */
export type LocalPoint = [number, number, number]

export interface PointMeasurement {
  /** 空间直线距离 */
  spatial: number
  /** 水平投影距离 */
  horizontal: number
  /** 点2高程 − 点1高程，带符号 */
  vertical: number
  /** 高差 ÷ 水平距离 × 100%，带符号；水平距离为 0 时为 null */
  grade: number | null
  /** 高差相对水平面的倾角，度，带符号；水平距离为 0 时为 null */
  angle: number | null
}

/** 点云工程量测模式：两点距离、闭合面积、采方体积。 */
export type MeasureMode = 'distance' | 'area' | 'volume'

/** 多点选区最多保留的边界点数。 */
export const MAX_REGION_PICKS = 64

const HORIZONTAL_EPSILON = 1e-9

export function measurePoints(first: LocalPoint, second: LocalPoint): PointMeasurement {
  const east = second[0] - first[0]
  const north = second[1] - first[1]
  const vertical = second[2] - first[2]
  const horizontal = Math.hypot(east, north)
  const level = horizontal > HORIZONTAL_EPSILON
  return {
    spatial: Math.hypot(horizontal, vertical),
    horizontal,
    vertical,
    grade: level ? (vertical / horizontal) * 100 : null,
    angle: level ? (Math.atan2(vertical, horizontal) * 180) / Math.PI : null,
  }
}

export interface MeasureState {
  measure: boolean
  picks: LocalPoint[]
  pickHint: string
  measureMode?: MeasureMode
  measureLabel?: string
  /** 体积模式当前巷段的断面里程区间：[] 未选、[s] 等待终点、[start,end] 有效闭区间。 */
  volumeRange?: number[]
  /** 场景在体积模式拾取的首个原始点；仅用于自动识别巷段，手动调整或重选时清空。 */
  volumeOrigin?: LocalPoint | null
}

/** 可手动选择分析巷段的共享状态，Cloud 与量测组件均满足该结构。 */
export interface AnalysisRouteState extends MeasureState {
  route: number
  routeFocus: number
  clip: boolean
}

/** 开始一轮量测：默认从距离模式、空选区开始。 */
export function beginMeasure(state: MeasureState): void {
  state.measure = true
  state.measureMode = 'distance'
  state.picks = []
  state.pickHint = '在场景中点击原始点云，拾取点 1'
  state.measureLabel = ''
  state.volumeRange = []
  state.volumeOrigin = null
}

/** 切换量测模式时清空边界点、提示和旧标签，保留当前是否处于量测状态。 */
export function switchMeasureMode(state: MeasureState, mode: MeasureMode): void {
  state.measureMode = mode
  state.picks = []
  state.pickHint = ''
  state.measureLabel = ''
  state.volumeRange = []
  state.volumeOrigin = null
}

/** 撤销最后一个边界点；没有点时返回 false。 */
export function undoMeasurePick(state: MeasureState): boolean {
  if (!state.picks.length) return false
  state.picks = state.picks.slice(0, -1)
  state.pickHint = ''
  state.measureLabel = ''
  state.volumeOrigin = null
  return true
}

/** 重测：保留当前模式和量测状态，清空已有点、提示和旧标签。 */
export function clearMeasurePicks(state: MeasureState): void {
  state.picks = []
  state.pickHint = ''
  state.measureLabel = ''
  state.volumeOrigin = null
}

/** 结束量测并清理已拾取的点、提示、标签与模式。 */
export function stopMeasure(state: MeasureState): void {
  state.measure = false
  state.picks = []
  state.pickHint = ''
  state.measureMode = 'distance'
  state.measureLabel = ''
  state.volumeRange = []
  state.volumeOrigin = null
}

function hasStation(stations: readonly { s: number }[], mileage: number): boolean {
  return Number.isFinite(mileage) && stations.some(station => station.s === mileage)
}

/** 当前巷段首站到末站的完整里程区间；不能形成有效区间时返回 []。 */
export function wholeVolumeRange(stations: readonly { s: number }[]): number[] {
  const first = stations[0]?.s
  const last = stations[stations.length - 1]?.s
  if (typeof first !== 'number' || typeof last !== 'number') return []
  if (!Number.isFinite(first) || !Number.isFinite(last) || first >= last) return []
  return [first, last]
}

/** 两端均为当前巷段断面里程，且起点早于终点的有效闭区间。 */
export function isValidVolumeRange(
  range: readonly number[] | undefined,
  stations: readonly { s: number }[],
): range is [number, number] {
  if (!Array.isArray(range) || range.length !== 2) return false
  const start = range[0]
  const end = range[1]
  if (typeof start !== 'number' || typeof end !== 'number') return false
  return start < end && hasStation(stations, start) && hasStation(stations, end)
}

export function isWholeVolumeRange(
  range: readonly number[] | undefined,
  stations: readonly { s: number }[],
): boolean {
  const whole = wholeVolumeRange(stations)
  return whole.length === 2 && Array.isArray(range)
    && range.length === 2 && range[0] === whole[0] && range[1] === whole[1]
}

/** 在面板调整起点里程：保留更晚的终点，否则从新起点重新等待终点。 */
export function chooseVolumeStart(
  state: MeasureState,
  stations: readonly { s: number }[],
  mileage: number,
): void {
  if (!hasStation(stations, mileage)) return
  const range = state.volumeRange ?? []
  const end = range[1]
  state.volumeRange = range.length === 2 && typeof end === 'number'
    && hasStation(stations, end) && mileage < end
    ? [mileage, end]
    : [mileage]
  state.volumeOrigin = null
  state.pickHint = ''
  state.measureLabel = ''
}

/** 在面板调整终点里程：晚于起点才形成闭区间，否则仍等待终点。 */
export function chooseVolumeEnd(
  state: MeasureState,
  stations: readonly { s: number }[],
  mileage: number,
): void {
  const start = state.volumeRange?.[0]
  if (typeof start !== 'number' || !hasStation(stations, start) || !hasStation(stations, mileage)) return
  state.volumeRange = start < mileage ? [start, mileage] : [start]
  state.volumeOrigin = null
  state.pickHint = ''
  state.measureLabel = ''
}

/** 一键恢复当前巷段整段，并清除旧提示与旧标签。 */
export function resetVolumeRange(state: MeasureState, stations: readonly { s: number }[]): void {
  state.volumeRange = wholeVolumeRange(stations)
  state.volumeOrigin = null
  state.pickHint = ''
  state.measureLabel = ''
}

/** 体积模式“重选”：回到自动识别状态，不清除当前巷段。 */
export function clearVolumeSelection(state: MeasureState): void {
  state.volumeRange = []
  state.volumeOrigin = null
  state.pickHint = ''
  state.measureLabel = ''
}

/**
 * 手动选择分析巷段：关闭剖切并请求场景定位整巷。
 * 体积模式同步整段统计该巷段；自动识别只改 route，不走此处理。
 */
export function selectAnalysisRoute(
  state: AnalysisRouteState,
  routes: readonly { stations: readonly { s: number }[] }[],
  routeIndex: number,
): boolean {
  const route = routes[routeIndex]
  if (!Number.isInteger(routeIndex) || routeIndex < 0 || !route) return false
  state.clip = false
  state.route = routeIndex
  state.routeFocus += 1
  state.volumeOrigin = null
  if (state.measure && state.measureMode === 'volume') {
    state.volumeRange = wholeVolumeRange(route.stations)
    state.pickHint = ''
    state.measureLabel = ''
  }
  return true
}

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
}

/** 结束量测并清理已拾取的点与提示。 */
export function stopMeasure(state: MeasureState): void {
  state.measure = false
  state.picks = []
  state.pickHint = ''
}

import type { LocalPoint } from './measure.ts'

export interface RegionMeasure {
  /** 空间多边形矢量面积（平移后 Newell 矢量的模长的一半），平方米。 */
  area: number
  /** 水平投影面积，平方米。 */
  horizontal: number
  /** 闭合空间多边形周长，米。 */
  perimeter: number
}

const RELATIVE_EPSILON = 1e-12
const DEGENERATE_REGION_ERROR = '量测多边形退化或自交（共线、重复点或面积为零）'

function orientation(ax: number, ay: number, bx: number, by: number, cx: number, cy: number): number {
  return (bx - ax) * (cy - ay) - (by - ay) * (cx - ax)
}

function pointOnSegment(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  px: number,
  py: number,
  coordinateTolerance: number,
  areaTolerance: number,
): boolean {
  if (
    px < Math.min(ax, bx) - coordinateTolerance
    || px > Math.max(ax, bx) + coordinateTolerance
    || py < Math.min(ay, by) - coordinateTolerance
    || py > Math.max(ay, by) + coordinateTolerance
  ) return false
  return Math.abs(orientation(ax, ay, bx, by, px, py)) <= areaTolerance
}

function segmentsIntersect(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
  dx: number,
  dy: number,
  coordinateTolerance: number,
  areaTolerance: number,
): boolean {
  const o1 = orientation(ax, ay, bx, by, cx, cy)
  const o2 = orientation(ax, ay, bx, by, dx, dy)
  const o3 = orientation(cx, cy, dx, dy, ax, ay)
  const o4 = orientation(cx, cy, dx, dy, bx, by)
  if (
    ((o1 > areaTolerance && o2 < -areaTolerance) || (o1 < -areaTolerance && o2 > areaTolerance))
    && ((o3 > areaTolerance && o4 < -areaTolerance) || (o3 < -areaTolerance && o4 > areaTolerance))
  ) return true
  if (Math.abs(o1) <= areaTolerance && pointOnSegment(ax, ay, bx, by, cx, cy, coordinateTolerance, areaTolerance)) {
    return true
  }
  if (Math.abs(o2) <= areaTolerance && pointOnSegment(ax, ay, bx, by, dx, dy, coordinateTolerance, areaTolerance)) {
    return true
  }
  if (Math.abs(o3) <= areaTolerance && pointOnSegment(cx, cy, dx, dy, ax, ay, coordinateTolerance, areaTolerance)) {
    return true
  }
  if (Math.abs(o4) <= areaTolerance && pointOnSegment(cx, cy, dx, dy, bx, by, coordinateTolerance, areaTolerance)) {
    return true
  }
  return false
}

function hasSelfIntersection(
  u: Float64Array,
  v: Float64Array,
  coordinateTolerance: number,
  areaTolerance: number,
): boolean {
  const count = u.length
  // 相邻边共享端点，常规线段求交会误报。这里单独排除“原路折返”的共线尖刺。
  for (let i = 0; i < count; i += 1) {
    const previous = (i + count - 1) % count
    const next = (i + 1) % count
    const ax = u[previous]!
    const ay = v[previous]!
    const bx = u[i]!
    const by = v[i]!
    const cx = u[next]!
    const cy = v[next]!
    const turn = orientation(ax, ay, bx, by, cx, cy)
    if (Math.abs(turn) <= areaTolerance) {
      const incomingX = bx - ax
      const incomingY = by - ay
      const outgoingX = cx - bx
      const outgoingY = cy - by
      if (incomingX * outgoingX + incomingY * outgoingY < 0) return true
    }
  }
  for (let i = 0; i < count; i += 1) {
    const iNext = (i + 1) % count
    for (let j = i + 1; j < count; j += 1) {
      if (j === iNext || (i === 0 && j === count - 1)) continue
      const jNext = (j + 1) % count
      if (
        segmentsIntersect(
          u[i]!,
          v[i]!,
          u[iNext]!,
          v[iNext]!,
          u[j]!,
          v[j]!,
          u[jNext]!,
          v[jNext]!,
          coordinateTolerance,
          areaTolerance,
        )
      ) return true
    }
  }
  return false
}

/**
 * 量测空间多边形。面积取平移后的 Newell 矢量模长的一半；主轴投影用于判定重复点与自交。
 * horizontalOnly 只改变有效性检查所用的投影（XY 水平面），不改变三个返回值。
 */
export function measureRegion(picks: readonly LocalPoint[], horizontalOnly = false): RegionMeasure {
  if (!Array.isArray(picks) || picks.length < 3) throw new Error('量测区域至少需要 3 个点')
  const count = picks.length
  const origin = picks[0]
  if (!Array.isArray(origin) || origin.length < 3) throw new Error('量测点格式无效')
  const originX = origin[0]
  const originY = origin[1]
  const originZ = origin[2]
  if (typeof originX !== 'number' || typeof originY !== 'number' || typeof originZ !== 'number') {
    throw new Error('量测点包含非有限值')
  }
  if (!Number.isFinite(originX) || !Number.isFinite(originY) || !Number.isFinite(originZ)) {
    throw new Error('量测点包含非有限值')
  }

  const qx = new Float64Array(count)
  const qy = new Float64Array(count)
  const qz = new Float64Array(count)
  let scale = 0
  for (let i = 0; i < count; i += 1) {
    const point = picks[i]
    if (!Array.isArray(point) || point.length < 3) throw new Error('量测点格式无效')
    const x = point[0]
    const y = point[1]
    const z = point[2]
    if (typeof x !== 'number' || typeof y !== 'number' || typeof z !== 'number') {
      throw new Error('量测点包含非有限值')
    }
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
      throw new Error('量测点包含非有限值')
    }
    const dx = x - originX
    const dy = y - originY
    const dz = z - originZ
    if (!Number.isFinite(dx) || !Number.isFinite(dy) || !Number.isFinite(dz)) {
      throw new Error('量测点坐标范围过大，无法计算')
    }
    qx[i] = dx
    qy[i] = dy
    qz[i] = dz
    scale = Math.max(scale, Math.abs(dx), Math.abs(dy), Math.abs(dz))
  }
  if (!(scale > 0)) throw new Error(DEGENERATE_REGION_ERROR)
  const scaleSquared = scale * scale
  if (!Number.isFinite(scaleSquared)) throw new Error('量测点坐标范围过大，无法计算')
  const coordinateTolerance = scale * RELATIVE_EPSILON
  const areaTolerance = scaleSquared * RELATIVE_EPSILON

  // 平移消去大坐标后累加 Newell 矢量 N = Σ(q_i × q_{i+1})，面积为 |N| / 2。
  let nx = 0
  let ny = 0
  let nz = 0
  let perimeter = 0
  for (let i = 0; i < count; i += 1) {
    const next = (i + 1) % count
    const ax = qx[i]!
    const ay = qy[i]!
    const az = qz[i]!
    const bx = qx[next]!
    const by = qy[next]!
    const bz = qz[next]!
    nx += ay * bz - az * by
    ny += az * bx - ax * bz
    nz += ax * by - ay * bx
    perimeter += Math.hypot(bx - ax, by - ay, bz - az)
  }
  const vectorLength = Math.hypot(nx, ny, nz)
  if (!Number.isFinite(vectorLength) || !Number.isFinite(perimeter)) {
    throw new Error('量测点坐标范围过大，无法计算')
  }
  const area = vectorLength / 2
  const horizontal = Math.abs(nz) / 2
  if (!(area > areaTolerance)) throw new Error(DEGENERATE_REGION_ERROR)

  let dropAxis: 0 | 1 | 2
  if (horizontalOnly) {
    if (!(horizontal > areaTolerance)) {
      throw new Error('量测多边形在水平面退化（水平投影面积为零）')
    }
    dropAxis = 2
  } else {
    const absoluteX = Math.abs(nx)
    const absoluteY = Math.abs(ny)
    const absoluteZ = Math.abs(nz)
    if (absoluteX >= absoluteY && absoluteX >= absoluteZ) dropAxis = 0
    else if (absoluteY >= absoluteZ) dropAxis = 1
    else dropAxis = 2
  }
  // 舍去 Newell 法向绝对值最大的轴，得到主轴坐标投影；竖面会舍去水平法向轴。
  const u = dropAxis === 0 ? qy : dropAxis === 1 ? qz : qx
  const v = dropAxis === 0 ? qz : dropAxis === 1 ? qx : qy

  const duplicateToleranceSquared = coordinateTolerance * coordinateTolerance
  for (let i = 1; i < count; i += 1) {
    for (let j = 0; j < i; j += 1) {
      const du = u[i]! - u[j]!
      const dv = v[i]! - v[j]!
      if (du * du + dv * dv <= duplicateToleranceSquared) {
        throw new Error('量测多边形存在重复点')
      }
    }
  }
  if (hasSelfIntersection(u, v, coordinateTolerance, areaTolerance)) {
    throw new Error('量测多边形存在自交或边界重叠')
  }

  return { area, horizontal, perimeter }
}

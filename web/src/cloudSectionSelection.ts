import type { SectionPick } from './cloud'
import type { LocalPoint } from './measure'

export interface SectionToolState {
  selectingSection: boolean
  sectionPick: SectionPick | null
  sectionHint: string
}

export interface SectionProjectionRow {
  center: readonly number[] | null
  right: readonly number[]
}

/** 关闭选择断面工具：清掉点坐标、提示和点标记，保留最后选中的巷段与断面。 */
export function stopSectionSelection(state: SectionToolState): void {
  state.selectingSection = false
  state.sectionPick = null
  state.sectionHint = ''
}

/** 只清掉过期的原始点与提示；选择断面工具保持开启，便于连续点选。 */
export function clearSectionSelection(state: Pick<SectionToolState, 'sectionPick' | 'sectionHint'>): void {
  state.sectionPick = null
  state.sectionHint = ''
}

/**
 * 原始点在断面上的投影坐标 [横向, 高差]：水平分量点积断面右方向，竖向取高差。
 * 仅用于剖面标注，不改变原始点、断面轮廓、真实散点或任何计量。
 */
export function projectSectionPoint(row: SectionProjectionRow, point: LocalPoint): [number, number] | null {
  if (!row.center || row.center.length < 3 || row.right.length < 2) return null
  if (!Array.isArray(point) || point.length < 3) return null
  const centerEast = row.center[0]
  const centerNorth = row.center[1]
  const centerHeight = row.center[2]
  const rightEast = row.right[0]
  const rightNorth = row.right[1]
  const east = point[0]
  const north = point[1]
  const height = point[2]
  if (
    typeof centerEast !== 'number' || typeof centerNorth !== 'number' || typeof centerHeight !== 'number'
    || typeof rightEast !== 'number' || typeof rightNorth !== 'number'
    || typeof east !== 'number' || typeof north !== 'number' || typeof height !== 'number'
  ) return null
  const lateral = (east - centerEast) * rightEast + (north - centerNorth) * rightNorth
  const vertical = height - centerHeight
  if (!Number.isFinite(lateral) || !Number.isFinite(vertical)) return null
  return [lateral, vertical]
}

import * as THREE from 'three'
import type { Station } from './cloud.ts'
import { toWorld } from './topics.ts'
import { stationRing } from './cloudScene.ts'

export interface RouteFocusFrame {
  box: THREE.Box3
  /** 从目标指向相机的观察方向（单位向量），横向俯视约 60°。 */
  direction: THREE.Vector3
}

/** 侧向观察时相机相对水平面的仰角斜率（tan 60°）。 */
const ROUTE_VIEW_SLOPE = Math.tan(Math.PI / 3)

/**
 * 用当前巷段全部有效断面的中心与真实轮廓求整巷取景框：
 * 水平横向（垂直于巷道主方向）并俯视约 60°，配合现有 applyCameraFocus 按窗口比例求距离。
 * 只读取有效断面，不修改传入数据或相机。
 */
export function computeRouteFocusFrame(
  stations: readonly Station[],
  cameraPosition?: THREE.Vector3,
): RouteFocusFrame | null {
  const box = new THREE.Box3()
  const centers: THREE.Vector3[] = []
  for (const row of stations) {
    if (!row.valid || !row.center) continue
    const center = toWorld(row.center)
    centers.push(center)
    box.expandByPoint(center)
    if (row.outline.length >= 3) {
      for (const point of stationRing(row)) box.expandByPoint(point)
    }
  }
  if (centers.length === 0 || box.isEmpty()) return null

  // 用有效断面中心在水平面的主方向作为巷道轴；取与它垂直的水平向量作为横向观察方向。
  let px = 0.82
  let pz = 0.57
  if (centers.length >= 2) {
    let meanX = 0
    let meanZ = 0
    for (const center of centers) {
      meanX += center.x
      meanZ += center.z
    }
    meanX /= centers.length
    meanZ /= centers.length
    let xx = 0
    let xz = 0
    let zz = 0
    for (const center of centers) {
      const dx = center.x - meanX
      const dz = center.z - meanZ
      xx += dx * dx
      xz += dx * dz
      zz += dz * dz
    }
    const angle = 0.5 * Math.atan2(2 * xz, xx - zz)
    const candidateX = -Math.sin(angle)
    const candidateZ = Math.cos(angle)
    if (Number.isFinite(candidateX) && Number.isFinite(candidateZ) && Math.hypot(candidateX, candidateZ) > 1e-6) {
      px = candidateX
      pz = candidateZ
    }
  }

  if (cameraPosition) {
    // 横向两侧都可行时，取离当前相机较近的一侧，避免无意义的绕轴大角度切换。
    const center = box.getCenter(new THREE.Vector3())
    if ((cameraPosition.x - center.x) * px + (cameraPosition.z - center.z) * pz < 0) {
      px = -px
      pz = -pz
    }
  }

  return {
    box,
    direction: new THREE.Vector3(px, ROUTE_VIEW_SLOPE, pz).normalize(),
  }
}

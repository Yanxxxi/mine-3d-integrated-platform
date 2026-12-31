import * as THREE from 'three'
import type { Position } from './topics.ts'

const POINT_STRIDE = 4
const CLIP_EPSILON = 1e-5

export interface CloudPickOptions {
  /** /api/cloud/points 的 16 字节点记录：float32 局部 [东, 北, 高]，随后 RGBA8。 */
  buffer: ArrayBuffer
  count: number
  camera: THREE.PerspectiveCamera
  /** 画布 CSS 像素尺寸与鼠标在画布内的 CSS 像素坐标。 */
  width: number
  height: number
  x: number
  y: number
  /** 屏幕吸附半径，CSS 像素。 */
  radius?: number
  /** 原始点的渲染直径，与 PointsMaterial.size 相同，单位 CSS 像素。 */
  pointSize?: number
  /** 渲染器像素比（renderer.getPixelRatio()），用于把设备像素点径换算回 CSS 像素覆盖范围。 */
  pixelRatio?: number
  /** 与渲染时一致的裁剪平面（世界坐标，distanceToPoint >= 0 一侧可见）。 */
  clippingPlanes?: readonly THREE.Plane[]
  /** 已按当前显隐筛选好的实心遮挡物；透明、剖面线、量测标记等不应传入。 */
  occluders?: readonly THREE.Object3D[]
  raycaster?: THREE.Raycaster
}

export interface ScreenCandidate {
  index: number
  distanceSq: number
  depth: number
  screenX: number
  screenY: number
}

/**
 * 渲染点覆盖范围的半宽（CSS 像素）。Three.js 的 PointsMaterial.size 以 CSS 像素计，
 * 上传 GPU 时乘以 pixelRatio 成为 gl_PointSize（设备像素），且最小为 1 设备像素。
 * 先按设备像素求覆盖直径，再除以 pixelRatio 回到 CSS 像素，避免高 DPI 下吸附范围偏移。
 */
export function pointCoverageHalfSize(pointSize = 1.65, pixelRatio = 1): number {
  const ratio = Number.isFinite(pixelRatio) && pixelRatio > 0 ? pixelRatio : 1
  const size = Number.isFinite(pointSize) && pointSize > 0 ? pointSize : 1.65
  const deviceDiameter = Math.max(1, size * ratio)
  return deviceDiameter / ratio / 2
}

/**
 * 读取某个原始点的精确局部坐标 [东, 北, 高]（米）。
 * 直接从 Float32 缓冲区取值，避免经世界坐标往返导致末位变化。
 */
export function pointLocalCoordinates(buffer: ArrayBuffer, index: number): Position {
  const count = Math.floor(buffer.byteLength / 16)
  if (!Number.isInteger(index) || index < 0 || index >= count) throw new RangeError('点索引超出点云范围')
  const coords = new Float32Array(buffer, 0, count * POINT_STRIDE)
  const offset = index * POINT_STRIDE
  return [coords[offset]!, coords[offset + 1]!, coords[offset + 2]!]
}

/**
 * 仅遍历一次原始点，找出当前相机下、裁剪后且屏幕半径内的候选点。
 * 只在点击时调用，不在渲染帧里遍历。
 */
export function collectScreenCandidates(
  buffer: ArrayBuffer,
  count: number,
  camera: THREE.PerspectiveCamera,
  width: number,
  height: number,
  x: number,
  y: number,
  radius: number,
  clippingPlanes: readonly THREE.Plane[] = [],
): ScreenCandidate[] {
  if (count <= 0 || width <= 0 || height <= 0) return []
  const total = Math.floor(buffer.byteLength / 16)
  const maxCount = Math.min(count, total)
  if (maxCount <= 0) return []
  const coords = new Float32Array(buffer, 0, maxCount * POINT_STRIDE)

  camera.updateMatrixWorld()
  camera.matrixWorldInverse.copy(camera.matrixWorld).invert()
  const matrix = new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
  const e = matrix.elements
  const clip: number[] = []
  for (const plane of clippingPlanes) {
    // 世界平面 n.x*x + n.y*y + n.z*z + d，代入 Three 世界坐标 (e, h, -n)。
    clip.push(plane.normal.x, -plane.normal.z, plane.normal.y, plane.constant)
  }
  const radiusSq = radius * radius
  const candidates: ScreenCandidate[] = []
  for (let index = 0; index < maxCount; index += 1) {
    const offset = index * POINT_STRIDE
    const east = coords[offset]!
    const north = coords[offset + 1]!
    const localHeight = coords[offset + 2]!
    let clipped = false
    for (let k = 0; k < clip.length; k += 4) {
      if (clip[k]! * east + clip[k + 1]! * north + clip[k + 2]! * localHeight + clip[k + 3]! < -CLIP_EPSILON) {
        clipped = true
        break
      }
    }
    if (clipped) continue
    const worldX = east
    const worldY = localHeight
    const worldZ = -north
    const w = e[3]! * worldX + e[7]! * worldY + e[11]! * worldZ + e[15]!
    if (!(w > 1e-6)) continue
    const clipX = e[0]! * worldX + e[4]! * worldY + e[8]! * worldZ + e[12]!
    const clipY = e[1]! * worldX + e[5]! * worldY + e[9]! * worldZ + e[13]!
    const ndcX = clipX / w
    const ndcY = clipY / w
    const clipZ = e[2]! * worldX + e[6]! * worldY + e[10]! * worldZ + e[14]!
    // 完整视锥判定：近/远裁剪面之外或左右上下视口之外的点没有被渲染，不能吸附也不能遮挡。
    if (clipZ < -w || clipZ > w) continue
    if (ndcX < -1 || ndcX > 1 || ndcY < -1 || ndcY > 1) continue
    const screenX = (ndcX * 0.5 + 0.5) * width
    const screenY = (0.5 - ndcY * 0.5) * height
    const dx = screenX - x
    const dy = screenY - y
    const distanceSq = dx * dx + dy * dy
    if (distanceSq > radiusSq) continue
    candidates.push({ index, distanceSq, depth: w, screenX, screenY })
  }
  candidates.sort((a, b) => a.distanceSq - b.distanceSq || a.depth - b.depth)
  return candidates
}

/**
 * 点击像素上的点云前层：点精灵是边长 = 渲染点径的正方形，覆盖鼠标像素的点中视深
 * 最小的一层就是该像素真正渲染出的前壁。返回候选数组索引，保持候选的屏幕距离顺序。
 */
export function pointerFrontLayer(
  candidates: readonly ScreenCandidate[],
  pointerX: number,
  pointerY: number,
  pointSize = 1.65,
  pixelRatio = 1,
): number[] {
  const half = pointCoverageHalfSize(pointSize, pixelRatio)
  const coversPointer = (candidate: ScreenCandidate): boolean =>
    Math.abs(candidate.screenX - pointerX) <= half + 1e-6 &&
    Math.abs(candidate.screenY - pointerY) <= half + 1e-6
  let frontDepth = Number.POSITIVE_INFINITY
  for (const candidate of candidates) {
    if (coversPointer(candidate) && candidate.depth < frontDepth) frontDepth = candidate.depth
  }
  if (frontDepth === Number.POSITIVE_INFINITY) return []
  const depthTolerance = Math.max(1e-7, frontDepth * 1e-6)
  const front: number[] = []
  for (let index = 0; index < candidates.length; index += 1) {
    const candidate = candidates[index]!
    if (coversPointer(candidate) && candidate.depth <= frontDepth + depthTolerance) front.push(index)
  }
  return front
}

/**
 * 在当前可见的原始 LAS 点中，吸附离鼠标最近的点。返回点索引；未命中返回 null。
 * - 透视：按投影后的 CSS 像素距离挑选，同距取更近的点；
 * - 点云自身遮挡：按渲染点径的正方形像素覆盖判断，同像素前层点优先于更远的点；
 * - 剖切：按与渲染相同的裁剪平面过滤；
 * - 遮挡：候选被不透明场景物体挡住时不返回，继续寻找下一个候选；
 * - 性能：只在点击时扫描一次 Float32 点缓冲区，不为每个点建 Raycaster 或对象。
 */
export function pickCloudPoint(options: CloudPickOptions): number | null {
  const {
    buffer, count, camera, width, height, x, y,
    radius = 14, pointSize = 1.65, pixelRatio = 1, clippingPlanes = [], occluders = [],
  } = options
  const candidates = collectScreenCandidates(
    buffer, count, camera, width, height, x, y, radius, clippingPlanes,
  )
  if (candidates.length === 0) return null
  const front = pointerFrontLayer(candidates, x, y, pointSize, pixelRatio)
  let fallback: number[] | null = null
  const getFallback = (): number[] => {
    if (fallback) return fallback
    const frontSet = new Set(front)
    fallback = candidates.map((_, index) => index).filter((index) => !frontSet.has(index))
    return fallback
  }
  if (occluders.length === 0) {
    // 同像素前层优先；鼠标没有落在任何点精灵内时退回按屏幕距离吸附最近点。
    const lead = front[0]
    if (lead !== undefined) return candidates[lead]!.index
    return candidates[0]!.index
  }

  const raycaster = options.raycaster ?? new THREE.Raycaster()
  const ndc = new THREE.Vector2((x / width) * 2 - 1, -(y / height) * 2 + 1)
  raycaster.setFromCamera(ndc, camera)
  const pointerHits = raycaster.intersectObjects(occluders as THREE.Object3D[], false)
  const pointerHit = pointerHits[0]
  const forward = camera.getWorldDirection(new THREE.Vector3())
  const depthAtPointer = pointerHit
    ? pointerHit.distance * Math.max(0, raycaster.ray.direction.dot(forward))
    : Number.POSITIVE_INFINITY
  const cameraPosition = camera.getWorldPosition(new THREE.Vector3())
  const world = new THREE.Vector3()
  const direction = new THREE.Vector3()
  const coords = new Float32Array(buffer, 0, Math.min(count, Math.floor(buffer.byteLength / 16)) * POINT_STRIDE)
  const deferred: ScreenCandidate[] = []
  const deferredLimit = 16
  const isHiddenByRay = (candidate: ScreenCandidate): boolean => {
    const offset = candidate.index * POINT_STRIDE
    world.set(coords[offset]!, coords[offset + 2]!, -coords[offset + 1]!)
    direction.copy(world).sub(cameraPosition)
    const distance = direction.length()
    if (distance <= 1e-6) return false
    direction.multiplyScalar(1 / distance)
    raycaster.set(cameraPosition, direction)
    const hits = raycaster.intersectObjects(occluders as THREE.Object3D[], false)
    return hits.length > 0 && hits[0]!.distance < distance - 1e-4
  }
  // 前层点先精确检查外部遮挡；若它被实心物体挡住，再按屏幕距离寻找其他可见点。
  for (const index of front) {
    if (!isHiddenByRay(candidates[index]!)) return candidates[index]!.index
  }
  for (const index of getFallback()) {
    const candidate = candidates[index]!
    const tolerance = Math.max(1e-3, depthAtPointer * 1e-4)
    if (candidate.depth > depthAtPointer + tolerance) {
      if (deferred.length < deferredLimit) deferred.push(candidate)
      continue
    }
    if (!isHiddenByRay(candidate)) return candidate.index
  }
  // 鼠标射线命中的遮挡物边缘以外，仍可能有在吸附半径内、实际未被挡住的点。
  for (const candidate of deferred) {
    if (candidate.depth <= depthAtPointer + Math.max(1e-3, depthAtPointer * 1e-4)) continue
    if (!isHiddenByRay(candidate)) return candidate.index
  }
  return null
}

/** 两点三维直线距离（米），输入与输出都是局部 [东, 北, 高]。 */
export function pickDistance(a: Position, b: Position): number {
  return Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2])
}

/** 写回 cloud.picks 的第三个点：已有两个点时重新从新点开始。 */
export function appendPick(current: readonly Position[], picked: Position): Position[] {
  if (current.length >= 2) return [picked]
  return [...current.slice(0, 1), picked]
}

/** 便于纯函数测试：把局部点转换到 Three.js 坐标。 */
export function pickToWorld(point: Position, target = new THREE.Vector3()): THREE.Vector3 {
  return target.set(point[0], point[2], point[1] === 0 ? 0 : -point[1])
}

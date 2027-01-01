import * as THREE from 'three'
import { Line2 } from 'three/examples/jsm/lines/Line2.js'
import { LineGeometry } from 'three/examples/jsm/lines/LineGeometry.js'
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js'
import { toWorld, type Position } from './topics.ts'
import { pickDistance } from './cloudPick.ts'
import type { Station } from './cloud.ts'
import { stationLoftGeometry, stationRing } from './cloudScene.ts'

/** 量测端点标记的屏幕直径（CSS 像素），与相机缩放无关。 */
export const MEASURE_MARKER_PIXELS = 11
/** 多点面积量测单次可保留的最大点数，与量测面板约定一致。 */
export const MEASURE_PICK_LIMIT = 64
/** 巷段端部断面轮廓的屏幕线宽（CSS 像素），与相机距离无关。 */
export const VOLUME_RING_LINE_WIDTH = 2.5

export type MeasurementMode = 'distance' | 'area' | 'volume'

export interface MeasurementOptions {
  /** 缺省为两点距离，保持旧调用语义。 */
  mode?: MeasurementMode
  /** 面积模式下由面板维护的结果标签；空标签只保留轮廓，不填充也不显示标签。 */
  label?: string
}

export interface MeasurementSummary {
  distance: number
  text: string
  /** 标签锚点（Three.js 世界坐标）：距离为两点中点，多点为有效拾取点均值。 */
  midpoint: [number, number, number]
  mode: MeasurementMode
  count: number
  /** 多点模式达到 3 点后自动闭合。 */
  closed: boolean
}

export interface MeasurementOverlay {
  readonly object: THREE.Group
  /** 更新拾取点；distance 只用前 2 个点，area 最多用前 64 个点。volume 不使用这个拾取覆盖层。 */
  update(picks: readonly Position[], options?: MeasurementOptions): MeasurementSummary | null
  dispose(): void
}

function validPick(value: unknown): value is Position {
  return Array.isArray(value) && value.length === 3 && value.every((part) => typeof part === 'number' && Number.isFinite(part))
}

function negateZero(value: number): number {
  return value === 0 ? 0 : -value
}

/** 无 DOM 依赖的圆形端点贴图：深色描边 + 黄色圆点，用设备无关的 alpha 裁掉方角。 */
function createMarkerTexture(): THREE.DataTexture {
  const size = 64
  const data = new Uint8Array(size * size * 4)
  const center = (size - 1) / 2
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const dx = (x - center) / (size / 2)
      const dy = (y - center) / (size / 2)
      const radius = Math.hypot(dx, dy)
      let red = 0
      let green = 0
      let blue = 0
      let alpha = 0
      if (radius <= 0.94) {
        red = 24; green = 18; blue = 6; alpha = 255
      }
      if (radius <= 0.78) {
        red = 255; green = 209; blue = 102; alpha = 255
      }
      if (Math.hypot(dx + 0.2, dy + 0.24) <= 0.28) {
        red = 255; green = 243; blue = 196; alpha = 255
      }
      const offset = (y * size + x) * 4
      data[offset] = red
      data[offset + 1] = green
      data[offset + 2] = blue
      data[offset + 3] = alpha
    }
  }
  const texture = new THREE.DataTexture(data, size, size, THREE.RGBAFormat)
  texture.name = '量测端点圆形贴图'
  texture.colorSpace = THREE.SRGBColorSpace
  texture.magFilter = THREE.LinearFilter
  texture.minFilter = THREE.LinearFilter
  texture.generateMipmaps = false
  texture.needsUpdate = true
  return texture
}

/** 局部 [东, 北, 高] → Three.js 世界 [东, 高, -北]。 */
function worldX(point: Position): number {
  return point[0]
}
function worldY(point: Position): number {
  return point[2]
}
function worldZ(point: Position): number {
  return negateZero(point[1])
}

/**
 * 选择面积三角化用的二维投影坐标轴：沿多边形主法向投影，
 * Newell 法向绝对值最大的分量就是被丢弃的轴。
 */
function polygonAxes(points: readonly Position[]): [number, number] | null {
  let east = 0
  let north = 0
  let high = 0
  for (let i = 0; i < points.length; i += 1) {
    const p = points[i]!
    const q = points[(i + 1) % points.length]!
    east += (p[1] - q[1]) * (p[2] + q[2])
    north += (p[2] - q[2]) * (p[0] + q[0])
    high += (p[0] - q[0]) * (p[1] + q[1])
  }
  const ae = Math.abs(east)
  const an = Math.abs(north)
  const ah = Math.abs(high)
  if (!(ae + an + ah > 0)) return null
  if (ah >= ae && ah >= an) return [0, 1]
  if (an >= ae && an >= ah) return [0, 2]
  return [1, 2]
}

/**
 * 对 3D 点列在主法向投影面上做耳切三角化，返回引用原数组下标的三角形索引。
 * 连续重复点（以及首尾重复的闭合点）在投影后先剔除，轮廓本身不受影响。
 */
function triangulatePolygon(points: readonly Position[]): number[] | null {
  if (points.length < 3) return null
  const axes = polygonAxes(points)
  if (!axes) return null
  const [uAxis, vAxis] = axes
  const ring: Array<{ x: number; y: number; index: number }> = []
  for (let index = 0; index < points.length; index += 1) {
    const point = points[index]!
    const x = point[uAxis]!
    const y = point[vAxis]!
    const previous = ring[ring.length - 1]
    if (previous && previous.x === x && previous.y === y) continue
    ring.push({ x, y, index })
  }
  while (ring.length > 1) {
    const first = ring[0]!
    const last = ring[ring.length - 1]!
    if (first.x !== last.x || first.y !== last.y) break
    ring.pop()
  }
  if (ring.length < 3) return null
  const contour = ring.map((point) => new THREE.Vector2(point.x, point.y))
  let faces: number[][]
  try {
    faces = THREE.ShapeUtils.triangulateShape(contour, [])
  } catch {
    return null
  }
  const indices: number[] = []
  for (const face of faces) {
    const a = face[0]
    const b = face[1]
    const c = face[2]
    if (a === undefined || b === undefined || c === undefined) continue
    const pa = ring[a]!
    const pb = ring[b]!
    const pc = ring[c]!
    const cross = (pb.x - pa.x) * (pc.y - pa.y) - (pb.y - pa.y) * (pc.x - pa.x)
    if (cross === 0) continue
    indices.push(pa.index, pb.index, pc.index)
  }
  return indices.length >= 3 ? indices : null
}

/** 建立屏幕恒定直径的三维拾取标记、连线、区域填充与标签数据，不访问 DOM。 */
export function createMeasurementOverlay(): MeasurementOverlay {
  const object = new THREE.Group()
  object.name = '工程点云量测'

  // 端点：最多 64 个，固定 CSS 像素直径的圆形点精灵。
  const markerGeometry = new THREE.BufferGeometry()
  markerGeometry.setAttribute(
    'position',
    new THREE.Float32BufferAttribute(new Float32Array(MEASURE_PICK_LIMIT * 3), 3),
  )
  markerGeometry.setDrawRange(0, 0)
  const markerTexture = createMarkerTexture()
  const markerMaterial = new THREE.PointsMaterial({
    color: 0xffffff,
    size: MEASURE_MARKER_PIXELS,
    sizeAttenuation: false,
    map: markerTexture,
    transparent: true,
    alphaTest: 0.25,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  })
  markerMaterial.name = '量测点标记材质'
  const markers = new THREE.Points(markerGeometry, markerMaterial)
  markers.name = '量测点标记'
  markers.visible = false
  markers.frustumCulled = false
  markers.renderOrder = 125
  object.add(markers)

  // 连线：多点闭合时比点数多一个「回到首点」的顶点，所以上限是 64 + 1。
  const lineGeometry = new THREE.BufferGeometry()
  lineGeometry.setAttribute(
    'position',
    new THREE.Float32BufferAttribute(new Float32Array((MEASURE_PICK_LIMIT + 1) * 3), 3),
  )
  lineGeometry.setDrawRange(0, 0)
  const lineMaterial = new THREE.LineBasicMaterial({
    color: 0xffe39a,
    depthTest: false,
    depthWrite: false,
    transparent: true,
    opacity: 0.96,
    toneMapped: false,
  })
  lineMaterial.name = '量测连线材质'
  const line = new THREE.Line(lineGeometry, lineMaterial)
  line.name = '量测连线'
  line.visible = false
  line.frustumCulled = false
  // 连线晚于端点渲染，即使两点很近也保持连线可见；DOM 距离标签始终在画布上方。
  line.renderOrder = 126
  object.add(line)

  // 半透明区域填充：仅在多点模式有有效标签时显示，三角化索引引用同一批拾取点。
  const fillGeometry = new THREE.BufferGeometry()
  fillGeometry.setAttribute(
    'position',
    new THREE.Float32BufferAttribute(new Float32Array(MEASURE_PICK_LIMIT * 3), 3),
  )
  fillGeometry.setIndex(new THREE.BufferAttribute(new Uint16Array((MEASURE_PICK_LIMIT - 2) * 3), 1))
  fillGeometry.setDrawRange(0, 0)
  const fillMaterial = new THREE.MeshBasicMaterial({
    color: 0xffd166,
    transparent: true,
    opacity: 0.2,
    side: THREE.DoubleSide,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  })
  fillMaterial.name = '量测填充材质'
  const fill = new THREE.Mesh(fillGeometry, fillMaterial)
  fill.name = '量测填充'
  fill.visible = false
  fill.frustumCulled = false
  // 填充压在端点与轮廓之下，避免半透明面遮住用于纠错的连线。
  fill.renderOrder = 124
  object.add(fill)

  const markerPosition = markerGeometry.getAttribute('position') as THREE.BufferAttribute
  const linePosition = lineGeometry.getAttribute('position') as THREE.BufferAttribute
  const fillPosition = fillGeometry.getAttribute('position') as THREE.BufferAttribute
  const fillIndex = fillGeometry.getIndex()!

  let disposed = false

  const update = (
    picks: readonly Position[],
    options: MeasurementOptions = {},
  ): MeasurementSummary | null => {
    if (disposed) return null
    // 体积模式改用独立的巷段范围高亮，不再从多点选区的水平投影生成填充。
    if (options.mode === 'volume') {
      markerGeometry.setDrawRange(0, 0)
      markers.visible = false
      lineGeometry.setDrawRange(0, 0)
      line.visible = false
      fillGeometry.setDrawRange(0, 0)
      fill.visible = false
      return null
    }
    const mode: 'distance' | 'area' = options.mode === 'area' ? 'area' : 'distance'
    const limit = mode === 'distance' ? 2 : MEASURE_PICK_LIMIT
    const points: Position[] = []
    if (Array.isArray(picks)) {
      for (const pick of picks) {
        if (points.length >= limit) break
        if (validPick(pick)) points.push(pick)
      }
    }

    let eastSum = 0
    let northSum = 0
    let highSum = 0
    for (let index = 0; index < points.length; index += 1) {
      const point = points[index]!
      markerPosition.setXYZ(index, worldX(point), worldY(point), worldZ(point))
      fillPosition.setXYZ(index, worldX(point), worldY(point), worldZ(point))
      eastSum += point[0]
      northSum += point[1]
      highSum += point[2]
    }
    markerPosition.needsUpdate = true
    fillPosition.needsUpdate = true
    markerGeometry.setDrawRange(0, points.length)
    markers.visible = points.length > 0

    const count = points.length
    let lineCount = 0
    if (mode === 'distance') {
      if (count === 2) {
        linePosition.setXYZ(0, worldX(points[0]!), worldY(points[0]!), worldZ(points[0]!))
        linePosition.setXYZ(1, worldX(points[1]!), worldY(points[1]!), worldZ(points[1]!))
        lineCount = 2
      }
    } else if (count >= 2) {
      for (let index = 0; index < count; index += 1) {
        const point = points[index]!
        linePosition.setXYZ(index, worldX(point), worldY(point), worldZ(point))
      }
      lineCount = count
      // 三点起自动闭合：把首点接在末尾，轮廓仍只有 count 个独立端点。
      if (count >= 3) {
        const first = points[0]!
        linePosition.setXYZ(count, worldX(first), worldY(first), worldZ(first))
        lineCount += 1
      }
    }
    linePosition.needsUpdate = true
    lineGeometry.setDrawRange(0, lineCount)
    line.visible = lineCount >= 2

    const label = mode === 'distance' ? '' : typeof options.label === 'string' ? options.label : ''
    const hasLabel = label.trim().length > 0
    fill.visible = false
    fillGeometry.setDrawRange(0, 0)
    if (mode === 'area' && count >= 3 && hasLabel) {
      const triangles = triangulatePolygon(points)
      if (triangles) {
        const indices = fillIndex.array as Uint16Array
        indices.set(triangles)
        fillIndex.needsUpdate = true
        fillGeometry.setDrawRange(0, triangles.length)
        fill.visible = true
      }
    }

    if (mode === 'distance') {
      const first = points[0]
      const second = points[1]
      if (!first || !second) return null
      const distance = pickDistance(first, second)
      return {
        distance,
        text: `距离 ${distance.toFixed(3)} m`,
        midpoint: [
          (first[0] + second[0]) / 2,
          (first[2] + second[2]) / 2,
          negateZero((first[1] + second[1]) / 2),
        ],
        mode,
        count: 2,
        closed: false,
      }
    }
    if (count < 3 || !hasLabel) return null
    return {
      distance: 0,
      text: label,
      midpoint: [
        eastSum / count,
        highSum / count,
        negateZero(northSum / count),
      ],
      mode,
      count,
      closed: true,
    }
  }

  const dispose = (): void => {
    if (disposed) return
    disposed = true
    markerGeometry.dispose()
    markerMaterial.dispose()
    markerTexture.dispose()
    lineGeometry.dispose()
    lineMaterial.dispose()
    fillGeometry.dispose()
    fillMaterial.dispose()
    object.clear()
  }

  return { object, update, dispose }
}

/** 量测巷段范围高亮的标签与锚点；text 只来自页面维护的 measureLabel。 */
export interface VolumeRangeSummary {
  text: string
  /** 选段附近（最接近选段中部的真实有效断面中心）的 Three.js 世界坐标。 */
  midpoint: [number, number, number]
  /** 归一化后的断面里程闭区间。 */
  range: [number, number]
  /** 范围内被高亮的有效断面数。 */
  stations: number
}

export interface VolumeRangeOverlay {
  readonly object: THREE.Group
  /** 用当前巷段的真实断面高亮 volumeRange；label 为空时不返回标签摘要。 */
  update(stations: readonly Station[], range: readonly number[], label?: string): VolumeRangeSummary | null
  /** 画布 CSS 视口尺寸；Line2 的屏幕恒定线宽按该尺寸换算。 */
  setResolution(width: number, height: number): void
  dispose(): void
}

function ringOutlineGeometry(row: Station): LineGeometry | null {
  if (!row.center || row.outline.length < 3) return null
  const points = stationRing(row)
  if (points.length < 3) return null
  // LineGeometry 是折线：把首点再次写到最后，形成视觉上的闭环。
  const positions = new Float32Array((points.length + 1) * 3)
  for (let index = 0; index < points.length; index += 1) {
    const point = points[index]!
    positions[index * 3] = point.x
    positions[index * 3 + 1] = point.y
    positions[index * 3 + 2] = point.z
  }
  const first = points[0]!
  const end = points.length * 3
  positions[end] = first.x
  positions[end + 1] = first.y
  positions[end + 2] = first.z
  return new LineGeometry().setPositions(positions)
}

/**
 * 巷段体积量测高亮：沿当前巷段的真实有效断面画出半透明巷段与中心线，
 * 并用醒目的管状轮廓标出起止断面。无效/缺测断面断开，不桥接。
 */
export function createVolumeRangeOverlay(): VolumeRangeOverlay {
  const object = new THREE.Group()
  object.name = '工程量测巷段范围'

  const fillMaterial = new THREE.MeshBasicMaterial({
    color: 0xffd166,
    transparent: true,
    opacity: 0.18,
    side: THREE.DoubleSide,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  })
  fillMaterial.name = '量测巷段填充材质'
  const fill = new THREE.Mesh(new THREE.BufferGeometry(), fillMaterial)
  fill.name = '量测巷段填充'
  fill.frustumCulled = false
  fill.renderOrder = 122
  fill.visible = false

  const centerMaterial = new THREE.LineBasicMaterial({
    color: 0xffe39a,
    depthTest: false,
    depthWrite: false,
    transparent: true,
    opacity: 0.95,
    toneMapped: false,
  })
  centerMaterial.name = '量测巷段中心线材质'
  const centerline = new THREE.LineSegments(new THREE.BufferGeometry(), centerMaterial)
  centerline.name = '量测巷段中心线'
  centerline.frustumCulled = false
  centerline.renderOrder = 123
  centerline.visible = false

  const ringMaterial = new LineMaterial({
    color: 0xffd166,
    transparent: true,
    opacity: 0.98,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
    worldUnits: false,
    resolution: new THREE.Vector2(1, 1),
  }) as LineMaterial & { linewidth: number }
  ringMaterial.linewidth = VOLUME_RING_LINE_WIDTH
  ringMaterial.name = '量测断面轮廓材质'
  const startRing = new Line2(new LineGeometry(), ringMaterial)
  startRing.name = '量测起点断面'
  startRing.frustumCulled = false
  startRing.renderOrder = 126
  startRing.visible = false
  const endRing = new Line2(new LineGeometry(), ringMaterial)
  endRing.name = '量测终点断面'
  endRing.frustumCulled = false
  endRing.renderOrder = 126
  endRing.visible = false

  object.add(fill, centerline, startRing, endRing)

  let disposed = false

  const setGeometry = (
    target: THREE.Mesh | THREE.LineSegments,
    geometry: THREE.BufferGeometry | null,
  ): void => {
    target.geometry.dispose()
    target.geometry = geometry ?? new THREE.BufferGeometry()
    target.visible = geometry !== null
  }

  const update = (
    stations: readonly Station[],
    range: readonly number[],
    label = '',
  ): VolumeRangeSummary | null => {
    if (disposed) return null
    let fillGeometry: THREE.BufferGeometry | null = null
    let centerGeometry: THREE.BufferGeometry | null = null
    let startGeometry: THREE.BufferGeometry | null = null
    let endGeometry: THREE.BufferGeometry | null = null
    let summary: VolumeRangeSummary | null = null

    if (Array.isArray(stations) && stations.length > 0 && Array.isArray(range)) {
      const values = range.filter((value) => typeof value === 'number' && Number.isFinite(value))
      if (values.length > 0) {
        let lo = values[0]!
        let hi = values[0]!
        for (const value of values) {
          if (value < lo) lo = value
          if (value > hi) hi = value
        }
        const selected = stations.filter((row) => row.s >= lo && row.s <= hi)
        if (selected.length > 0) {
          if (selected.length > 1) {
            const candidate = stationLoftGeometry(selected)
            if ((candidate.getIndex()?.count ?? 0) > 0) fillGeometry = candidate
            else candidate.dispose()
          }

          // 中心线只连接相邻且都有效、有中心的断面；缺测处保持断开。
          const path: number[] = []
          for (let index = 1; index < selected.length; index += 1) {
            const previous = selected[index - 1]!
            const row = selected[index]!
            if (!previous.valid || !row.valid || !previous.center || !row.center) continue
            const from = toWorld(previous.center)
            const to = toWorld(row.center)
            path.push(from.x, from.y, from.z, to.x, to.y, to.z)
          }
          if (path.length > 0) {
            centerGeometry = new THREE.BufferGeometry()
            centerGeometry.setAttribute('position', new THREE.Float32BufferAttribute(path, 3))
          }

          const usable = (row: Station | undefined): row is Station =>
            !!row && row.valid && !!row.center && row.outline.length >= 3
          // 一个端点等待终点时只高亮这个有效断面；完整区间只高亮实际参与计量的首末有效断面，
          // 即至少与相邻有效断面组成一对的断面。孤立断面和零有效段不画假轮廓。
          const single = values.length === 1 || lo === hi
          const ringRows = single
            ? selected.filter(usable)
            : selected.filter((row, index) => (
              usable(row) && (usable(selected[index - 1]) || usable(selected[index + 1]))
            ))
          if (ringRows.length > 0) {
            const first = ringRows[0]!
            startGeometry = ringOutlineGeometry(first)
            const last = ringRows[ringRows.length - 1]!
            if (last !== first) endGeometry = ringOutlineGeometry(last)

            const text = typeof label === 'string' ? label : ''
            if (text.trim().length > 0) {
              const middle = (lo + hi) / 2
              let anchorRow = first
              let anchorDistance = Math.abs(first.s - middle)
              for (const row of ringRows) {
                const distance = Math.abs(row.s - middle)
                if (distance < anchorDistance) {
                  anchorDistance = distance
                  anchorRow = row
                }
              }
              if (anchorRow.center) {
                const anchor = toWorld(anchorRow.center)
                summary = {
                  text,
                  midpoint: [anchor.x, anchor.y, anchor.z],
                  range: [lo, hi],
                  stations: ringRows.length,
                }
              }
            }
          }
        }
      }
    }

    setGeometry(fill, fillGeometry)
    setGeometry(centerline, centerGeometry)
    setGeometry(startRing, startGeometry)
    setGeometry(endRing, endGeometry)
    return summary
  }

  const setResolution = (width: number, height: number): void => {
    if (disposed || !(width > 0) || !(height > 0)) return
    ringMaterial.resolution.set(width, height)
  }

  const dispose = (): void => {
    if (disposed) return
    disposed = true
    fill.geometry.dispose()
    centerline.geometry.dispose()
    startRing.geometry.dispose()
    endRing.geometry.dispose()
    fillMaterial.dispose()
    centerMaterial.dispose()
    ringMaterial.dispose()
    object.clear()
  }

  return { object, update, setResolution, dispose }
}

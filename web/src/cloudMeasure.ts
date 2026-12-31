import * as THREE from 'three'
import type { Position } from './topics.ts'
import { pickDistance } from './cloudPick.ts'

/** 量测端点标记的屏幕直径（CSS 像素），与相机缩放无关。 */
export const MEASURE_MARKER_PIXELS = 11

export interface MeasurementSummary {
  distance: number
  text: string
  /** Three.js 世界坐标中的两点中点，用于摆放距离标签。 */
  midpoint: [number, number, number]
}

export interface MeasurementOverlay {
  readonly object: THREE.Group
  /** 更新 0–2 个局部 [东, 北, 高] 拾取点；返回距离与标签位置。 */
  update(picks: readonly Position[]): MeasurementSummary | null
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

/** 建立屏幕恒定直径的三维拾取标记、两点连线与距离标签数据，不访问 DOM。 */
export function createMeasurementOverlay(): MeasurementOverlay {
  const object = new THREE.Group()
  object.name = '工程点云量测'
  const markerGeometry = new THREE.BufferGeometry()
  markerGeometry.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(6), 3))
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

  const lineGeometry = new THREE.BufferGeometry()
  lineGeometry.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(6), 3))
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

  let disposed = false

  const update = (picks: readonly Position[]): MeasurementSummary | null => {
    if (disposed) return null
    const points: Position[] = []
    if (Array.isArray(picks)) {
      for (const pick of picks) {
        if (points.length >= 2) break
        if (validPick(pick)) points.push(pick)
      }
    }
    const markerPosition = markerGeometry.getAttribute('position') as THREE.BufferAttribute
    markers.visible = points.length > 0
    markerGeometry.setDrawRange(0, points.length)
    points.forEach((pick, index) => {
      markerPosition.setXYZ(index, pick[0], pick[2], negateZero(pick[1]))
    })
    markerPosition.needsUpdate = true
    const first = points[0]
    const second = points[1]
    if (!first || !second) {
      line.visible = false
      return null
    }
    const position = lineGeometry.getAttribute('position') as THREE.BufferAttribute
    position.setXYZ(0, first[0], first[2], negateZero(first[1]))
    position.setXYZ(1, second[0], second[2], negateZero(second[1]))
    position.needsUpdate = true
    line.visible = true
    const distance = pickDistance(first, second)
    return {
      distance,
      text: `距离 ${distance.toFixed(3)} m`,
      midpoint: [
        (first[0] + second[0]) / 2,
        (first[2] + second[2]) / 2,
        negateZero((first[1] + second[1]) / 2),
      ],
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
    object.clear()
  }

  return { object, update, dispose }
}

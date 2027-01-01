import * as THREE from 'three'
import type { Cloud, Station } from './cloud.ts'
import { toWorld } from './topics.ts'
import { createSurfaceMesh } from './cloudSurface.ts'

/** 页面组在 Cloud 上追加的字段；这里用结构适配避免各并行改动互相等待。 */
export interface CloudSceneState {
  surface?: ArrayBuffer | null
  surfaceError?: string
  measure?: boolean
  /** 量测模式由页面组维护；缺省按两点距离处理，兼容旧数据。 */
  measureMode?: 'distance' | 'area' | 'volume'
  picks?: [number, number, number][]
  pickHint?: string
  /** 量测的已算好标签；由 UI 按结果维护，场景只读取，空标签时不显示标签。 */
  measureLabel?: string
  /** 体积量测当前巷段的断面里程闭区间；[s] 表示已点起点等待终点，空数组表示未选。 */
  volumeRange?: number[]
  selectingSection?: boolean
  sectionPick?: {
    route: number
    station: number
    point: [number, number, number]
    index: number
  } | null
  sectionHint?: string
}

export function cloudState(cloud: Cloud | undefined): CloudSceneState | undefined {
  return cloud as unknown as CloudSceneState | undefined
}

export interface CloudSceneOptions {
  /** 三维展示页：只保留观赏用原始点兜底与连续曲面。 */
  presentation?: boolean
  engineering?: boolean
}

export interface CloudSceneRuntime {
  update(): void
  /** 监听 cloud.surface / cloud.surfaceError 后调用，异步替换连续曲面或回退原始点。 */
  refreshSurface(): void
}

/** 工程页原始点云的渲染直径（CSS 像素），拾取时用同一数值判断点精灵像素覆盖。 */
export const CLOUD_POINT_SIZE = 1.65

export function stationRing(row: Station): THREE.Vector3[] {
  const center = toWorld(row.center!)
  return row.outline.map(([x = 0, z = 0]) => center.clone().add(
    new THREE.Vector3(x * row.right[0], z, -x * row.right[1]),
  ))
}

// 只连接相邻有效断面。交叉口和无数据处保留开口（工程模型，不用于展示页的连续曲面）。
export function stationLoftGeometry(stations: readonly Station[]): THREE.BufferGeometry {
  const vertices: THREE.Vector3[] = []
  const indices: number[] = []
  stations.forEach((row, n) => {
    if (!row.valid) return
    const offset = vertices.length
    const loop = stationRing(row)
    vertices.push(...loop)
    if (!stations[n - 1]?.valid) return
    const k = loop.length
    for (let j = 0; j < k; j++) {
      const a = offset + j, b = offset + (j + 1) % k
      indices.push(a-k, b-k, a, a, b-k, b)
    }
  })
  const geometry = new THREE.BufferGeometry().setFromPoints(vertices)
  geometry.setIndex(indices)
  geometry.computeVertexNormals()
  return geometry
}

function loft(stations: Station[]) {
  const geometry = stationLoftGeometry(stations)
  const material = new THREE.MeshStandardMaterial({
    side: THREE.DoubleSide, roughness: 0.73, color: 0x609bc4,
  })
  return new THREE.Mesh(geometry, material)
}

/** 与 cloudScene 渲染共用的剖切平面，量测拾取时也必须使用同一个平面。 */
export function cloudClippingPlanes(cloud: Cloud): THREE.Plane[] {
  const row = cloud.row
  if (!cloud.clip || !row.center) return []
  const normal = new THREE.Vector3(-row.right[1], 0, -row.right[0]).normalize()
  return [new THREE.Plane().setFromNormalAndCoplanarPoint(normal, toWorld(row.center))]
}

/**
 * @param options.presentation 三维展示页：不建立工程 lofts、标记环、断面线、稀疏背景点。
 *   原始点只在连续曲面尚未到达或失败时兜底显示；云曲面异步替换，绝不拿断裂工程模型冒充。
 */
export function buildCloud(
  cloud: Cloud,
  root: THREE.Group,
  options: CloudSceneOptions = {},
): CloudSceneRuntime {
  const { survey, buffer } = cloud
  const presentation = options.presentation === true
  const coords = new Float32Array(buffer)
  const bytes = new Uint8Array(buffer)
  const positions = new Float32Array(survey.count * 3)
  const colors = new Uint8Array(survey.count * 3)
  const rgb = new Uint8Array(survey.count * 3)
  const ramp = [0x2653b2, 0x45c7ee, 0x54dfb4, 0xf3d974, 0xf8844a].map(v => new THREE.Color(v))
  const shade = new THREE.Color()
  for (let i = 0; i < survey.count; i++) {
    const j = 3*i, k = 16*i + 12
    positions[j] = coords[4*i]!
    positions[j+1] = coords[4*i+2]!
    positions[j+2] = -coords[4*i+1]!
    const t = THREE.MathUtils.clamp((positions[j+1]! - survey.bounds[0][2]) /
      (survey.maximum - survey.minimum) * 4, 0, 3.9999)
    const a = Math.floor(t)
    shade.copy(ramp[a]!).lerp(ramp[a+1]!, t-a)
    const light = 0.50 + (bytes[k]! + bytes[k+1]! + bytes[k+2]!) / 1530
    colors[j] = shade.r * 255 * light
    colors[j+1] = shade.g * 255 * light
    colors[j+2] = shade.b * 255 * light
    for (let c = 0; c < 3; c++) rgb[j+c] = Math.round(255 * (bytes[k+c]! / 255) ** 2.2)
  }
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3))
  const heightColors = new THREE.BufferAttribute(colors, 3, true)
  const trueColors = new THREE.BufferAttribute(rgb, 3, true)
  const points = new THREE.Points(geometry, new THREE.PointsMaterial({
    vertexColors: true, size: presentation ? 1.9 : CLOUD_POINT_SIZE, sizeAttenuation: false, toneMapped: false,
  }))
  points.name = '原始LAS点云'

  let guide: THREE.Points<THREE.BufferGeometry, THREE.PointsMaterial> | null = null
  let models: Array<THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>> = []
  let marker: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial> | null = null
  let line: THREE.LineSegments<THREE.BufferGeometry, THREE.LineBasicMaterial> | null = null

  if (presentation) {
    root.add(points)
  } else {
    // 稀疏背景保留交叉口位置，避免密集点的透明叠加遮住建模曲面。
    const context = new THREE.BufferGeometry()
    context.setAttribute('position', geometry.getAttribute('position'))
    context.setIndex(new THREE.BufferAttribute(
      Uint32Array.from({ length: Math.floor(survey.count / 12) }, (_, i) => i * 12), 1,
    ))
    guide = new THREE.Points(context, new THREE.PointsMaterial({
      color: 0x61909c, size: 1, sizeAttenuation: false, transparent: true, opacity: 0.23,
      depthWrite: false, toneMapped: false,
    }))
    guide.name = '稀疏背景点'
    models = survey.routes.map((r) => {
      const mesh = loft(r.stations)
      mesh.name = '工程断面模型'
      return mesh
    })
    marker = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial({
      color: 0xffb638, depthTest: false, transparent: true, toneMapped: false,
    }))
    marker.name = '选中断面环'
    marker.renderOrder = 120
    line = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({
      color: 0xfbf5db, depthTest: false, transparent: true, opacity: 0.85,
    }))
    line.name = '工程断面导线'
    line.renderOrder = 119
    root.add(points, guide, ...models, marker, line)
  }

  // ---- 三维展示页：连续曲面增量替换 -------------------------------------------------
  let surfaceMesh: THREE.Mesh | null = null
  let renderedSurface: ArrayBuffer | null = null
  let failedSurface: ArrayBuffer | null = null
  let surfaceFailure = ''

  function clearSurfaceMesh(): void {
    if (!surfaceMesh) return
    root.remove(surfaceMesh)
    surfaceMesh.geometry.dispose()
    const material = surfaceMesh.material
    if (Array.isArray(material)) material.forEach((item) => item.dispose())
    else material.dispose()
    surfaceMesh = null
  }

  function refreshSurface(): void {
    if (!presentation) return
    const state = cloudState(cloud)!
    const next = state.surface
    if (state.surfaceError) {
      clearSurfaceMesh()
      renderedSurface = null
      points.visible = true
      return
    }
    if (!(next instanceof ArrayBuffer)) {
      clearSurfaceMesh()
      renderedSurface = null
      points.visible = true
      return
    }
    if (renderedSurface === next && surfaceMesh) {
      points.visible = false
      return
    }
    if (failedSurface === next) {
      clearSurfaceMesh()
      renderedSurface = null
      state.surfaceError = surfaceFailure
      points.visible = true
      return
    }
    try {
      const mesh = createSurfaceMesh(next)
      clearSurfaceMesh()
      surfaceMesh = mesh
      renderedSurface = next
      failedSurface = null
      surfaceFailure = ''
      root.add(mesh)
      points.visible = false
    } catch (error) {
      clearSurfaceMesh()
      renderedSurface = null
      failedSurface = next
      surfaceFailure = error instanceof Error ? error.message : '连续曲面数据无法解析'
      state.surfaceError = surfaceFailure
      points.visible = true
    }
  }

  function update() {
    geometry.setAttribute('color', cloud.mode === '原色' ? trueColors : heightColors)
    if (presentation) {
      // 展示页从不应用工程剖切，也不显示工程模型；只切换连续曲面与原始点兜底。
      points.material.clippingPlanes = []
      refreshSurface()
      return
    }
    const model = cloud.mode === '模型'
    const clipping = cloudClippingPlanes(cloud)
    points.material.clippingPlanes = clipping
    points.visible = !model
    if (guide) {
      guide.visible = model
      guide.material.clippingPlanes = clipping
    }
    if (line) line.material.clippingPlanes = clipping
    models.forEach((mesh, i) => {
      mesh.visible = model
      mesh.material.clippingPlanes = clipping
      mesh.material.color.set(i === cloud.route ? 0x34d5bf : 0x79a7cb)
    })
    const path: THREE.Vector3[] = []
    const rows = cloud.segment.stations
    rows.forEach((row, i) => {
      const prev = rows[i-1]
      if (prev?.valid && row.valid) path.push(toWorld(prev.center!), toWorld(row.center!))
    })
    if (line) {
      line.geometry.dispose()
      line.geometry = new THREE.BufferGeometry().setFromPoints(path)
    }
    if (marker) {
      // 量测时隐藏当前选中断面的黄色圆环，避免与拾取端点、连线混在一起；退出量测后恢复。
      // 选择断面工具用细线轮廓突出所选断面，避免粗黄圈盖住原始点标记。
      const showMarker = !cloudState(cloud)?.measure && !cloudState(cloud)?.selectingSection && !!cloud.row.center
      marker.visible = showMarker
      marker.geometry.dispose()
      if (showMarker) {
        marker.geometry = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(stationRing(cloud.row), true), 96, 0.052, 6, true)
      }
    }
  }
  update()
  return { update, refreshSurface }
}

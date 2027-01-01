import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as THREE from 'three'
import type { Station } from '../src/cloud.ts'
import {
  MEASURE_MARKER_PIXELS,
  MEASURE_PICK_LIMIT,
  VOLUME_RING_LINE_WIDTH,
  createMeasurementOverlay,
  createVolumeRangeOverlay,
} from '../src/cloudMeasure.ts'

function fillTriangles(mesh: THREE.Mesh): number[] {
  const geometry = mesh.geometry as THREE.BufferGeometry
  const position = geometry.getAttribute('position') as THREE.BufferAttribute
  const index = geometry.getIndex()!
  const areas: number[] = []
  for (let i = 0; i < geometry.drawRange.count; i += 3) {
    const a = index.getX(i)
    const b = index.getX(i + 1)
    const c = index.getX(i + 2)
    const ax = position.getX(a); const ay = position.getY(a); const az = position.getZ(a)
    const bx = position.getX(b); const by = position.getY(b); const bz = position.getZ(b)
    const cx = position.getX(c); const cy = position.getY(c); const cz = position.getZ(c)
    const abx = bx - ax; const aby = by - ay; const abz = bz - az
    const acx = cx - ax; const acy = cy - ay; const acz = cz - az
    areas.push(0.5 * Math.hypot(
      aby * acz - abz * acy,
      abz * acx - abx * acz,
      abx * acy - aby * acx,
    ))
  }
  return areas
}

test('量测端点使用屏幕恒定 10–12px 圆形点精灵，连线绘制在端点之上', () => {
  const overlay = createMeasurementOverlay()
  assert.equal(overlay.object.name, '工程点云量测')
  const markers = overlay.object.getObjectByName('量测点标记') as THREE.Points
  const material = markers.material as THREE.PointsMaterial
  const line = overlay.object.getObjectByName('量测连线') as THREE.Line
  assert.equal(markers.type, 'Points')
  assert.ok(MEASURE_MARKER_PIXELS >= 10 && MEASURE_MARKER_PIXELS <= 12)
  assert.equal(material.size, MEASURE_MARKER_PIXELS)
  assert.equal(material.sizeAttenuation, false, '端点必须随屏幕保持恒定像素大小，不随相机深度膨胀')
  assert.equal(material.map instanceof THREE.DataTexture, true)
  assert.equal(material.depthTest, false)
  assert.equal(markers.visible, false)
  assert.equal(line.visible, false)
  assert.equal(line.renderOrder > markers.renderOrder, true)
  assert.equal(overlay.update([]), null)
})

test('量测标记、连线和距离标签数据随 0–2 个拾取点更新并可清空', () => {
  const overlay = createMeasurementOverlay()
  const markers = overlay.object.getObjectByName('量测点标记') as THREE.Points
  const markerGeometry = markers.geometry
  const lines = overlay.object.getObjectByName('量测连线') as THREE.Line
  assert.equal(overlay.update([]), null)

  const summary = overlay.update([[0, 0, 0], [3, 4, 0]])
  assert.ok(summary)
  assert.equal(summary.distance, 5)
  assert.equal(summary.text, '距离 5.000 m')
  assert.deepEqual(summary.midpoint, [1.5, 0, -2])
  assert.equal(markers.visible, true)
  assert.equal(markerGeometry.drawRange.count, 2)
  const markerPosition = markerGeometry.getAttribute('position')
  assert.deepEqual([markerPosition.getX(0), markerPosition.getY(0), markerPosition.getZ(0)], [0, 0, 0])
  assert.deepEqual([markerPosition.getX(1), markerPosition.getY(1), markerPosition.getZ(1)], [3, 0, -4])
  assert.equal(lines.visible, true)
  const positions = lines.geometry.getAttribute('position')
  assert.deepEqual([positions.getX(0), positions.getY(0), positions.getZ(0)], [0, 0, 0])
  assert.deepEqual([positions.getX(1), positions.getY(1), positions.getZ(1)], [3, 0, -4])

  // 只有一个点：仅显示一个端点，不画连线与距离。
  assert.equal(overlay.update([[9, 1, 2]]), null)
  assert.equal(markers.visible, true)
  assert.equal(markerGeometry.drawRange.count, 1)
  assert.equal(lines.visible, false)
  assert.deepEqual([markerPosition.getX(0), markerPosition.getY(0), markerPosition.getZ(0)], [9, 2, -1])

  // 清空：端点与连线全部隐藏，不留可见标记或标签数据。
  assert.equal(overlay.update([]), null)
  assert.equal(markers.visible, false)
  assert.equal(markerGeometry.drawRange.count, 0)
  assert.equal(lines.visible, false)

  // 非数值不会污染显示；有效点仍保留一个端点。
  assert.equal(overlay.update([[Number.NaN, 0, 0], [1, 2, 3]]), null)
  assert.equal(markers.visible, true)
  assert.equal(markerGeometry.drawRange.count, 1)
  assert.deepEqual([markerPosition.getX(0), markerPosition.getY(0), markerPosition.getZ(0)], [1, 3, -2])
  assert.equal(lines.visible, false)

  overlay.dispose()
  overlay.dispose()
  assert.equal(overlay.update([[0, 0, 0], [1, 1, 1]]), null)
})

test('多点面积量测：三点起自动闭合，凹多边形半透明填充，空标签只留轮廓', () => {
  const overlay = createMeasurementOverlay()
  const markers = overlay.object.getObjectByName('量测点标记') as THREE.Points
  const line = overlay.object.getObjectByName('量测连线') as THREE.Line
  const fill = overlay.object.getObjectByName('量测填充') as THREE.Mesh
  const markerGeometry = markers.geometry as THREE.BufferGeometry
  const lineGeometry = line.geometry as THREE.BufferGeometry
  const fillGeometry = fill.geometry as THREE.BufferGeometry
  const fillMaterial = fill.material as THREE.MeshBasicMaterial
  // 凹形 U 字多边形：简单三角扇会算成 19 m²，正确三角化是 10 m²。
  const picks = [
    [0, 0, 0], [4, 0, 0], [4, 4, 0], [3, 4, 0],
    [3, 1, 0], [1, 1, 0], [1, 4, 0], [0, 4, 0],
  ]

  // 空标签：不填充、不给标签摘要，但端点与闭合轮廓保留，方便继续纠错。
  assert.equal(overlay.update(picks, { mode: 'area', label: '' }), null)
  assert.equal(markers.visible, true)
  assert.equal(markerGeometry.drawRange.count, picks.length)
  assert.equal(line.visible, true)
  assert.equal(lineGeometry.drawRange.count, picks.length + 1)
  const linePosition = lineGeometry.getAttribute('position') as THREE.BufferAttribute
  assert.deepEqual(
    [linePosition.getX(picks.length), linePosition.getY(picks.length), linePosition.getZ(picks.length)],
    [0, 0, 0],
    '三点起闭合回第一个拾取点',
  )
  assert.equal(fill.visible, false)
  assert.equal(fillGeometry.drawRange.count, 0)

  const summary = overlay.update(picks, { mode: 'area', label: '面积 10.000 m²' })
  assert.ok(summary)
  assert.equal(summary.mode, 'area')
  assert.equal(summary.text, '面积 10.000 m²')
  assert.equal(summary.count, picks.length)
  assert.equal(summary.closed, true)
  assert.equal(fill.visible, true)
  assert.equal(fillMaterial.transparent, true)
  assert.ok(fillMaterial.opacity > 0 && fillMaterial.opacity < 1, '填充必须是半透明面')
  assert.equal(fillMaterial.side, THREE.DoubleSide)
  assert.equal(fillGeometry.drawRange.count, (picks.length - 2) * 3)
  const areas = fillTriangles(fill)
  assert.equal(areas.length, picks.length - 2)
  const total = areas.reduce((sum, area) => sum + area, 0)
  assert.ok(Math.abs(total - 10) < 1e-9, `凹多边形填充面积应为 10 m²，实际 ${total}`)
  assert.ok(fill.renderOrder < line.renderOrder, '轮廓应压在填充之上')

  // 标签变化时立即更新摘要；空标签再次隐藏填充与标签，但端点、轮廓还在。
  const relabeled = overlay.update(picks, { mode: 'area', label: '面积 10.000 m² · 周长 16.000 m' })
  assert.equal(relabeled?.text, '面积 10.000 m² · 周长 16.000 m')
  assert.equal(fill.visible, true)
  assert.equal(overlay.update(picks, { mode: 'area', label: '' }), null)
  assert.equal(fill.visible, false)
  assert.equal(markers.visible, true)
  assert.equal(markerGeometry.drawRange.count, picks.length)
  assert.equal(line.visible, true)
  assert.equal(lineGeometry.drawRange.count, picks.length + 1)
  overlay.dispose()
})

test('面积填充按主法向投影；volume 不再使用旧多点填充或标记', () => {
  const overlay = createMeasurementOverlay()
  const markers = overlay.object.getObjectByName('量测点标记') as THREE.Points
  const line = overlay.object.getObjectByName('量测连线') as THREE.Line
  const fill = overlay.object.getObjectByName('量测填充') as THREE.Mesh
  const fillGeometry = fill.geometry as THREE.BufferGeometry
  // 全部在北=0 的竖面上：水平投影退化为一条线，但主法向投影是 4×3 的矩形。
  const wall = [[0, 0, 0], [4, 0, 0], [4, 0, 3], [0, 0, 3]]

  const area = overlay.update(wall, { mode: 'area', label: '面积 12.000 m²' })
  assert.ok(area)
  assert.equal(area.mode, 'area')
  assert.equal(fill.visible, true)
  assert.equal(fillGeometry.drawRange.count, 6)

  // 同一批点切到 volume：旧的面积填充、轮廓和端点全部隐藏，改由巷段范围高亮接管。
  assert.equal(overlay.update(wall, { mode: 'volume', label: '采方量 6.000 m³' }), null)
  assert.equal(fill.visible, false)
  assert.equal(fillGeometry.drawRange.count, 0)
  assert.equal(line.visible, false)
  assert.equal(line.geometry.drawRange.count, 0)
  assert.equal(markers.visible, false)
  assert.equal(markers.geometry.drawRange.count, 0)

  // 回到面积模式仍按主法向投影。
  const again = overlay.update(wall, { mode: 'area', label: '面积 12.000 m²' })
  assert.ok(again)
  assert.equal(fill.visible, true)
  assert.equal(fillGeometry.drawRange.count, 6)
  overlay.dispose()
})

test('多点量测最多保留 64 点，连续更新与切换距离时重置填充和连线', () => {
  const overlay = createMeasurementOverlay()
  const markers = overlay.object.getObjectByName('量测点标记') as THREE.Points
  const line = overlay.object.getObjectByName('量测连线') as THREE.Line
  const fill = overlay.object.getObjectByName('量测填充') as THREE.Mesh
  const markerGeometry = markers.geometry as THREE.BufferGeometry
  const lineGeometry = line.geometry as THREE.BufferGeometry
  const fillGeometry = fill.geometry as THREE.BufferGeometry
  // 凸的 70 边形：前 64 个点应构成一个闭合的 64 边形。
  const ring = Array.from({ length: 70 }, (_, i) => [
    10 * Math.cos((i / 70) * Math.PI * 2),
    10 * Math.sin((i / 70) * Math.PI * 2),
    0,
  ])

  const full = overlay.update(ring, { mode: 'area', label: '面积 1.000 m²' })
  assert.ok(full)
  assert.equal(full.count, MEASURE_PICK_LIMIT)
  assert.equal(markerGeometry.drawRange.count, MEASURE_PICK_LIMIT)
  assert.equal(lineGeometry.drawRange.count, MEASURE_PICK_LIMIT + 1)
  assert.equal(fill.visible, true)
  assert.equal(fillGeometry.drawRange.count, (MEASURE_PICK_LIMIT - 2) * 3)

  // 连续更新为更少的点：旧的顶点和三角形不能残留。
  const fewer = overlay.update(ring.slice(0, 4), { mode: 'area', label: '面积 2.000 m²' })
  assert.ok(fewer)
  assert.equal(fewer.count, 4)
  assert.equal(markerGeometry.drawRange.count, 4)
  assert.equal(lineGeometry.drawRange.count, 5)
  assert.equal(fillGeometry.drawRange.count, 6)

  // 切换到两点距离：面积填充消失，忽略多余点，距离摘要恢复旧格式。
  const distance = overlay.update(ring.slice(0, 5), { mode: 'distance', label: '不应显示的标签' })
  assert.ok(distance)
  assert.equal(distance.mode, 'distance')
  assert.equal(distance.count, 2)
  assert.match(distance.text, /^距离 .* m$/)
  assert.equal(fill.visible, false)
  assert.equal(fillGeometry.drawRange.count, 0)
  assert.equal(markerGeometry.drawRange.count, 2)
  assert.equal(lineGeometry.drawRange.count, 2)

  // 回到多点模式但空标签：仍只画轮廓，不恢复旧的面积填充。
  assert.equal(overlay.update(ring.slice(0, 3), { mode: 'area', label: '' }), null)
  assert.equal(fill.visible, false)
  assert.equal(lineGeometry.drawRange.count, 4)
  overlay.dispose()
  overlay.dispose()
  assert.equal(overlay.update([[0, 0, 0], [1, 1, 1]], { mode: 'area', label: '面积 1.000 m²' }), null)
})

function volumeStation(s: number, overrides: Partial<Station> = {}): Station {
  return {
    s, valid: true, reason: '', area: 4, width: 2, height: 2,
    center: [0, s * 2, 1], right: [1, 0],
    outline: [[-1, -1], [1, -1], [1, 1], [-1, 1]],
    previous: [], count: 4,
    ...overrides,
  }
}

test('巷段体积高亮：单个端点只高亮该有效断面，端部轮廓是屏幕恒定细线闭环', () => {
  const overlay = createVolumeRangeOverlay()
  assert.equal(overlay.object.name, '工程量测巷段范围')
  const fill = overlay.object.getObjectByName('量测巷段填充') as THREE.Mesh
  const centerline = overlay.object.getObjectByName('量测巷段中心线') as THREE.LineSegments
  const startRing = overlay.object.getObjectByName('量测起点断面') as THREE.Mesh
  const endRing = overlay.object.getObjectByName('量测终点断面') as THREE.Mesh
  const stations = [1, 2, 3, 4, 5].map((s) => volumeStation(s))
  assert.equal(overlay.update(stations, [], ''), null)
  assert.equal(fill.visible, false)
  assert.equal(centerline.visible, false)
  assert.equal(startRing.visible, false)
  assert.equal(endRing.visible, false)

  // 已点起点等待终点：只高亮该断面；空标签不返回摘要，但高亮还在。
  assert.equal(overlay.update(stations, [3], ''), null)
  assert.equal(startRing.visible, true)
  assert.equal(endRing.visible, false)
  assert.equal(fill.visible, false)
  assert.equal(centerline.visible, false)

  // 端部轮廓是 Line2/LineGeometry 的闭环细线，线宽按屏幕 CSS 像素计，不用世界管径。
  const ring = startRing as unknown as {
    isLine2?: boolean
    geometry: THREE.BufferGeometry
    material: { linewidth: number; worldUnits: boolean; resolution: THREE.Vector2; transparent: boolean; depthTest: boolean }
  }
  assert.equal(ring.isLine2, true)
  assert.equal(ring.geometry.type, 'LineGeometry')
  assert.equal(ring.material.worldUnits, false)
  assert.equal(ring.material.linewidth, VOLUME_RING_LINE_WIDTH)
  assert.ok(VOLUME_RING_LINE_WIDTH >= 2 && VOLUME_RING_LINE_WIDTH <= 3)
  assert.equal(ring.material.depthTest, false)
  assert.equal(ring.material.transparent, true)
  overlay.setResolution(912, 842)
  assert.deepEqual([ring.material.resolution.x, ring.material.resolution.y], [912, 842])
  const starts = ring.geometry.getAttribute('instanceStart') as THREE.BufferAttribute
  const ends = ring.geometry.getAttribute('instanceEnd') as THREE.BufferAttribute
  assert.equal(starts.count, 4, '4 个轮廓点加回首点 => 4 段闭环折线')
  assert.deepEqual(
    [ends.getX(3), ends.getY(3), ends.getZ(3)],
    [starts.getX(0), starts.getY(0), starts.getZ(0)],
    '末段必须回到首点闭合',
  )
  assert.ok(Math.abs(starts.getZ(0) + 6) < 1e-6, '起点轮廓位于所选断面（北=6 米）')

  const summary = overlay.update(stations, [3], '采方量 12.345 m³')
  assert.ok(summary)
  assert.equal(summary.text, '采方量 12.345 m³')
  assert.deepEqual(summary.range, [3, 3])
  assert.equal(summary.stations, 1)
  assert.deepEqual(summary.midpoint, [0, 1, -6])
  assert.equal(startRing.visible, true)
  assert.equal(endRing.visible, false)

  // 被标为无效的断面即使还有轮廓，也不能作为体积高亮端点。
  const invalidStation = [volumeStation(6, { valid: false, reason: '疑似交叉口' })]
  assert.equal(overlay.update(invalidStation, [6], ''), null)
  assert.equal(startRing.visible, false)
  assert.equal(endRing.visible, false)
  overlay.dispose()
})

test('巷段体积高亮：起止有效轮廓、半透明巷段与中心线，断站不桥接且孤立断面不出假轮廓', () => {
  const overlay = createVolumeRangeOverlay()
  const fill = overlay.object.getObjectByName('量测巷段填充') as THREE.Mesh
  const centerline = overlay.object.getObjectByName('量测巷段中心线') as THREE.LineSegments
  const startRing = overlay.object.getObjectByName('量测起点断面') as THREE.Mesh
  const endRing = overlay.object.getObjectByName('量测终点断面') as THREE.Mesh
  const stations = [1, 2, 3, 4, 5, 6].map((s) => volumeStation(s))

  const summary = overlay.update(stations, [5, 2], '采方量 30.000 m³')
  assert.ok(summary)
  assert.deepEqual(summary.range, [2, 5], '逆序传入的端点应归一为升序闭区间')
  assert.equal(summary.stations, 4)
  assert.deepEqual(summary.midpoint, [0, 1, -6])
  assert.equal(fill.visible, true)
  assert.equal(centerline.visible, true)
  assert.equal(startRing.visible, true)
  assert.equal(endRing.visible, true)
  const fillMaterial = fill.material as THREE.MeshBasicMaterial
  assert.equal(fillMaterial.transparent, true)
  assert.ok(fillMaterial.opacity > 0 && fillMaterial.opacity < 1, '巷段高亮应是半透明面')
  assert.equal(fillMaterial.side, THREE.DoubleSide)
  assert.equal(fillMaterial.depthTest, false)
  // 4 个相邻有效断面 => 3 对相邻断面，每对 4 边 × 6 索引 = 24。
  assert.equal(fill.geometry.getIndex()?.count, 72)
  assert.equal(fill.geometry.getAttribute('position').count, 16)
  assert.equal(centerline.geometry.getAttribute('position').count, 6)
  // 起止轮廓是真实断面环（中心分别在北=4、北=10 米），不是两点直线。
  const startStarts = startRing.geometry.getAttribute('instanceStart') as THREE.BufferAttribute
  const endStarts = endRing.geometry.getAttribute('instanceStart') as THREE.BufferAttribute
  assert.ok(Math.abs(startStarts.getZ(0) + 4) < 1e-6)
  assert.ok(Math.abs(endStarts.getZ(0) + 10) < 1e-6)

  // 断站：s=4 无效且无中心。[2,6] 的参与断面是 2、3、5、6，不桥接中间缺口。
  const gapped = [1, 2, 3, 4, 5, 6].map((s) => (
    s === 4 ? volumeStation(s, { valid: false, reason: '采样不足', center: null, outline: [] }) : volumeStation(s)
  ))
  const gapSummary = overlay.update(gapped, [2, 6], '采方量 8.000 m³')
  assert.ok(gapSummary)
  assert.equal(gapSummary.stations, 4)
  assert.equal(fill.geometry.getIndex()?.count, 48)
  assert.equal(centerline.geometry.getAttribute('position').count, 4)
  assert.equal(startRing.visible, true)
  assert.equal(endRing.visible, true)
  const gapEndStarts = endRing.geometry.getAttribute('instanceStart') as THREE.BufferAttribute
  assert.ok(Math.abs(gapEndStarts.getZ(0) + 12) < 1e-6)

  // 截到 s=5 时，s=5 是孤立有效断面（邻站 4 无效），不参与端环；末个参与断面是 s=3。
  const tailSummary = overlay.update(gapped, [2, 5], '采方量 6.000 m³')
  assert.ok(tailSummary)
  assert.equal(tailSummary.stations, 2)
  assert.equal(fill.geometry.getIndex()?.count, 24)
  assert.equal(centerline.geometry.getAttribute('position').count, 2)
  const tailEndStarts = endRing.geometry.getAttribute('instanceStart') as THREE.BufferAttribute
  assert.ok(Math.abs(tailEndStarts.getZ(0) + 6) < 1e-6, '末个参与计量的有效断面是 s=3，不是孤立 s=5')

  // 零有效段（只有一个孤立有效断面）：不画任何假轮廓，也不给标签摘要。
  const isolated = [
    volumeStation(1, { valid: false, reason: '疑似交叉口' }),
    volumeStation(2),
    volumeStation(3, { valid: false, reason: '疑似交叉口' }),
  ]
  assert.equal(overlay.update(isolated, [1, 3], '采方量 9.000 m³'), null)
  assert.equal(fill.visible, false)
  assert.equal(centerline.visible, false)
  assert.equal(startRing.visible, false)
  assert.equal(endRing.visible, false)
  overlay.dispose()
})

test('巷段体积高亮：空范围、无匹配断面与释放后不留可见图形', () => {
  const overlay = createVolumeRangeOverlay()
  const fill = overlay.object.getObjectByName('量测巷段填充') as THREE.Mesh
  const centerline = overlay.object.getObjectByName('量测巷段中心线') as THREE.LineSegments
  const startRing = overlay.object.getObjectByName('量测起点断面') as THREE.Mesh
  const endRing = overlay.object.getObjectByName('量测终点断面') as THREE.Mesh
  const stations = [1, 2, 3, 4].map((s) => volumeStation(s))
  assert.ok(overlay.update(stations, [2, 4], '采方量 5.000 m³'))
  assert.equal(fill.visible, true)
  assert.equal(overlay.update(stations, [], '采方量 5.000 m³'), null)
  assert.equal(fill.visible, false)
  assert.equal(centerline.visible, false)
  assert.equal(startRing.visible, false)
  assert.equal(endRing.visible, false)
  assert.equal(overlay.update(stations, [90, 99], '采方量 5.000 m³'), null)
  assert.equal(overlay.update([], [2, 4], '采方量 5.000 m³'), null)
  overlay.dispose()
  overlay.dispose()
  assert.equal(overlay.update(stations, [2, 4], '采方量 5.000 m³'), null)
  assert.equal(overlay.object.children.length, 0)
})

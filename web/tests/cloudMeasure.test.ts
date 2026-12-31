import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as THREE from 'three'
import { MEASURE_MARKER_PIXELS, createMeasurementOverlay } from '../src/cloudMeasure.ts'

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

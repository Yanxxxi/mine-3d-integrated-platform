import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as THREE from 'three'
import type { Station } from '../src/cloud.ts'
import { computeRouteFocusFrame } from '../src/cloudRouteFocus.ts'

function ringStation(
  s: number,
  center: [number, number, number],
  right: [number, number],
  outline: number[][] = [[-1, -1], [1, -1], [1, 1], [-1, 1]],
  overrides: Partial<Station> = {},
): Station {
  return {
    s, valid: true, reason: '', area: 4, width: 2, height: 2,
    center, right, outline, previous: [], count: outline.length,
    ...overrides,
  }
}

function viewElevationDegrees(direction: THREE.Vector3): number {
  return THREE.MathUtils.radToDeg(Math.atan2(direction.y, Math.hypot(direction.x, direction.z)))
}

test('整巷取景框使用有效断面的中心与真实轮廓，忽略无效断面', () => {
  const outline = [[-2, -1], [2, -1], [2, 3], [-2, 3]]
  const stations = [
    ringStation(0, [0, 0, 0], [1, 0], outline),
    ringStation(10, [0, 10, 0], [1, 0], outline),
    ringStation(20, [80, 0, 0], [1, 0], outline, { valid: false, reason: '疑似交叉口' }),
  ]
  const frame = computeRouteFocusFrame(stations)
  assert.ok(frame)
  assert.equal(frame.box.min.x, -2)
  assert.equal(frame.box.max.x, 2)
  assert.equal(frame.box.min.y, -1)
  assert.equal(frame.box.max.y, 3)
  assert.equal(frame.box.min.z, -10)
  assert.equal(frame.box.max.z, 0)
  assert.equal(computeRouteFocusFrame([]), null)
  assert.equal(computeRouteFocusFrame([ringStation(0, [0, 0, 0], [1, 0], [], { valid: false })]), null)
})

test('整巷取景方向横向并俯视约 60°，不顺着巷道缩成一点', () => {
  const eastWest = [
    ringStation(0, [0, 0, 0], [0, 1]),
    ringStation(1, [6, 0, 0], [0, 1]),
    ringStation(2, [12, 0, 0], [0, 1]),
  ]
  const eastFrame = computeRouteFocusFrame(eastWest)
  assert.ok(eastFrame)
  assert.equal([...eastFrame.direction.toArray()].every(Number.isFinite), true)
  assert.ok(Math.abs(eastFrame.direction.x) < 1e-9, '东西向巷道的观察方向不应含东西分量')
  assert.ok(eastFrame.direction.y > 0, '应从上方俯视')
  assert.ok(Math.abs(viewElevationDegrees(eastFrame.direction) - 60) < 1e-6, '相对于水平面的俯角应约为 60°')
  assert.ok(Math.abs(eastFrame.direction.length() - 1) < 1e-9)

  const northSouth = [
    ringStation(0, [0, 0, 0], [1, 0]),
    ringStation(1, [0, 8, 0], [1, 0]),
    ringStation(2, [0, 16, 0], [1, 0]),
  ]
  const northFrame = computeRouteFocusFrame(northSouth)
  assert.ok(northFrame)
  assert.ok(Math.abs(northFrame.direction.z) < 1e-9, '南北向巷道的观察方向不应含南北分量')
  assert.ok(northFrame.direction.y > 0)
  assert.ok(Math.abs(viewElevationDegrees(northFrame.direction) - 60) < 1e-6, '相对于水平面的俯角应约为 60°')
})

test('整巷取景优先选当前相机所在的一侧横向方向', () => {
  const stations = [
    ringStation(0, [0, 0, 0], [0, 1]),
    ringStation(1, [8, 0, 0], [0, 1]),
    ringStation(2, [16, 0, 0], [0, 1]),
  ]
  const fromPositiveZ = computeRouteFocusFrame(stations, new THREE.Vector3(8, 6, 100))
  assert.ok(fromPositiveZ)
  assert.ok(fromPositiveZ.direction.z > 0)
  const fromNegativeZ = computeRouteFocusFrame(stations, new THREE.Vector3(8, 6, -100))
  assert.ok(fromNegativeZ)
  assert.ok(fromNegativeZ.direction.z < 0)
})

test('弯巷也能得到有限的横向俯视方向', () => {
  const stations = [
    ringStation(0, [0, 0, 0], [1, 0]),
    ringStation(1, [5, 1, 0], [1, 0]),
    ringStation(2, [5, 6, 0], [1, 0]),
    ringStation(3, [1, 8, 0], [1, 0]),
  ]
  const frame = computeRouteFocusFrame(stations)
  assert.ok(frame)
  assert.ok(Number.isFinite(frame.direction.x) && Number.isFinite(frame.direction.z))
  assert.ok(frame.direction.y > 0)
  assert.ok(Math.abs(viewElevationDegrees(frame.direction) - 60) < 1e-6, '相对于水平面的俯角应约为 60°')
})

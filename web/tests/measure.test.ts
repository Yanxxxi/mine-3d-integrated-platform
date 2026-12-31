import { test } from 'node:test'
import assert from 'node:assert/strict'
import { measurePoints, stopMeasure, type LocalPoint } from '../src/measure.ts'

test('两点量测：空间距离、水平距离与有符号高差', () => {
  const first: LocalPoint = [10, 20, 100]
  const second: LocalPoint = [13, 24, 102]
  const result = measurePoints(first, second)
  assert.ok(Math.abs(result.horizontal - 5) < 1e-12)
  assert.ok(Math.abs(result.vertical - 2) < 1e-12)
  assert.ok(Math.abs(result.spatial - Math.sqrt(29)) < 1e-12)
  assert.ok(Math.abs(result.grade! - 40) < 1e-12)
  assert.ok(Math.abs(result.angle! - (Math.atan2(2, 5) * 180) / Math.PI) < 1e-12)
})

test('高差方向随点序改变，下降为负值', () => {
  const result = measurePoints([0, 0, 100], [0, 3, 95])
  assert.equal(result.vertical, -5)
  assert.equal(result.horizontal, 3)
  assert.ok(Math.abs(result.spatial - Math.sqrt(34)) < 1e-12)
  assert.ok(Math.abs(result.grade! - (-500 / 3)) < 1e-12)
  assert.ok(result.angle! < 0)
})

test('水平距离为 0 时坡度与倾角无定义', () => {
  const result = measurePoints([4, 4, 10], [4, 4, 7.5])
  assert.equal(result.horizontal, 0)
  assert.equal(result.vertical, -2.5)
  assert.equal(result.spatial, 2.5)
  assert.equal(result.grade, null)
  assert.equal(result.angle, null)
})

test('结束量测清除拾取点和提示，保留结果外状态', () => {
  const state = { measure: true, picks: [[1, 2, 3], [4, 5, 6]] as LocalPoint[], pickHint: '已拾取两点', keep: true }
  stopMeasure(state)
  assert.equal(state.measure, false)
  assert.deepEqual(state.picks, [])
  assert.equal(state.pickHint, '')
  assert.equal(state.keep, true)
})

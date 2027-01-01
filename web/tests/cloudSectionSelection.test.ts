import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  clearSectionSelection,
  projectSectionPoint,
  stopSectionSelection,
  type SectionToolState,
} from '../src/cloudSectionSelection.ts'
import type { SectionPick } from '../src/cloud.ts'

const pick: SectionPick = {
  route: 2,
  station: 5,
  point: [13, 24.5, 32.25],
  index: 1234,
}

test('关闭选择断面工具清除点数据与提示，保留最后选中的巷段和断面', () => {
  const state = {
    selectingSection: true,
    sectionPick: pick,
    sectionHint: '未命中原始点，请靠近点云重试',
    route: 2,
    station: 5,
    tab: '剖面',
  }
  stopSectionSelection(state)
  assert.equal(state.selectingSection, false)
  assert.equal(state.sectionPick, null)
  assert.equal(state.sectionHint, '')
  assert.equal(state.route, 2)
  assert.equal(state.station, 5)
  assert.equal(state.tab, '剖面')
})

test('手动换断面或巷段只清除过期点数据，选择工具保持开启', () => {
  const state: SectionToolState & { route: number; station: number } = {
    selectingSection: true,
    sectionPick: pick,
    sectionHint: '旧提示',
    route: 2,
    station: 5,
  }
  clearSectionSelection(state)
  assert.equal(state.selectingSection, true)
  assert.equal(state.sectionPick, null)
  assert.equal(state.sectionHint, '')
  assert.equal(state.route, 2)
  assert.equal(state.station, 5)
})

test('原始点投影使用断面右方向水平点积与高差，不改变真实数据', () => {
  const row = { center: [10, 20, 30], right: [0.6, 0.8] }
  const point: [number, number, number] = [13, 24.5, 32.25]
  const rowBefore = structuredClone(row)
  const pointBefore = structuredClone(point)
  const projection = projectSectionPoint(row, point)
  assert.ok(projection)
  assert.ok(Math.abs(projection[0] - 5.4) < 1e-12)
  assert.ok(Math.abs(projection[1] - 2.25) < 1e-12)
  assert.deepEqual(row, rowBefore)
  assert.deepEqual(point, pointBefore)
})

test('投影忽略巷段轴向偏移，并拒绝缺中心或非有限坐标', () => {
  assert.deepEqual(projectSectionPoint({ center: [0, 0, 10], right: [1, 0] }, [2, 99, 8]), [2, -2])
  assert.deepEqual(projectSectionPoint({ center: [10, 20, 30], right: [0, -1] }, [10, 17, 30]), [3, 0])
  assert.equal(projectSectionPoint({ center: null, right: [1, 0] }, [1, 2, 3]), null)
  assert.equal(projectSectionPoint({ center: [0, 0, 0], right: [1, 0] }, [Number.NaN, 0, 0]), null)
  assert.equal(projectSectionPoint({ center: [0, 0, 0], right: [1, Number.POSITIVE_INFINITY] }, [1, 2, 3]), null)
})

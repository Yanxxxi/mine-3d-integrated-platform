import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  beginMeasure,
  chooseVolumeEnd,
  chooseVolumeStart,
  clearMeasurePicks,
  clearVolumeSelection,
  isValidVolumeRange,
  isWholeVolumeRange,
  resetVolumeRange,
  selectAnalysisRoute,
  stopMeasure,
  switchMeasureMode,
  undoMeasurePick,
  wholeVolumeRange,
  type AnalysisRouteState,
  type LocalPoint,
  type MeasureState,
  type MeasureMode,
} from '../src/measure.ts'

function state(overrides: Partial<MeasureState> = {}): MeasureState {
  return {
    measure: true,
    measureMode: 'distance',
    measureLabel: '',
    volumeRange: [],
    volumeOrigin: null,
    picks: [],
    pickHint: '',
    ...overrides,
  }
}

const stations = [{ s: 0 }, { s: 10 }, { s: 20 }, { s: 30 }]

test('开始量测从距离模式、空选区和初始提示开始，并清理旧标签与巷道范围', () => {
  const value = state({
    measure: false,
    measureMode: 'volume',
    measureLabel: '采方体积 1.000 m³',
    volumeRange: [10, 20],
    volumeOrigin: [1, 2, 3],
    picks: [[1, 2, 3]],
    pickHint: '旧提示',
  })
  beginMeasure(value)
  assert.equal(value.measure, true)
  assert.equal(value.measureMode, 'distance')
  assert.deepEqual(value.picks, [])
  assert.deepEqual(value.volumeRange, [])
  assert.equal(value.volumeOrigin, null)
  assert.match(value.pickHint, /拾取点 1/)
  assert.equal(value.measureLabel, '')
})

test('模式切换清空多点选区、当前范围、提示和标签，保持量测开启', () => {
  const first: LocalPoint[] = [[0, 0, 1], [2, 0, 1], [2, 3, 1]]
  const value = state({
    picks: first,
    volumeRange: [10, 20],
    volumeOrigin: [1, 2, 3],
    pickHint: '已闭合',
    measureLabel: '面积 3.000 m²',
  })
  switchMeasureMode(value, 'volume')
  assert.equal(value.measure, true)
  assert.equal(value.measureMode, 'volume')
  assert.deepEqual(value.picks, [])
  assert.deepEqual(value.volumeRange, [])
  assert.equal(value.volumeOrigin, null)
  assert.equal(value.pickHint, '')
  assert.equal(value.measureLabel, '')
})

test('撤销只移除最后一个边界点并返回新数组，空选区不产生变化', () => {
  const picks: LocalPoint[] = [[0, 0, 1], [2, 0, 1], [2, 3, 1], [0, 3, 1]]
  const value = state({ measureMode: 'area', picks, pickHint: '旧提示', measureLabel: '面积 6.000 m²' })
  assert.equal(undoMeasurePick(value), true)
  assert.deepEqual(value.picks, [[0, 0, 1], [2, 0, 1], [2, 3, 1]])
  assert.notEqual(value.picks, picks)
  assert.equal(picks.length, 4)
  assert.equal(value.pickHint, '')
  assert.equal(value.measureLabel, '')
  value.picks = []
  assert.equal(undoMeasurePick(value), false)
  assert.deepEqual(value.picks, [])
})

test('重测保留当前模式与量测状态，只清空选区和旧结果', () => {
  const value = state({
    measureMode: 'area',
    picks: [[0, 0, 1], [2, 0, 1], [2, 3, 1]],
    volumeOrigin: [1, 2, 3],
    pickHint: '参数错误',
    measureLabel: '面积 3.000 m²',
  })
  clearMeasurePicks(value)
  assert.equal(value.measure, true)
  assert.equal(value.measureMode, 'area')
  assert.deepEqual(value.picks, [])
  assert.equal(value.pickHint, '')
  assert.equal(value.measureLabel, '')
  assert.equal(value.volumeOrigin, null)
})

test('结束量测清除选区、范围、提示、标签并复位默认模式', () => {
  for (const mode of ['area', 'volume'] as MeasureMode[]) {
    const value = {
      ...state({
        measureMode: mode,
        picks: [[0, 0, 1], [2, 0, 1], [2, 3, 1]],
        volumeRange: [10, 20],
        volumeOrigin: [1, 2, 3],
        pickHint: '旧提示',
        measureLabel: '面积 3.000 m²',
      }),
      keep: true,
    }
    stopMeasure(value)
    assert.equal(value.measure, false)
    assert.equal(value.measureMode, 'distance')
    assert.deepEqual(value.picks, [])
    assert.deepEqual(value.volumeRange, [])
    assert.equal(value.volumeOrigin, null)
    assert.equal(value.pickHint, '')
    assert.equal(value.measureLabel, '')
    assert.equal(value.keep, true)
  }
})

test('整段取当前巷段首末断面里程，缺少两个可比较断面时为空', () => {
  assert.deepEqual(wholeVolumeRange(stations), [0, 30])
  assert.deepEqual(wholeVolumeRange([{ s: 2 }]), [])
  assert.deepEqual(wholeVolumeRange([]), [])
  assert.deepEqual(wholeVolumeRange([{ s: 4 }, { s: 4 }]), [])
  assert.deepEqual(wholeVolumeRange([{ s: 0 }, { s: Number.NaN }]), [])
  assert.notEqual(wholeVolumeRange(stations), stations)
})

test('范围有效性要求两端都是当前巷段断面里程，且起点早于终点', () => {
  assert.equal(isValidVolumeRange([0, 30], stations), true)
  assert.equal(isValidVolumeRange([10, 20], stations), true)
  assert.equal(isValidVolumeRange([0, 25], stations), false)
  assert.equal(isValidVolumeRange([20, 10], stations), false)
  assert.equal(isValidVolumeRange([10, 10], stations), false)
  assert.equal(isValidVolumeRange([10], stations), false)
  assert.equal(isValidVolumeRange([], stations), false)
  assert.equal(isValidVolumeRange([0, Number.NaN], stations), false)
  assert.equal(isValidVolumeRange(undefined, stations), false)
  assert.equal(isWholeVolumeRange([0, 30], stations), true)
  assert.equal(isWholeVolumeRange([10, 20], stations), false)
  assert.equal(isWholeVolumeRange([0, 30], stations.slice(0, 2)), false)
})

test('面板调整起点时保留更晚终点，否则从新起点等待终点，并清掉旧提示标签', () => {
  const value = state({
    measureMode: 'volume',
    volumeRange: [10, 30],
    volumeOrigin: [1, 2, 3],
    measureLabel: '采方体积 5.000 m³',
    pickHint: '旧提示',
  })
  const previous = value.volumeRange
  chooseVolumeStart(value, stations, 20)
  assert.deepEqual(value.volumeRange, [20, 30])
  assert.notEqual(value.volumeRange, previous)
  assert.equal(value.pickHint, '')
  assert.equal(value.measureLabel, '')
  assert.equal(value.volumeOrigin, null)

  chooseVolumeStart(value, stations, 30)
  assert.deepEqual(value.volumeRange, [30])
  chooseVolumeStart(value, stations, 15)
  assert.deepEqual(value.volumeRange, [30])
})

test('面板调整终点仅接受晚于起点的断面，否则回到等待终点状态', () => {
  const value = state({
    measureMode: 'volume',
    volumeRange: [10, 20],
    volumeOrigin: [1, 2, 3],
    measureLabel: '采方体积 5.000 m³',
    pickHint: '旧提示',
  })
  chooseVolumeEnd(value, stations, 30)
  assert.deepEqual(value.volumeRange, [10, 30])
  assert.equal(value.pickHint, '')
  assert.equal(value.measureLabel, '')
  assert.equal(value.volumeOrigin, null)

  chooseVolumeEnd(value, stations, 10)
  assert.deepEqual(value.volumeRange, [10])
  chooseVolumeEnd(value, stations, 15)
  assert.deepEqual(value.volumeRange, [10])
  chooseVolumeEnd(value, stations, 30)
  assert.deepEqual(value.volumeRange, [10, 30])
  chooseVolumeEnd(value, stations, 20)
  assert.deepEqual(value.volumeRange, [10, 20])

  const waiting = state({ measureMode: 'volume', volumeRange: [30], measureLabel: '旧标签', pickHint: '旧提示' })
  chooseVolumeEnd(waiting, stations, 20)
  assert.deepEqual(waiting.volumeRange, [30])
  assert.equal(waiting.measureLabel, '')
  assert.equal(waiting.pickHint, '')

  const empty = state({ measureMode: 'volume', volumeRange: [], measureLabel: '旧标签', pickHint: '旧提示' })
  chooseVolumeEnd(empty, stations, 20)
  assert.deepEqual(empty.volumeRange, [])
  assert.equal(empty.measureLabel, '旧标签')
})

test('一键整段恢复当前巷段首末断面，并清空旧提示与旧标签', () => {
  const value = state({
    measureMode: 'volume',
    volumeRange: [10, 20],
    volumeOrigin: [1, 2, 3],
    measureLabel: '采方体积 5.000 m³',
    pickHint: '旧提示',
  })
  const previous = value.volumeRange
  resetVolumeRange(value, stations)
  assert.deepEqual(value.volumeRange, [0, 30])
  assert.notEqual(value.volumeRange, previous)
  assert.equal(value.pickHint, '')
  assert.equal(value.measureLabel, '')
  assert.equal(value.volumeOrigin, null)

  const alreadyWhole = state({ measureMode: 'volume', volumeRange: [0, 30], measureLabel: '采方体积 5.000 m³' })
  const before = alreadyWhole.volumeRange
  resetVolumeRange(alreadyWhole, stations)
  assert.deepEqual(alreadyWhole.volumeRange, [0, 30])
  assert.notEqual(alreadyWhole.volumeRange, before)
  assert.equal(alreadyWhole.measureLabel, '')
})

test('重选回到自动模式，清空范围、起点、提示与标签但保留当前巷段', () => {
  const value = state({
    measureMode: 'volume',
    volumeRange: [10, 20],
    volumeOrigin: [1, 2, 3],
    measureLabel: '采方体积 5.000 m³',
    pickHint: '旧提示',
  })
  const context = { ...value, route: 2, routeFocus: 4, clip: false }
  clearVolumeSelection(context)
  assert.deepEqual(context.volumeRange, [])
  assert.equal(context.volumeOrigin, null)
  assert.equal(context.measureLabel, '')
  assert.equal(context.pickHint, '')
  assert.equal(context.route, 2)
  assert.equal(context.routeFocus, 4)
  assert.equal(context.clip, false)
})

test('手动选择分析巷段关闭剖切、递增定位信号，并在体积模式整段重算', () => {
  const routes = [
    { stations: [{ s: 0 }, { s: 10 }, { s: 20 }] },
    { stations: [{ s: 5 }, { s: 15 }, { s: 25 }, { s: 35 }] },
  ]
  const value: AnalysisRouteState = {
    ...state({ measureMode: 'volume', volumeRange: [10, 20] }),
    volumeOrigin: [1, 2, 3],
    measureLabel: '采方体积 5.000 m³',
    pickHint: '旧提示',
    route: 0,
    routeFocus: 0,
    clip: true,
  }
  assert.equal(selectAnalysisRoute(value, routes, 1), true)
  assert.equal(value.route, 1)
  assert.equal(value.routeFocus, 1)
  assert.equal(value.clip, false)
  assert.deepEqual(value.volumeRange, [5, 35])
  assert.equal(value.volumeOrigin, null)
  assert.equal(value.measureLabel, '')
  assert.equal(value.pickHint, '')

  // 从占位项手动选回原本就在的巷段也要定位并恢复整段。
  value.volumeRange = [15, 25]
  value.volumeOrigin = [4, 5, 6]
  const previous = value.volumeRange
  assert.equal(selectAnalysisRoute(value, routes, 1), true)
  assert.equal(value.routeFocus, 2)
  assert.deepEqual(value.volumeRange, [5, 35])
  assert.notEqual(value.volumeRange, previous)
  assert.equal(value.volumeOrigin, null)
})

test('非体积量测时手动选择巷段仅定位整巷，不破坏已有距离面积状态', () => {
  const routes = [
    { stations: [{ s: 0 }, { s: 10 }, { s: 20 }] },
    { stations: [{ s: 5 }, { s: 15 }, { s: 25 }] },
  ]
  const picks: LocalPoint[] = [[0, 0, 1], [2, 2, 2]]
  const value: AnalysisRouteState = {
    ...state({ measureMode: 'area', picks, pickHint: '面积提示', measureLabel: '面积 3.000 m²' }),
    route: 0,
    routeFocus: 3,
    clip: true,
  }
  assert.equal(selectAnalysisRoute(value, routes, 1), true)
  assert.equal(value.route, 1)
  assert.equal(value.routeFocus, 4)
  assert.equal(value.clip, false)
  assert.deepEqual(value.picks, picks)
  assert.equal(value.pickHint, '面积提示')
  assert.equal(value.measureLabel, '面积 3.000 m²')
  assert.deepEqual(value.volumeRange, [])
  assert.equal(value.volumeOrigin, null)

  const untouched = { ...value, route: 1, routeFocus: 4, clip: true }
  assert.equal(selectAnalysisRoute(untouched, routes, 9), false)
  assert.equal(untouched.route, 1)
  assert.equal(untouched.routeFocus, 4)
  assert.equal(untouched.clip, true)
})

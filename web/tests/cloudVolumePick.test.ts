import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Station } from '../src/cloud.ts'
import {
  matchVolumeEnd,
  matchVolumeEndpoint,
  matchVolumeStart,
  nearestVolumeStation,
  volumeRouteCandidates,
  volumeStationDistance,
  volumeStationLimit,
  type VolumeRoute,
} from '../src/cloudVolumePick.ts'

function stationAt(
  s: number,
  east: number,
  north: number,
  right: [number, number],
  overrides: Partial<Station> = {},
): Station {
  return {
    s, valid: true, reason: '', area: 4, width: 2, height: 2,
    center: [east, north, 1], right,
    outline: [[-1, -1], [1, -1], [1, 1], [-1, 1]],
    previous: [], count: 4,
    ...overrides,
  }
}

/** 沿北向延伸的直巷：断面在北=s，轮廓在东西向展开。 */
function northRoute(east = 0, length = 6): VolumeRoute {
  return { stations: Array.from({ length }, (_, s) => stationAt(s, east, s, [1, 0])) }
}

/** 沿东向延伸的直巷：断面在东=s，轮廓在南北向展开，与 northRoute(0) 在原点交叉。 */
function eastRoute(north = 0, length = 6): VolumeRoute {
  return { stations: Array.from({ length }, (_, s) => stationAt(s, s, north, [0, 1])) }
}

/** 断面跨度报告为 4m 的直巷（拾取距离上限 3m），用于复现宽阈值误连。 */
function wideNorthRoute(east: number, length = 6): VolumeRoute {
  return {
    stations: Array.from({ length }, (_, s) => (
      stationAt(s, east, s, [1, 0], { width: 4, height: 4 })
    )),
  }
}

test('近邻断面按点到真实轮廓线的距离挑选，跳过无效/缺测断面', () => {
  const stations = northRoute().stations
  const nearStart = nearestVolumeStation([1, 0.3, 1], stations)
  assert.ok(nearStart)
  assert.equal(nearStart.station.s, 0)
  assert.equal(nearStart.index, 0)
  assert.ok(Math.abs(nearStart.distance - 0.3) < 1e-9)

  const nearNext = nearestVolumeStation([1, 0.7, 1], stations)
  assert.ok(nearNext)
  assert.equal(nearNext.station.s, 1)

  const missing = stationAt(2, 0, 2, [1, 0], {
    valid: false, reason: '采样不足', center: null, outline: [],
  })
  assert.equal(volumeStationDistance([1, 2, 1], missing), Number.POSITIVE_INFINITY)
  const withGap = [stationAt(0, 0, 0, [1, 0]), stationAt(1, 0, 1, [1, 0]), missing, stationAt(3, 0, 3, [1, 0])]
  const skipped = nearestVolumeStation([1, 2, 1], withGap)
  assert.ok(skipped)
  assert.notEqual(skipped.station.s, 2)
})

test('第一击在全部巷段中匹配最近可信断面，不受当前 route 限制', () => {
  const routes = [northRoute(0), northRoute(20)]
  const matched = matchVolumeStart([21, 0.3, 1], routes)
  assert.equal(matched.ok, true)
  if (matched.ok) {
    assert.equal(matched.routeIndex, 1)
    assert.equal(matched.station.s, 0)
    assert.equal(matched.index, 0)
  }

  // 当前 route 缺省为 0，也允许匹配到其他巷段。
  const candidates = volumeRouteCandidates([21, 0.3, 1], routes)
  assert.equal(candidates[0]?.routeIndex, 1)
  assert.equal(candidates[0]?.credible, true)
  assert.equal(candidates[1]?.credible, false)

  const tooFar = matchVolumeStart([100, 0.3, 1], routes)
  assert.equal(tooFar.ok, false)
  if (!tooFar.ok) assert.match(tooFar.hint, /过远|缺测/)
})

test('断面匹配同时给出 stations 数组下标与断面里程，供选择断面定位使用', () => {
  const route: VolumeRoute = {
    stations: [
      stationAt(0, 0, 0, [1, 0]),
      stationAt(5, 0, 5, [1, 0]),
      stationAt(9, 0, 9, [1, 0]),
    ],
  }
  const match = matchVolumeStart([1, 5.3, 1], [route])
  assert.equal(match.ok, true)
  if (match.ok) {
    assert.equal(match.index, 1, 'index 是断面在 stations 数组中的下标')
    assert.equal(match.station.s, 5, '断面里程仍保存在断面对象上')
  }
})

test('起点靠近两条巷段的歧义由第二击联合识别纠正到共同可信巷段', () => {
  const routes = [northRoute(0), eastRoute(0)]
  // [1,1,1] 同时在两条巷段的断面上，第一击按最近距离取 route 0。
  const start = matchVolumeStart([1, 1, 1], routes)
  assert.equal(start.ok, true)
  if (start.ok) assert.equal(start.routeIndex, 0)

  const candidates = volumeRouteCandidates([1, 1, 1], routes)
  assert.equal(candidates.length, 2)
  assert.ok(candidates.every((item) => item.credible && Math.abs(item.distance) < 1e-9))

  // 第二击 [4,1,1] 只落在东向巷段上；联合识别应选 route 1 并给出同一段两端。
  const end = matchVolumeEnd([1, 1, 1], [4, 1, 1], routes)
  assert.equal(end.ok, true)
  if (end.ok) {
    assert.equal(end.routeIndex, 1)
    assert.deepEqual(end.range, [1, 4])
    assert.equal(end.first.station.s, 1)
    assert.equal(end.second.station.s, 4)
  }

  // 两条都可信但距离明显不同时，仍按两点合距离选择更可信的那条，不误报歧义。
  const preferred = matchVolumeEnd([1, 1, 1], [1, 2, 1], routes)
  assert.equal(preferred.ok, true)
  if (preferred.ok) assert.equal(preferred.routeIndex, 0)
})

test('联合识别：反向两端会排序，明确属于不同巷道不会强行连通', () => {
  const routes = [northRoute(0), northRoute(20)]
  const reversed = matchVolumeEnd([1, 4.3, 1], [1, 0.3, 1], [northRoute(0)])
  assert.equal(reversed.ok, true)
  if (reversed.ok) {
    assert.deepEqual(reversed.range, [0, 4], '区间应始终按里程升序')
    assert.equal(reversed.first.station.s, 4)
    assert.equal(reversed.second.station.s, 0)
  }

  const different = matchVolumeEnd([1, 0.3, 1], [21, 0.3, 1], routes)
  assert.equal(different.ok, false)
  if (!different.ok) assert.match(different.hint, /不在同一条可信巷道/)
  if (!different.ok) assert.match(different.hint, /分段测量/)

  const tooFarEnd = matchVolumeEnd([1, 0.3, 1], [100, 0.3, 1], [northRoute(0)])
  assert.equal(tooFarEnd.ok, false)
  if (!tooFarEnd.ok) assert.match(tooFarEnd.hint, /终点/)
  if (!tooFarEnd.ok) assert.match(tooFarEnd.hint, /过远|缺测/)
})

test('联合识别：同一断面提示重选，双巷段同样可信时报告歧义', () => {
  const same = matchVolumeEnd([1, 0.3, 1], [1, 0.5, 1], [northRoute(0)])
  assert.equal(same.ok, false)
  if (!same.ok) assert.match(same.hint, /同一断面/)

  // 两条几何重合的巷段让两点对两条巷段都同样可信，无法判断应归到哪一条。
  const ambiguous = matchVolumeEnd([1, 0.3, 1], [1, 4.3, 1], [northRoute(0), northRoute(0)])
  assert.equal(ambiguous.ok, false)
  if (!ambiguous.ok) {
    assert.match(ambiguous.hint, /多条可信巷道/)
    assert.match(ambiguous.hint, /无法判断/)
  }
})

test('相邻两巷：一端明确落在另一巷时，宽阈值内的旧巷不得被强行连通（双向）', () => {
  const routes = [wideNorthRoute(0), wideNorthRoute(3)]
  // 第一点在巷段 A 的墙面、不属于 B 的宽阈值；但到 B 仍有一段距离。
  const onA = [-1, 1.3, 1]
  // 第二点在巷段 B 的墙面；它到 A 的 1.04m 仍在 A 的 3m 宽阈值内。
  const onB = [2, 1.3, 1]

  const candidatesA = volumeRouteCandidates(onA, routes)
  assert.equal(candidatesA[0]?.routeIndex, 0)
  assert.ok(candidatesA[0]!.credible)
  assert.equal(candidatesA.find((item) => item.routeIndex === 1)?.credible, false)

  const candidatesB = volumeRouteCandidates(onB, routes)
  assert.equal(candidatesB[0]?.routeIndex, 1)
  assert.ok(candidatesB[0]!.credible)
  const staleRoute = candidatesB.find((item) => item.routeIndex === 0)
  assert.ok(staleRoute?.credible, '反例前提：第二点到 A 的宽阈值仍判为可信')
  assert.ok(
    staleRoute!.distance - candidatesB[0]!.distance > 0.5,
    '但第二点离自己最近可信候选明显更远，不能参与联合',
  )

  const forward = matchVolumeEnd(onA, onB, routes)
  assert.equal(forward.ok, false, 'A→B 不应被误判为同一巷段')
  if (!forward.ok) {
    assert.match(forward.hint, /不在同一条可信巷道/)
    assert.match(forward.hint, /分段测量/)
  }

  const reverse = matchVolumeEnd(onB, onA, routes)
  assert.equal(reverse.ok, false, 'B→A 也不应被误判为同一巷段')
  if (!reverse.ok) assert.match(reverse.hint, /不在同一条可信巷道/)
})

test('交叉口附近小距离模糊的两条候选都保留，由另一端明确匹配来消歧', () => {
  const routes = [northRoute(0), eastRoute(0)]
  // 该点离两条巷段的断面轮廓都很近（都在 0.3m 内），且两者差值小于 0.5m。
  const ambiguous = [1.2, 1.05, 1]
  const candidates = volumeRouteCandidates(ambiguous, routes)
  assert.equal(candidates.length, 2)
  assert.ok(candidates.every((item) => item.credible))
  assert.ok(candidates[1]!.distance - candidates[0]!.distance < 0.5)

  const end = matchVolumeEnd(ambiguous, [4, 1, 1], routes)
  assert.equal(end.ok, true)
  if (end.ok) {
    assert.equal(end.routeIndex, 1, '第二点只可信东向巷段，应消歧到该巷段')
    assert.deepEqual(end.range, [1, 4])
  }
})

test('手动只有一个起点时，可在当前巷段内匹配终点；上限仍按断面跨度', () => {
  const stations = northRoute(0).stations
  const endpoint = matchVolumeEndpoint([1, 0.3, 1], stations)
  assert.ok(endpoint)
  assert.equal(endpoint.station.s, 0)
  assert.equal(matchVolumeEndpoint([100, 0.3, 1], stations), null)

  assert.equal(volumeStationLimit(stationAt(0, 0, 0, [1, 0])), 1.5)
  assert.equal(volumeStationLimit(stationAt(0, 0, 0, [1, 0], { width: 6, height: 2 })), 4.5)
  assert.equal(volumeStationLimit(stationAt(0, 0, 0, [1, 0], { width: null, height: null })), 1.5)
})

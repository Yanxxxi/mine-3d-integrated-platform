import { test } from 'node:test'
import assert from 'node:assert/strict'
import { measureRegion } from '../src/regionMeasure.ts'
import type { LocalPoint } from '../src/measure.ts'

function close(actual: number, expected: number, tolerance = 1e-9): void {
  const scale = Math.max(1, Math.abs(actual), Math.abs(expected))
  assert.ok(
    Math.abs(actual - expected) <= tolerance * scale,
    `期望 ${expected}，实际 ${actual}（容差 ${tolerance * scale}）`,
  )
}

test('水平矩形：面积、水平投影、闭合周长与反向点序', () => {
  const rectangle: LocalPoint[] = [[10, 20, 5], [14, 20, 5], [14, 23, 5], [10, 23, 5]]
  const forward = measureRegion(rectangle)
  close(forward.area, 12)
  close(forward.horizontal, 12)
  close(forward.perimeter, 14)
  assert.equal(forward.area, forward.horizontal)
  const reversed = measureRegion([...rectangle].reverse())
  close(reversed.area, 12)
  close(reversed.horizontal, 12)
  close(reversed.perimeter, 14)
})

test('三角形与凹多边形使用同一个闭合边界', () => {
  const triangle = measureRegion([[0, 0, 0], [3, 0, 0], [0, 4, 0]])
  close(triangle.area, 6)
  close(triangle.horizontal, 6)
  close(triangle.perimeter, 12)

  const concave = measureRegion([[0, 0, 0], [4, 0, 0], [4, 1, 0], [1, 1, 0], [1, 4, 0], [0, 4, 0]])
  close(concave.area, 7)
  close(concave.horizontal, 7)
  close(concave.perimeter, 16)
})

test('任意朝向斜面由平移后的 Newell 矢量得到空间面积', () => {
  // z = 2x + 3y + 10；XY 上为 2×3 的矩形。法向比例 (-2, -3, 1)。
  const sloped: LocalPoint[] = [[1, -2, 6], [3, -2, 10], [3, 1, 19], [1, 1, 15]]
  const result = measureRegion(sloped)
  close(result.area, 6 * Math.sqrt(14))
  close(result.horizontal, 6)
  close(result.perimeter, 4 * Math.sqrt(5) + 6 * Math.sqrt(10))
  assert.ok(result.area > result.horizontal)
  const withHorizontalCheck = measureRegion(sloped, true)
  close(withHorizontalCheck.area, result.area)
  close(withHorizontalCheck.horizontal, result.horizontal)
})

test('竖面面积不受水平投影为零影响；水平投影检查会拒绝竖面', () => {
  const vertical: LocalPoint[] = [[7, 0, 0], [7, 4, 0], [7, 4, 3], [7, 0, 3]]
  const result = measureRegion(vertical)
  close(result.area, 12)
  assert.equal(result.horizontal, 0)
  close(result.perimeter, 14)
  const reversed = measureRegion([...vertical].reverse())
  close(reversed.area, 12)
  assert.equal(reversed.horizontal, 0)
  assert.throws(() => measureRegion(vertical, true), /水平面退化|水平投影/)
})

test('自交、非相邻边接触与共线折返均报错', () => {
  // 两条非相邻边 BC 与 DA 相交，且两侧围成的有向面积并不抵消。
  const bowTie: LocalPoint[] = [[0, 0, 0], [5, 0, 0], [0, 2, 0], [3, 4, 0]]
  assert.throws(() => measureRegion(bowTie), /自交/)
  assert.throws(() => measureRegion([...bowTie].reverse()), /自交/)
  // 镜像对称的蝴蝶结有向面积恰好抵消；仍必须作为自交/退化报错。
  const symmetricBowTie: LocalPoint[] = [[0, 0, 0], [2, 0, 0], [0, 2, 0], [2, 2, 0]]
  assert.throws(() => measureRegion(symmetricBowTie), /自交|退化/)
  // 竖面上的蝴蝶结要走 YZ 主轴投影检查，而不是只看 XY。
  const verticalBowTie: LocalPoint[] = [[0, 0, 0], [0, 5, 0], [0, 0, 2], [0, 3, 4]]
  assert.throws(() => measureRegion(verticalBowTie), /自交/)
  // 顶点 D 落在非相邻边 AB 上。
  const touch: LocalPoint[] = [[0, 0, 0], [4, 0, 0], [4, 4, 0], [2, 0, 0], [0, 4, 0]]
  assert.throws(() => measureRegion(touch), /自交/)
  // 相邻边共线，但由 B 沿原路折返，边界重叠。
  const backtrack: LocalPoint[] = [[0, 0, 0], [2, 0, 0], [1, 0, 0], [1, 2, 0]]
  assert.throws(() => measureRegion(backtrack), /自交|重叠/)
})

test('点数不足、退化、重复点、非有限值均给出中文错误', () => {
  assert.throws(() => measureRegion([[0, 0, 0], [1, 0, 0]]), /至少需要 3 个点/)
  assert.throws(() => measureRegion([[0, 0, 0], [1, 1, 1], [2, 2, 2]]), /退化/)
  const repeated: LocalPoint[] = [[0, 0, 0], [1, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]]
  assert.throws(() => measureRegion(repeated), /重复点/)
  const closedAgain: LocalPoint[] = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0], [0, 0, 0]]
  assert.throws(() => measureRegion(closedAgain), /重复点/)
  for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    assert.throws(() => measureRegion([[0, 0, 0], [1, 0, bad], [0, 1, 0]]), /非有限值/)
    assert.throws(() => measureRegion([[0, 0, 0], [1, 0, 0], [0, 1, bad]]), /非有限值/)
  }
})

import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as THREE from 'three'
import {
  appendPick,
  collectScreenCandidates,
  pickCloudPoint,
  pickDistance,
  pickToWorld,
  pointCoverageHalfSize,
  pointLocalCoordinates,
  pointerFrontLayer,
} from '../src/cloudPick.ts'

/** 每条记录 16 字节：局部 XYZ float32 小端 + RGBA8。 */
function pointsBuffer(points: number[][]): ArrayBuffer {
  const buffer = new ArrayBuffer(points.length * 16)
  const view = new DataView(buffer)
  points.forEach((point, index) => {
    for (let c = 0; c < 3; c += 1) view.setFloat32(index * 16 + c * 4, point[c]!, true)
    view.setUint8(index * 16 + 12, 200)
    view.setUint8(index * 16 + 15, 255)
  })
  return buffer
}

function camera(): THREE.PerspectiveCamera {
  const value = new THREE.PerspectiveCamera(60, 1, 0.1, 100)
  value.position.set(0, 0, 5)
  value.lookAt(0, 0, 0)
  value.updateMatrixWorld()
  value.updateProjectionMatrix()
  return value
}

function pixelOf(local: number[], cam: THREE.PerspectiveCamera, width = 200, height = 200): [number, number] {
  const projected = new THREE.Vector3(local[0], local[2], -local[1]!).project(cam)
  return [(projected.x * 0.5 + 0.5) * width, (0.5 - projected.y * 0.5) * height]
}

test('从原始 16 字节点缓冲区读取精确局部坐标，越界抛错', () => {
  const buffer = pointsBuffer([[12.25, -7.5, 3.125], [0, 1, 2]])
  assert.deepEqual(pointLocalCoordinates(buffer, 0), [12.25, -7.5, 3.125])
  assert.deepEqual(pointLocalCoordinates(buffer, 1), [0, 1, 2])
  assert.throws(() => pointLocalCoordinates(buffer, -1), RangeError)
  assert.throws(() => pointLocalCoordinates(buffer, 2), RangeError)
})

test('透视屏幕吸附：点击处最近的点优先，同像素则更近的点优先', () => {
  const cam = camera()
  const buffer = pointsBuffer([[0, 0, 0], [0.5, 0, 0]])
  const a = pixelOf([0, 0, 0], cam)
  const b = pixelOf([0.5, 0, 0], cam)
  assert.equal(pickCloudPoint({ buffer, count: 2, camera: cam, width: 200, height: 200, x: a[0], y: a[1], radius: 10 }), 0)
  assert.equal(pickCloudPoint({ buffer, count: 2, camera: cam, width: 200, height: 200, x: b[0] - 4, y: b[1], radius: 10 }), 1)

  // 两条记录投影到同一像素；把远的点放前面，仍应返回深度更近的索引 1。
  const sameLine = pointsBuffer([[0, 2, 0], [0, 0, 0]])
  assert.equal(pickCloudPoint({ buffer: sameLine, count: 2, camera: cam, width: 200, height: 200, x: 100, y: 100, radius: 8 }), 1)
})

test('同像素前后两点：后点更靠近鼠标，前点按渲染点径覆盖后优先吸附', () => {
  const cam = camera()
  const front = [0, 0, 0] // 世界 (0, 0, 0)，视深 5
  const back = [0.025, 2, 0] // 世界 (0.025, 0, -2)，视深 7；投影在右方约 0.62 CSS 像素
  const buffer = pointsBuffer([front, back])
  const click = pixelOf(back, cam)
  const frontPixel = pixelOf(front, cam)
  const offset = click[0] - frontPixel[0]
  assert.ok(offset > 0.5 && offset < 0.825, `后点应只比前点偏 ${offset} 像素`)

  const candidates = collectScreenCandidates(buffer, 2, cam, 200, 200, click[0], click[1], 8)
  assert.equal(candidates[0]!.index, 1, '仅按屏幕距离时后点更近')
  assert.equal(candidates[0]!.distanceSq < candidates[1]!.distanceSq, true)
  assert.deepEqual(
    pointerFrontLayer(candidates, click[0], click[1], 1.65, 1).map((index) => candidates[index]!.index),
    [0],
  )
  assert.deepEqual(
    pointerFrontLayer(candidates, click[0], click[1], 0.6, 1).map((index) => candidates[index]!.index),
    [1],
  )

  const options = { buffer, count: 2, camera: cam, width: 200, height: 200, x: click[0], y: click[1], radius: 8 }
  // 旧逻辑会返回后点索引 1；点径 1.65 CSS 像素的前点方块盖住后点中心，必须返回前点 0。
  assert.equal(pickCloudPoint({ ...options, pointSize: 1.65, pixelRatio: 1 }), 0)
  // 点径缩小到不覆盖后点中心时，后点本身可见，仍按屏幕距离吸附到 1。
  assert.equal(pickCloudPoint({ ...options, pointSize: 0.6, pixelRatio: 1 }), 1)
})

test('高 DPI 下按设备像素点径换算回 CSS 覆盖范围，拾取结果与 DPR=1 一致', () => {
  assert.equal(pointCoverageHalfSize(1.65, 1), 0.825)
  assert.equal(pointCoverageHalfSize(1.65, 1.75), 0.825)
  assert.equal(pointCoverageHalfSize(1.65, 2), 0.825)
  // gl_PointSize 最小 1 设备像素：DPR=2 时 0.4 CSS 像素点只覆盖 0.25 CSS 像素半宽。
  assert.equal(pointCoverageHalfSize(0.4, 1), 0.5)
  assert.equal(pointCoverageHalfSize(0.4, 2), 0.25)

  const cam = camera()
  const buffer = pointsBuffer([[0, 0, 0], [0.025, 2, 0]])
  const click = pixelOf([0.025, 2, 0], cam)
  for (const pixelRatio of [1, 1.5, 1.75, 2, 3]) {
    assert.equal(pickCloudPoint({
      buffer, count: 2, camera: cam, width: 200, height: 200, x: click[0], y: click[1],
      radius: 8, pointSize: 1.65, pixelRatio,
    }), 0, `DPR=${pixelRatio} 时前点仍应覆盖同像素后点`)
  }
})

test('视锥外的点不参与吸附或点云自遮挡', () => {
  const cam = camera()
  // 世界 x=3.2 在 z=0 处 NDC x≈1.11，投影到 200px 宽画布的 x≈210.8；屏幕外但距边缘点击点只有约 12.8px。
  const outsideRight = pointsBuffer([[3.2, 0, 0]])
  const outsidePixel = pixelOf([3.2, 0, 0], cam)
  assert.ok(outsidePixel[0] > 200)
  assert.equal(collectScreenCandidates(outsideRight, 1, cam, 200, 200, 198, 100, 20).length, 0)
  assert.equal(pickCloudPoint({
    buffer: outsideRight, count: 1, camera: cam, width: 200, height: 200, x: 198, y: 100, radius: 20,
  }), null)

  // 相机近/远裁剪面之外，投影中心即使正好落在点击像素，也不可见。
  const nearOutside = pointsBuffer([[0, -4.95, 0]]) // 世界 z=4.95，距相机 0.05m < near 0.1m
  const farOutside = pointsBuffer([[0, 200, 0]]) // 世界 z=-200，距相机 205m > far 100m
  for (const buffer of [nearOutside, farOutside]) {
    assert.equal(collectScreenCandidates(buffer, 1, cam, 200, 200, 100, 100, 8).length, 0)
    assert.equal(pickCloudPoint({
      buffer, count: 1, camera: cam, width: 200, height: 200, x: 100, y: 100, radius: 8,
    }), null)
  }
})

test('遮挡：被不透明平面挡住的点不可拾取，平面之前的点正常拾取', () => {
  const cam = camera()
  const behind = pointsBuffer([[0, 0, 0]])
  const occluder = new THREE.Mesh(
    new THREE.PlaneGeometry(20, 20),
    new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }),
  )
  occluder.position.set(0, 0, 2)
  occluder.updateMatrixWorld(true)
  assert.equal(pickCloudPoint({
    buffer: behind, count: 1, camera: cam, width: 200, height: 200, x: 100, y: 100,
    radius: 8, occluders: [occluder],
  }), null)
  assert.equal(pickCloudPoint({
    buffer: behind, count: 1, camera: cam, width: 200, height: 200, x: 100, y: 100, radius: 8,
  }), 0)

  // 局部北 -3 → 世界 z=+3，在 z=2 的遮挡平面之前，仍可见。
  const inFront = pointsBuffer([[0, -3, 0]])
  assert.equal(pickCloudPoint({
    buffer: inFront, count: 1, camera: cam, width: 200, height: 200, x: 100, y: 100,
    radius: 8, occluders: [occluder],
  }), 0)

  // 近处遮挡物边缘外、吸附半径内仍有可见点时，继续寻找而不漏掉。
  const mixed = pointsBuffer([[0, 0, 0], [1, 0, 0]])
  const block = new THREE.Mesh(new THREE.PlaneGeometry(0.4, 20), new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }))
  block.position.set(0, 0, 2)
  block.updateMatrixWorld(true)
  assert.equal(pickCloudPoint({
    buffer: mixed, count: 2, camera: cam, width: 200, height: 200, x: 100, y: 100,
    radius: 60, occluders: [block],
  }), 1)
  occluder.geometry.dispose()
  ;(occluder.material as THREE.Material).dispose()
  block.geometry.dispose()
  ;(block.material as THREE.Material).dispose()
})

test('剖切：与渲染一致的世界裁剪平面过滤点，剖面外的近点自动让位', () => {
  const cam = camera()
  const buffer = pointsBuffer([[0, 0, 0], [1, 0, 0]])
  const b = pixelOf([1, 0, 0], cam)
  const keepLeft = new THREE.Plane(new THREE.Vector3(-1, 0, 0), 0) // x <= 0
  const keepRight = new THREE.Plane(new THREE.Vector3(1, 0, 0), 0) // x >= 0
  assert.equal(pickCloudPoint({
    buffer, count: 2, camera: cam, width: 200, height: 200, x: b[0], y: b[1], radius: 60,
  }), 1)
  assert.equal(pickCloudPoint({
    buffer, count: 2, camera: cam, width: 200, height: 200, x: b[0], y: b[1], radius: 60,
    clippingPlanes: [keepLeft],
  }), 0)
  assert.equal(pickCloudPoint({
    buffer, count: 2, camera: cam, width: 200, height: 200, x: b[0], y: b[1], radius: 60,
    clippingPlanes: [keepRight],
  }), 1)
  assert.deepEqual(
    collectScreenCandidates(buffer, 2, cam, 200, 200, b[0], b[1], 60, [keepLeft]).map((item) => item.index),
    [0],
  )
})

test('未命中返回 null，且点击半径之外不吸附', () => {
  const cam = camera()
  const buffer = pointsBuffer([[0, 0, 0]])
  assert.equal(pickCloudPoint({ buffer, count: 1, camera: cam, width: 200, height: 200, x: 100, y: 100, radius: 8 }), 0)
  assert.equal(pickCloudPoint({ buffer, count: 1, camera: cam, width: 200, height: 200, x: 150, y: 150, radius: 8 }), null)
  assert.equal(pickCloudPoint({ buffer, count: 0, camera: cam, width: 200, height: 200, x: 100, y: 100, radius: 8 }), null)
})

test('第三个点重新起点，距离与局部到世界转换符合约定', () => {
  const p1: [number, number, number] = [0, 0, 0]
  const p2: [number, number, number] = [3, 4, 0]
  const p3: [number, number, number] = [9, 9, 9]
  assert.deepEqual(appendPick([], p1), [p1])
  assert.deepEqual(appendPick([p1], p2), [p1, p2])
  assert.deepEqual(appendPick([p1, p2], p3), [p3])
  const original = [p1, p2]
  appendPick(original, p3)
  assert.deepEqual(original, [p1, p2])
  assert.equal(pickDistance(p1, p2), 5)
  assert.equal(pickDistance(p1, [0, 0, 2]), 2)
  assert.deepEqual(pickToWorld(p1).toArray(), [0, 0, 0])
  assert.deepEqual(pickToWorld(p2).toArray(), [3, 0, -4])
})

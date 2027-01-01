import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as THREE from 'three'
import type { Cloud } from '../src/cloud.ts'
import { buildCloud, cloudClippingPlanes, cloudState } from '../src/cloudScene.ts'

function pointsBuffer(points: number[][]): ArrayBuffer {
  const buffer = new ArrayBuffer(points.length * 16)
  const view = new DataView(buffer)
  points.forEach((point, index) => {
    for (let c = 0; c < 3; c += 1) view.setFloat32(index * 16 + c * 4, point[c]!, true)
    view.setUint8(index * 16 + 12, 180)
    view.setUint8(index * 16 + 13, 200)
    view.setUint8(index * 16 + 14, 220)
    view.setUint8(index * 16 + 15, 255)
  })
  return buffer
}

function surfaceBuffer(): ArrayBuffer {
  const vertices = [[0, 0, -3], [4, 0, -3], [4, 4, -1], [0, 0, -2]]
  const indices = [0, 1, 2, 0, 2, 3]
  const buffer = new ArrayBuffer(8 + vertices.length * 12 + indices.length * 4)
  const view = new DataView(buffer)
  view.setUint32(0, vertices.length, true)
  view.setUint32(4, indices.length / 3, true)
  let offset = 8
  for (const vertex of vertices) {
    for (const value of vertex) {
      view.setFloat32(offset, value, true)
      offset += 4
    }
  }
  for (const index of indices) {
    view.setUint32(offset, index, true)
    offset += 4
  }
  return buffer
}

function station(s: number): Record<string, unknown> {
  return {
    s, valid: true, reason: '', area: 2.5, width: 2.2, height: 2,
    center: [0, s, -2], right: [1, 0], outline: [[-1, 0], [-1, 2], [1, 2], [1, 0]],
    previous: [], count: 4,
  }
}

function fakeCloud(overrides: Record<string, unknown> = {}): Cloud {
  const survey = {
    filename: 'sample.las', candidates: 1, rgb: false, minimum: 0, maximum: 10, count: 3,
    bounds: [[0, 0, -6], [4, 4, 1]], routes: [{ name: '测试巷段', stations: [station(0), station(1), station(2)] }],
    reference: false,
  }
  const cloud: Record<string, unknown> = {
    survey, buffer: pointsBuffer([[0, 0, -3], [1, 1, -2], [2, 2, -1]]),
    query: '?dataset_id=test', route: 0, station: 0, clip: false, mode: '高程', focus: 0,
    surface: null, surfaceError: '', measure: false, measureMode: 'distance', measureLabel: '', volumeRange: [],
    picks: [], pickHint: '',
  }
  Object.assign(cloud, overrides)
  Object.defineProperties(cloud, {
    segment: { get(this: Record<string, any>) { return this.survey.routes[this.route] } },
    row: {
      get(this: Record<string, any>) {
        return this.segment.stations[this.station] ?? this.segment.stations[0]
      },
    },
  })
  return cloud as unknown as Cloud
}

function names(root: THREE.Group): string[] {
  const result: string[] = []
  root.traverse((object) => { if (object.name) result.push(object.name) })
  return result
}

test('展示页只建立原始点兜底，不建立工程模型、辅助线、选中断面环或稀疏背景点', () => {
  const cloud = fakeCloud({ mode: '模型' })
  const root = new THREE.Group()
  const runtime = buildCloud(cloud, root, { presentation: true })
  assert.equal(root.getObjectByName('原始LAS点云')?.type, 'Points')
  for (const forbidden of ['工程断面模型', '稀疏背景点', '选中断面环', '工程断面导线']) {
    assert.equal(root.getObjectByName(forbidden), undefined, forbidden)
  }
  const points = root.getObjectByName('原始LAS点云') as THREE.Points
  // 展示页加载时即使遗留工程模式为“模型”，也必须用原始点兜底而不是空白或断裂模型。
  assert.equal(points.visible, true)
  assert.equal(names(root).includes('工程断面模型'), false)
  runtime.update()
  assert.equal(points.visible, true)
  assert.equal((points.material as THREE.PointsMaterial).clippingPlanes?.length ?? 0, 0)
})

test('展示页连续曲面异步到达后替换原始点；错误时退回原始点且不假装完整', () => {
  const cloud = fakeCloud()
  const root = new THREE.Group()
  const runtime = buildCloud(cloud, root, { presentation: true })
  const points = root.getObjectByName('原始LAS点云') as THREE.Points
  assert.equal(points.visible, true)
  assert.equal(root.getObjectByName('三维展示连续曲面'), undefined)

  const state = cloudState(cloud)!
  const buffer = surfaceBuffer()
  state.surface = buffer
  runtime.refreshSurface()
  const surface = root.getObjectByName('三维展示连续曲面') as THREE.Mesh
  assert.ok(surface)
  assert.equal(surface.visible, true)
  assert.equal(points.visible, false)
  const position = surface.geometry.getAttribute('position')
  assert.deepEqual([position.getX(0), position.getY(0), position.getZ(0)], [0, -3, 0])
  assert.equal(root.getObjectByName('工程断面模型'), undefined)
  runtime.update()
  assert.equal(root.getObjectByName('三维展示连续曲面'), surface, '同一个缓冲区不应重复重建')

  state.surfaceError = '曲面重建失败'
  runtime.refreshSurface()
  assert.equal(root.getObjectByName('三维展示连续曲面'), undefined)
  assert.equal(points.visible, true)
  assert.equal(root.getObjectByName('工程断面模型'), undefined)

  state.surfaceError = ''
  runtime.refreshSurface()
  assert.ok(root.getObjectByName('三维展示连续曲面'))
  assert.equal(points.visible, false)
})

test('展示页收到损坏的连续曲面时报告错误、释放坏模型并显示原始点', () => {
  const cloud = fakeCloud()
  const root = new THREE.Group()
  const runtime = buildCloud(cloud, root, { presentation: true })
  const state = cloudState(cloud)!
  const truncated = new ArrayBuffer(8)
  new DataView(truncated).setUint32(0, 1, true)
  new DataView(truncated).setUint32(4, 1, true)
  state.surface = truncated
  runtime.refreshSurface()
  assert.match(state.surfaceError ?? '', /长度与文件头不一致/)
  assert.equal(root.getObjectByName('三维展示连续曲面'), undefined)
  assert.equal((root.getObjectByName('原始LAS点云') as THREE.Points).visible, true)
  runtime.refreshSurface()
  assert.match(state.surfaceError ?? '', /长度与文件头不一致/)
  runtime.update()
  assert.equal(root.getObjectByName('三维展示连续曲面'), undefined)
  assert.equal(root.getObjectByName('工程断面模型'), undefined)
})

test('工程页保留原始点、工程断面模型、定位环线与剖切；连续曲面不会混入', () => {
  const cloud = fakeCloud({ mode: '高程' })
  const root = new THREE.Group()
  const runtime = buildCloud(cloud, root)
  const points = root.getObjectByName('原始LAS点云') as THREE.Points
  const guide = root.getObjectByName('稀疏背景点') as THREE.Points
  const models = root.children.filter((object) => object.name === '工程断面模型') as THREE.Mesh[]
  const marker = root.getObjectByName('选中断面环') as THREE.Mesh
  const line = root.getObjectByName('工程断面导线') as THREE.LineSegments
  const state = cloudState(cloud)!
  assert.equal(models.length, 1)
  assert.equal(points.visible, true)
  assert.equal(guide.visible, false)
  assert.equal(marker.visible, true)
  assert.equal(models[0]!.visible, false)

  cloud.mode = '模型'
  runtime.update()
  assert.equal(points.visible, false)
  assert.equal(guide.visible, true)
  assert.equal(models[0]!.visible, true)
  assert.equal(marker.visible, true)

  cloud.clip = true
  runtime.update()
  assert.equal(cloudClippingPlanes(cloud).length, 1)
  assert.equal(points.material.clippingPlanes?.length, 1)
  assert.equal(models[0]!.material.clippingPlanes?.length, 1)
  assert.equal(line.material.clippingPlanes?.length, 1)

  // 量测时隐藏黄色断面环，退出量测后恢复。
  cloud.mode = '高程'
  state.measure = true
  runtime.update()
  assert.equal(marker.visible, false)
  state.measure = false
  runtime.update()
  assert.equal(marker.visible, true)
  assert.ok(marker.geometry.getAttribute('position'))
  // 选择断面工具改用细线轮廓，粗黄断面环暂时隐藏；退出后恢复。
  state.selectingSection = true
  runtime.update()
  assert.equal(marker.visible, false)
  state.selectingSection = false
  runtime.update()
  assert.equal(marker.visible, true)
  cloud.clip = false
  runtime.update()

  state.surface = surfaceBuffer()
  runtime.refreshSurface()
  assert.equal(root.getObjectByName('三维展示连续曲面'), undefined)
  assert.equal(models.length, 1)
})

test('场景状态适配器透传页面维护的量测模式、标签与体积选段', () => {
  const cloud = fakeCloud()
  const state = cloudState(cloud)!
  assert.equal(state.measureMode, 'distance')
  assert.equal(state.measureLabel, '')
  assert.deepEqual(state.volumeRange, [])
  state.measure = true
  state.measureMode = 'volume'
  state.measureLabel = '方量 2.500 m³'
  state.volumeRange = [1, 3]
  assert.equal(cloudState(cloud), state)
  assert.equal(cloudState(cloud)?.measureMode, 'volume')
  assert.equal(cloudState(cloud)?.measureLabel, '方量 2.500 m³')
  assert.deepEqual(cloudState(cloud)?.volumeRange, [1, 3])
  state.selectingSection = true
  state.sectionHint = '未命中可见的原始点，请靠近点云重试'
  state.sectionPick = { route: 1, station: 2, point: [1, 2, 3], index: 7 }
  assert.equal(cloudState(cloud)?.selectingSection, true)
  assert.equal(cloudState(cloud)?.sectionHint, '未命中可见的原始点，请靠近点云重试')
  assert.deepEqual(cloudState(cloud)?.sectionPick, {
    route: 1, station: 2, point: [1, 2, 3], index: 7,
  })
  assert.equal(cloudState(undefined), undefined)
})

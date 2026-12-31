import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as THREE from 'three'
import {
  SURFACE_HEADER_BYTES,
  createSurfaceGeometry,
  createSurfaceMesh,
  localToWorld,
  parseSurface,
  worldToLocal,
} from '../src/cloudSurface.ts'

function surfaceBuffer(localPositions: number[][], indices: number[]): ArrayBuffer {
  const vertexCount = localPositions.length
  const triangleCount = indices.length / 3
  const buffer = new ArrayBuffer(SURFACE_HEADER_BYTES + vertexCount * 12 + triangleCount * 12)
  const view = new DataView(buffer)
  view.setUint32(0, vertexCount, true)
  view.setUint32(4, triangleCount, true)
  let offset = SURFACE_HEADER_BYTES
  for (const point of localPositions) {
    for (const value of point) {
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

const LOCAL_VERTICES = [
  [2, 9, -3],
  [4, 6, 2],
  [0, 0, 5],
]

test('连续曲面按小端文件头读取，并转换 [东,北,高] → [东,高,-北]', () => {
  const buffer = surfaceBuffer(LOCAL_VERTICES, [0, 1, 2])
  const data = parseSurface(buffer)
  assert.equal(data.vertexCount, 3)
  assert.equal(data.triangleCount, 1)
  assert.deepEqual(Array.from(data.positions.slice(0, 3)), [2, 9, -3])
  assert.deepEqual(Array.from(data.indices), [0, 1, 2])

  const mesh = createSurfaceMesh(buffer)
  const position = mesh.geometry.getAttribute('position')
  assert.deepEqual([position.getX(0), position.getY(0), position.getZ(0)], [2, -3, -9])
  assert.deepEqual([position.getX(1), position.getY(1), position.getZ(1)], [4, 2, -6])
  assert.deepEqual([position.getX(2), position.getY(2), position.getZ(2)], [0, 5, 0])
  assert.ok(mesh.geometry.getIndex())
  assert.ok(mesh.geometry.getAttribute('normal'))
  assert.ok(mesh.geometry.getAttribute('color'))
  assert.ok(mesh.geometry.boundingBox?.containsPoint(new THREE.Vector3(2, -3, -9)))
  assert.equal(mesh.name, '三维展示连续曲面')
  assert.equal(mesh.userData.continuousSurface, true)
  assert.equal(mesh.userData.vertexCount, 3)
  assert.equal(mesh.userData.triangleCount, 1)
  mesh.geometry.dispose()
  ;(mesh.material as THREE.Material).dispose()
})

test('局部坐标与 Three.js 世界坐标可逆且保留米制', () => {
  const world = localToWorld(2, 9, -3)
  assert.deepEqual(world.toArray(), [2, -3, -9])
  assert.deepEqual(worldToLocal(world), [2, 9, -3])
  const again = localToWorld(...worldToLocal(new THREE.Vector3(-12.5, 4.25, 6.75)))
  assert.deepEqual(again.toArray(), [-12.5, 4.25, 6.75])
})

test('连续曲面几何直接引用解析后的顶点和索引', () => {
  const data = parseSurface(surfaceBuffer(LOCAL_VERTICES, [0, 2, 1]))
  const geometry = createSurfaceGeometry(data)
  assert.equal(geometry.getAttribute('position').count, 3)
  assert.equal((geometry.getIndex() as THREE.BufferAttribute).array instanceof Uint32Array, true)
  assert.deepEqual(Array.from((geometry.getIndex() as THREE.BufferAttribute).array), [0, 2, 1])
  const colors = geometry.getAttribute('color')
  for (let i = 0; i < colors.count; i += 1) {
    assert.ok(Number.isFinite(colors.getX(i)) && Number.isFinite(colors.getY(i)) && Number.isFinite(colors.getZ(i)))
  }
  geometry.dispose()
})

test('损坏、截断、越界或非有限的连续曲面会被拒绝', () => {
  assert.throws(() => parseSurface(new ArrayBuffer(4)), /不完整/)
  assert.throws(() => parseSurface(new ArrayBuffer(8)), /为空/)

  const valid = surfaceBuffer(LOCAL_VERTICES, [0, 1, 2])
  assert.throws(() => parseSurface(valid.slice(0, valid.byteLength - 4)), /长度与文件头不一致/)

  const badIndex = surfaceBuffer(LOCAL_VERTICES, [0, 1, 3])
  assert.throws(() => parseSurface(badIndex), /越界/)

  const nan = surfaceBuffer(LOCAL_VERTICES, [0, 1, 2])
  new DataView(nan).setFloat32(SURFACE_HEADER_BYTES, Number.NaN, true)
  assert.throws(() => parseSurface(nan), /无效坐标/)

  const hugeHeader = new ArrayBuffer(8)
  new DataView(hugeHeader).setUint32(0, 0xffffffff, true)
  new DataView(hugeHeader).setUint32(4, 1, true)
  assert.throws(() => parseSurface(hugeHeader), /长度与文件头不一致/)
})

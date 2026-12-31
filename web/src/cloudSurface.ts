import * as THREE from 'three'

/** /api/cloud/surface：小端 uint32 顶点数、三角形数，随后 float32 XYZ 与 uint32 索引。 */
export const SURFACE_HEADER_BYTES = 8
export const SURFACE_STRIDE_BYTES = 12

export interface SurfaceData {
  vertexCount: number
  triangleCount: number
  /** 局部坐标 [东, 北, 高] 三元组，直接引用响应缓冲区。 */
  positions: Float32Array
  /** 顶点索引，直接引用响应缓冲区。 */
  indices: Uint32Array
}

const LITTLE_ENDIAN = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1

function readFloat32(buffer: ArrayBuffer, offset: number, count: number): Float32Array {
  if (LITTLE_ENDIAN) return new Float32Array(buffer, offset, count)
  const view = new DataView(buffer)
  const values = new Float32Array(count)
  for (let i = 0; i < count; i += 1) values[i] = view.getFloat32(offset + i * 4, true)
  return values
}

function readUint32(buffer: ArrayBuffer, offset: number, count: number): Uint32Array {
  if (LITTLE_ENDIAN) return new Uint32Array(buffer, offset, count)
  const view = new DataView(buffer)
  const values = new Uint32Array(count)
  for (let i = 0; i < count; i += 1) values[i] = view.getUint32(offset + i * 4, true)
  return values
}

/** 解析并校验连续曲面。损坏或截断的数据会抛出错误，不能拿来冒充完整模型。 */
export function parseSurface(buffer: ArrayBuffer): SurfaceData {
  if (!(buffer instanceof ArrayBuffer)) throw new Error('连续曲面数据不是二进制缓冲区')
  if (buffer.byteLength < SURFACE_HEADER_BYTES) throw new Error('连续曲面数据不完整')
  const view = new DataView(buffer)
  const vertexCount = view.getUint32(0, true)
  const triangleCount = view.getUint32(4, true)
  if (vertexCount === 0 || triangleCount === 0) throw new Error('连续曲面为空')
  const expected = SURFACE_HEADER_BYTES + vertexCount * SURFACE_STRIDE_BYTES + triangleCount * SURFACE_STRIDE_BYTES
  if (!Number.isSafeInteger(expected) || buffer.byteLength !== expected) {
    throw new Error('连续曲面数据长度与文件头不一致')
  }
  const positions = readFloat32(buffer, SURFACE_HEADER_BYTES, vertexCount * 3)
  const indices = readUint32(
    buffer,
    SURFACE_HEADER_BYTES + vertexCount * SURFACE_STRIDE_BYTES,
    triangleCount * 3,
  )
  for (let i = 0; i < positions.length; i += 1) {
    if (!Number.isFinite(positions[i]!)) throw new Error('连续曲面包含无效坐标')
  }
  for (let i = 0; i < indices.length; i += 1) {
    if (indices[i]! >= vertexCount) throw new Error('连续曲面包含越界三角形索引')
  }
  return { vertexCount, triangleCount, positions, indices }
}

/** 接口局部 [东, 北, 高] → Three.js [东, 高, -北]（米）。 */
export function localToWorld(east: number, north: number, height: number, target = new THREE.Vector3()): THREE.Vector3 {
  return target.set(east, height, north === 0 ? 0 : -north)
}

/** Three.js 世界坐标 → 接口局部 [东, 北, 高]（米）。 */
export function worldToLocal(vector: THREE.Vector3): [number, number, number] {
  return [vector.x, vector.z === 0 ? 0 : -vector.z, vector.y]
}

/** 将局部顶点转为 Three.js 坐标，并建立带法线、高程着色的曲面几何。 */
export function createSurfaceGeometry(data: SurfaceData): THREE.BufferGeometry {
  const world = new Float32Array(data.positions.length)
  for (let i = 0; i < data.positions.length; i += 3) {
    const east = data.positions[i]!
    const north = data.positions[i + 1]!
    const height = data.positions[i + 2]!
    world[i] = east
    world[i + 1] = height
    world[i + 2] = north === 0 ? 0 : -north
  }
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(world, 3))
  geometry.setIndex(new THREE.BufferAttribute(data.indices, 1))
  geometry.computeVertexNormals()
  geometry.computeBoundingBox()
  geometry.computeBoundingSphere()
  paintSurface(geometry)
  return geometry
}

const SURFACE_RAMP = [0x173a5b, 0x205d7b, 0x2a929d, 0x59cbb8, 0xa6e2c2].map((value) => new THREE.Color(value))
const SURFACE_WARM = new THREE.Color(0xf2d28c)

/**
 * 按高程在深蓝—青绿—浅玉之间渐变，再用朝上的法线加入少量暖色高光。
 * 着色只为观赏，曲面的真实形状和坐标完全来自服务端连续网格。
 */
function paintSurface(geometry: THREE.BufferGeometry): void {
  const position = geometry.getAttribute('position')
  const normal = geometry.getAttribute('normal')
  const box = geometry.boundingBox
  if (!position || !normal || !box) return
  const colors = new Float32Array(position.count * 3)
  const span = Math.max(1e-6, box.max.y - box.min.y)
  const shade = new THREE.Color()
  for (let i = 0; i < position.count; i += 1) {
    const t = THREE.MathUtils.clamp((position.getY(i) - box.min.y) / span, 0, 1) * (SURFACE_RAMP.length - 1)
    const low = Math.min(SURFACE_RAMP.length - 2, Math.floor(t))
    shade.copy(SURFACE_RAMP[low]!).lerp(SURFACE_RAMP[low + 1]!, t - low)
    const ny = normal.getY(i)
    if (ny > 0.2) shade.lerp(SURFACE_WARM, Math.min(0.3, (ny - 0.2) * 0.34))
    shade.multiplyScalar(0.8 + 0.2 * THREE.MathUtils.clamp(ny * 0.5 + 0.5, 0, 1))
    colors[i * 3] = shade.r
    colors[i * 3 + 1] = shade.g
    colors[i * 3 + 2] = shade.b
  }
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3))
}

/** 用 /api/cloud/surface 的 ArrayBuffer 生成观赏用连续曲面网格。 */
export function createSurfaceMesh(buffer: ArrayBuffer): THREE.Mesh {
  const data = parseSurface(buffer)
  const geometry = createSurfaceGeometry(data)
  const material = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.52,
    metalness: 0.16,
    side: THREE.DoubleSide,
    emissive: new THREE.Color(0x0a2230),
    emissiveIntensity: 0.5,
  })
  material.name = '三维展示连续曲面材质'
  const mesh = new THREE.Mesh(geometry, material)
  mesh.name = '三维展示连续曲面'
  mesh.userData.continuousSurface = true
  mesh.userData.vertexCount = data.vertexCount
  mesh.userData.triangleCount = data.triangleCount
  return mesh
}

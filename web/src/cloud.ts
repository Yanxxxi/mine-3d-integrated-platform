import { markRaw, reactive } from 'vue'
import { request, type Position } from './topics'
import type { LocalPoint, MeasureMode } from './measure'

export interface Station {
  s: number
  valid: boolean
  reason: string
  area: number | null
  width: number | null
  height: number | null
  center: Position | null
  right: [number, number]
  outline: number[][]
  previous: number[][]
  count: number
}

interface Survey {
  filename: string
  dataset_id?: string
  candidates: number
  rgb: boolean
  minimum: number
  maximum: number
  count: number
  bounds: [Position, Position]
  routes: { name: string; stations: Station[] }[]
  reference: boolean
}

export interface SurfaceData {
  vertices: Float32Array
  indices: Uint32Array
  vertexCount: number
  triangleCount: number
}

/** 单击原始点云选中的断面与原始点。station 是断面数组下标，index 是原始点缓冲区 0 基索引。 */
export interface SectionPick {
  route: number
  station: number
  point: LocalPoint
  index: number
}

const SURFACE_HEADER = 8
const SURFACE_VERTEX = 12
const SURFACE_TRIANGLE = 12

/** 按约定校验二进制长度后再建立视图；cloud.surface 仍保存原始 buffer。 */
export function parseSurface(buffer: ArrayBuffer): SurfaceData {
  if (buffer.byteLength < SURFACE_HEADER) throw new Error('展示表面数据缺少文件头')
  const header = new DataView(buffer)
  const vertexCount = header.getUint32(0, true)
  const triangleCount = header.getUint32(4, true)
  if (vertexCount === 0 || triangleCount === 0) throw new Error('展示表面为空')
  const expected = SURFACE_HEADER + vertexCount * SURFACE_VERTEX + triangleCount * SURFACE_TRIANGLE
  if (!Number.isSafeInteger(expected) || buffer.byteLength !== expected) throw new Error('展示表面数据长度校验失败')
  const vertices = new Float32Array(buffer, SURFACE_HEADER, vertexCount * 3)
  const indices = new Uint32Array(
    buffer,
    SURFACE_HEADER + vertexCount * SURFACE_VERTEX,
    triangleCount * 3,
  )
  for (let i = 0; i < indices.length; i += 1) {
    if (indices[i]! >= vertexCount) throw new Error('展示表面索引超出顶点范围')
  }
  for (let i = 0; i < vertices.length; i += 1) {
    if (!Number.isFinite(vertices[i]!)) throw new Error('展示表面包含无效坐标')
  }
  return { vertices, indices, vertexCount, triangleCount }
}

async function surfaceFailure(response: Response): Promise<string> {
  try {
    const body = (await response.json()) as { detail?: unknown }
    if (typeof body?.detail === 'string' && body.detail) return body.detail
  } catch {
    // 非 JSON 响应按状态码提示。
  }
  return `展示表面读取失败（HTTP ${response.status}）`
}

/** 异步加载展示表面。失败只记录在 cloud 上，不影响原始点云与工程计量。 */
export async function loadSurface(cloud: Cloud, signal: AbortSignal): Promise<void> {
  cloud.surface = null
  cloud.surfaceError = ''
  cloud.surfaceLoading = true
  try {
    const response = await fetch('/api/cloud/surface' + cloud.query, { signal })
    if (!response.ok) throw new Error(await surfaceFailure(response))
    const buffer = await response.arrayBuffer()
    if (signal.aborted) return
    parseSurface(buffer)
    cloud.surface = buffer
  } catch (err) {
    if (signal.aborted) return
    cloud.surface = null
    cloud.surfaceError = err instanceof Error && err.message ? err.message : '展示表面读取失败'
  } finally {
    if (!signal.aborted) cloud.surfaceLoading = false
  }
}

export async function loadCloud(signal: AbortSignal, file?: File) {
  let survey: Survey | null
  if (file) {
    if (file.size > 256 * 1024 * 1024) throw new Error('LAS 文件不能超过 256 MiB')
    const response = await fetch('/api/cloud/import', {
      method: 'POST', body: file, signal, headers: { 'Content-Type': 'application/octet-stream' },
    })
    const imported = await response.json()
    if (!response.ok) throw new Error(imported.detail || '导入失败，请检查 LAS 格式')
    survey = { ...imported, filename: file.name }
  } else {
    survey = await request<Survey | null>('cloud', signal)
  }
  if (!survey) return
  const query = survey.dataset_id ? '?dataset_id=' + encodeURIComponent(survey.dataset_id) : ''
  const res = await fetch('/api/cloud/points' + query, { signal })
  const buffer = await res.arrayBuffer()
  if (!res.ok || buffer.byteLength !== survey.count * 16) throw new Error('点云传输不完整，请重新导入')
  const routes = survey.routes
  const rows = routes[0]!.stations
  const station = rows.find(row => row.valid && row.s >= rows.length / 3)?.s ?? rows.find(row => row.valid)!.s
  return reactive({
    survey: markRaw(survey), buffer, query, route: 0, station, clip: false, mode: '高程', focus: 0,
    surface: null as ArrayBuffer | null, surfaceError: '', surfaceLoading: false,
    measure: false, measureMode: 'distance' as MeasureMode, measureLabel: '',
    selectingSection: false, sectionPick: null as SectionPick | null, sectionHint: '',
    volumeRange: [] as number[],
    volumeOrigin: null as LocalPoint | null, routeFocus: 0,
    picks: [] as LocalPoint[], pickHint: '',
    get segment() { return routes[this.route]! },
    get row() { return this.segment.stations[this.station] ?? this.segment.stations[0]! },
  })
}
export type Cloud = NonNullable<Awaited<ReturnType<typeof loadCloud>>>

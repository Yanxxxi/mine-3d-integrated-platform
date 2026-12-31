"""展示用三维表面重建：只读打包原始点，与工程断面、有效标记和方量完全独立。

输入与 ``GET /api/cloud/points`` 相同的 16 字节/点打包数据。管线全部在真实的
三维体素上完成：

1. 按范围自适应分辨率体素化（格数有上限，限制内存与耗时）；
2. 用三维球开闭运算局部封孔：闭运算半径从小到大试，只有实体整体厚实、
   填充后不再残留大块薄壳时才算完成；半径与含动态边距的栅格格数都设上限，
   避免用过大半径粘住相邻巷段或把内存撑爆；
3. ``binary_fill_holes`` 做体积填充；剔除扫描噪点形成的微小实体连通块；
4. 有符号距离场 + 高斯平滑实现交叉口的三维融合，marching cubes 提取等值面；
5. 丢弃平滑产生的极小碎壳，按有符号体积统一三角形朝外绕向，输出紧凑二进制。

没有使用工程断面、凸包或二维拉伸；上下分层与环路都保留在三维体格里。
"""

from __future__ import annotations

import struct
import time

import numpy as np
from scipy import ndimage
from skimage import measure

BASE_VOXEL = 0.20          # 起始体素边长 (m)，范围大时自动放大
MAX_VOXELS = 12_000_000    # 未加边距的体素格上限
MAX_PADDED_VOXELS = 18_000_000  # 实际参与运算（含动态边距）的体素格上限
MAX_VOXEL = 0.60           # 再大就失去展示意义 / 内存不可控
MIN_POINTS = 64
INITIAL_PADDING = 8        # 体素边距，闭运算半径超过时动态扩大
SMOOTH_SIGMA = 1.0
MIN_ADDED_RATIO = 0.10     # fill_holes 新增体积占闭运算实体的比例阈值
VOLUME_JUMP = 1.35         # 闭运算把整段空腔直接填满时的体积跃升阈值
KEEP_RATIO = 0.002         # 相对最大连通块的保留阈值（去掉噪点小块）
MIN_COMPONENT = 64
MAX_THIN_REMNANT_RATIO = 0.01  # 最大的薄壳残留连通块 / 实体体积
MAX_RADIUS = 64            # 闭运算球半径上限（体素）
MAX_SECONDS = 180.0        # 单次重建时间上限，防止异常数据长时间占锁

_NEIGHBORS = np.ones((3, 3, 3), dtype=bool)


def unpack_surface(payload):
    """解析 ``build_surface`` 的输出为 (顶点, 三角形) 只读数组。"""
    if not isinstance(payload, (bytes, bytearray, memoryview)) or len(payload) < 8:
        raise ValueError("三维表面数据为空或过短")
    nv, nf = struct.unpack_from("<II", payload, 0)
    if len(payload) != 8 + nv * 12 + nf * 12:
        raise ValueError("三维表面数据长度与顶点数/三角形数不符")
    verts = np.frombuffer(payload, dtype="<f4", count=nv * 3, offset=8).reshape(nv, 3)
    faces = np.frombuffer(payload, dtype="<u4", count=nf * 3, offset=8 + nv * 12).reshape(nf, 3)
    return verts, faces


def _voxel_size(span):
    """Choose a voxel edge so the grid stays within MAX_VOXELS."""
    h = float(BASE_VOXEL)
    for _ in range(64):
        shape = np.floor(span / h).astype(np.int64) + 1
        count = float(np.prod(shape, dtype=np.float64))
        if count <= MAX_VOXELS:
            if h > MAX_VOXEL:
                break
            return h, shape
        h *= max(count / MAX_VOXELS, 1.0) ** (1.0 / 3.0) * 1.02
    raise ValueError("点云范围过大，三维展示曲面重建超出内存限制，请分区导入")


def _padded_count(shape, pad):
    dims = np.asarray(shape, dtype=np.int64) + 2 * pad
    return int(np.prod(dims, dtype=np.float64))


def _solid_components(mask):
    """去掉微小实体连通块，返回只含有效巷网的布尔实体。"""
    labels, count = ndimage.label(mask, structure=_NEIGHBORS)
    if count == 0:
        raise ValueError("点云未能形成可重建的三维实体")
    sizes = np.bincount(labels.ravel())
    sizes[0] = 0
    largest = int(sizes.max())
    floor = max(MIN_COMPONENT, KEEP_RATIO * largest)
    keep = np.flatnonzero(sizes >= floor)
    if len(keep) == count:
        return mask
    lookup = np.zeros(count + 1, dtype=bool)
    lookup[keep] = True
    return lookup[labels]


def _mesh_components(verts, faces):
    """丢弃平滑后残留的极小碎壳，并压缩顶点编号。"""
    from scipy.sparse import coo_matrix
    from scipy.sparse.csgraph import connected_components

    nv = len(verts)
    edges = np.concatenate((faces[:, (0, 1)], faces[:, (1, 2)], faces[:, (2, 0)]))
    graph = coo_matrix((np.ones(len(edges), dtype=np.int8), (edges[:, 0], edges[:, 1])),
                       shape=(nv, nv))
    count, labels = connected_components(graph, directed=False)
    sizes = np.bincount(labels)
    largest = int(sizes.max())
    keep = np.flatnonzero(sizes >= max(MIN_COMPONENT, KEEP_RATIO * largest))
    if len(keep) == count:
        return verts, faces
    valid = np.isin(labels, keep)
    kept_faces = faces[valid[faces].all(axis=1)]
    used, inverse = np.unique(kept_faces, return_inverse=True)
    return verts[used], inverse.reshape(-1, 3).astype(np.int64)


def _check_closed(faces, nv):
    """返回 (每条无向边是否恰好出现两次且绕向一致, 边长计数)。"""
    edges = np.concatenate((faces[:, (0, 1)], faces[:, (1, 2)], faces[:, (2, 0)]))
    lo = np.minimum(edges[:, 0], edges[:, 1]).astype(np.int64)
    hi = np.maximum(edges[:, 0], edges[:, 1]).astype(np.int64)
    keys = lo * nv + hi
    _, counts = np.unique(keys, return_counts=True)
    directed = edges[:, 0].astype(np.int64) * nv + edges[:, 1]
    oriented = len(np.unique(directed)) == len(directed)
    return bool(np.all(counts == 2)) and oriented, counts


def _signed_volume(verts, faces):
    tri = np.asarray(verts, dtype=np.float64)[faces]
    return float(np.einsum("ij,ij->i", tri[:, 0], np.cross(tri[:, 1], tri[:, 2])).sum() / 6.0)


def build_surface(packed):
    """Reconstruct one continuous, watertight display surface from packed points."""
    started = time.monotonic()
    if not isinstance(packed, (bytes, bytearray, memoryview)):
        raise ValueError("点云数据格式无效")
    if len(packed) % 16:
        raise ValueError("点云数据格式无效")
    count = len(packed) // 16
    if count < MIN_POINTS:
        raise ValueError("点云点数不足，无法重建三维展示表面")
    points = np.ndarray((count, 3), dtype="<f4", buffer=packed, strides=(16, 4))
    if not np.isfinite(points).all():
        raise ValueError("点云包含无效坐标")

    lo = points.min(axis=0).astype(np.float64)
    hi = points.max(axis=0).astype(np.float64)
    h, shape = _voxel_size(hi - lo)

    index = np.floor((points - lo) / h).astype(np.int32)
    np.clip(index, 0, shape - 1, out=index)
    grid = np.zeros(tuple(int(v) for v in shape), dtype=bool)
    grid[index[:, 0], index[:, 1], index[:, 2]] = True
    del index, points

    pad = INITIAL_PADDING
    while pad > 3 and _padded_count(shape, pad) > MAX_PADDED_VOXELS:
        pad -= 1
    if _padded_count(shape, pad) > MAX_PADDED_VOXELS:
        raise ValueError("点云范围过大，三维展示曲面重建超出内存限制，请分区导入")
    padded = np.pad(grid, pad)
    distance = ndimage.distance_transform_edt(~padded)
    previous = None
    solid = None
    armed = False
    radius = 2
    while radius <= MAX_RADIUS:
        if time.monotonic() - started > MAX_SECONDS:
            raise ValueError("三维展示曲面重建超时，请分区导入后重试")
        if radius + 2 > pad:
            pad = radius + 3
            if _padded_count(shape, pad) > MAX_PADDED_VOXELS:
                raise ValueError("点云范围过大，三维展示曲面重建超出内存限制，请分区导入")
            padded = np.pad(grid, pad)
            distance = ndimage.distance_transform_edt(~padded)
        dilated = distance <= radius
        closed = ndimage.distance_transform_edt(dilated) > radius
        del dilated
        filled = ndimage.binary_fill_holes(closed)
        closed_count = int(np.count_nonzero(closed))
        filled_count = int(np.count_nonzero(filled))
        del closed
        added = filled_count - closed_count
        filled_out = (closed_count > 0
                      and added >= MIN_ADDED_RATIO * closed_count)
        jumped = previous is not None and filled_count >= VOLUME_JUMP * previous
        # 仅靠体积跃升可能是稀疏采样点被球粘连的假象；真正填满的实体
        # 必须含有远离原始扫描点的厚实内部（不是一层薄壳）。
        if not armed and (filled_out or jumped):
            thick = float(distance[filled].max())
            armed = thick >= max(1.5, 0.5 * radius)
        if armed:
            # 薄壳几乎全部会被一次腐蚀剥掉，填满的巷道内部则大部分保留。
            # 只用体积闸门会在稀疏采样 / 多分支时过早接受“半填满”的实体，
            # 所以进入候选态后还要等实体整体变“厚”才真正接受。
            interior = ndimage.binary_erosion(filled, structure=_NEIGHBORS)
            if np.count_nonzero(interior) >= 0.5 * filled_count:
                # 大块薄壳残留说明还有整段巷道只被“封了皮”而没有填充。
                # 继续增大闭运算半径，直到最大的薄壳残留块也不再显著。
                core = ndimage.binary_erosion(interior, structure=_NEIGHBORS)
                del interior
                thick = ndimage.binary_dilation(core, structure=_NEIGHBORS, iterations=4)
                del core
                remnant = filled & ~thick
                del thick
                labels, remaining = ndimage.label(remnant, structure=_NEIGHBORS)
                del remnant
                biggest = int(np.bincount(labels.ravel())[1:].max()) if remaining else 0
                del labels
                if biggest <= max(MIN_COMPONENT, MAX_THIN_REMNANT_RATIO * filled_count):
                    solid = filled
                    break
            else:
                del interior
        del filled
        previous = filled_count
        radius = radius + 1 if radius < 8 else int(np.ceil(radius * 1.2))

    if solid is None:
        raise ValueError("未能在点云中封闭出连续巷道空腔，无法生成三维展示表面")
    del distance, padded, grid

    solid = _solid_components(solid)
    del filled
    inside = ndimage.distance_transform_edt(solid).astype(np.float32)
    outside = ndimage.distance_transform_edt(~solid).astype(np.float32)
    inside -= outside
    del outside, solid
    field = ndimage.gaussian_filter(inside, sigma=SMOOTH_SIGMA, mode="nearest")
    del inside
    if time.monotonic() - started > MAX_SECONDS:
        raise ValueError("三维展示曲面重建超时，请分区导入后重试")
    verts, faces, _, _ = measure.marching_cubes(field, level=0.0, allow_degenerate=False)
    del field
    if len(verts) == 0 or len(faces) == 0:
        raise ValueError("三维展示曲面重建结果为空")

    faces = faces.astype(np.int64)
    verts, faces = _mesh_components(verts, faces)
    if len(faces) == 0:
        raise ValueError("三维展示曲面重建结果为空")
    closed, counts = _check_closed(faces, len(verts))
    if not closed:
        raise ValueError("三维展示曲面拓扑不闭合，无法输出")

    volume = _signed_volume(verts, faces)
    if volume < 0:
        faces = faces[:, (0, 2, 1)]
        volume = -volume
    if volume <= 0:
        raise ValueError("三维展示曲面拓扑无效")

    world = ((verts.astype(np.float64) - pad) * h + lo).astype("<f4")
    if not np.isfinite(world).all() or np.abs(world).max() > 1e7:
        raise ValueError("三维展示曲面坐标范围无效")
    indices = faces.astype("<u4")
    return (struct.pack("<II", len(world), len(indices))
            + world.tobytes(order="C") + indices.tobytes(order="C"))

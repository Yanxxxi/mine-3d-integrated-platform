"""未压缩 LAS 读取和垂直于水平轴线的断面估计。"""
from pathlib import Path
from struct import unpack_from

import numpy as np

from .axes import detect_axes

BINS = 48
ANGLES = np.arange(BINS) * (2 * np.pi / BINS)
DIRECTIONS = np.column_stack((np.cos(ANGLES), np.sin(ANGLES)))

# 每个格式的标准最短点记录长度。RGB 缺失时仍可显示高程。
SIZES = (20, 28, 26, 34, 57, 63, 30, 36, 38, 59, 67)
RGB_OFFSETS = {2: 20, 3: 28, 5: 28, 7: 30, 8: 30, 10: 30}


def read_las(path: Path, origin=None):
    with path.open("rb") as src:
        header = src.read(375)
    if len(header) < 227 or header[:4] != b"LASF":
        raise ValueError("LAS 文件头无效")
    header_size, offset, _, fmt, stride, count = unpack_from("<HIIBHI", header, 94)
    if header_size >= 375 and len(header) >= 375:
        count = unpack_from("<Q", header, 247)[0] or count
    if not 227 <= header_size <= offset or fmt >= len(SIZES) or stride < SIZES[fmt]:
        raise ValueError("请导入未压缩的 LAS 点云")
    if not 0 < count <= 8_000_000 or offset + stride * count > path.stat().st_size:
        raise ValueError("点数超过 800 万或记录不完整")
    scale = np.array(unpack_from("<3d", header, 131))
    shift = np.array(unpack_from("<3d", header, 155))
    if not np.isfinite([scale, shift]).all() or (scale <= 0).any() or (scale > 100).any():
        raise ValueError("坐标缩放或偏移无效")
    records = np.memmap(path, mode="r")
    raw = np.ndarray((count, 3), dtype="<i4", buffer=records, offset=offset, strides=(stride, 4))
    if origin is None:
        # 先在双精度下移除大数坐标，防止投影坐标在 float32 中损失精度。
        origin = shift + raw.min(axis=0) * scale
    coords = (raw * scale + (shift-origin)).astype("f4")
    if not np.isfinite(coords).all():
        raise ValueError("坐标范围无效")
    colors = None
    if fmt in RGB_OFFSETS:
        rgb = np.ndarray((count, 3), dtype="<u2", buffer=records,
                         offset=offset + RGB_OFFSETS[fmt], strides=(stride, 2))
        colors = (rgb >> 8 if rgb.max() > 255 else rgb).astype("u1")
    return coords, colors, origin


def section(points, fixed=None):
    """在局部 (横距, 高程) 平面按角取中位半径，拒绝大范围缺口。"""
    if len(points) < 90:
        return None
    center = fixed if fixed is not None else np.percentile(points, [2, 98], axis=0).mean(axis=0)
    x, z = (points - center).T
    radius = np.hypot(x, z)
    bins = np.rint(np.arctan2(z, x) * BINS / (2*np.pi)).astype(int) % BINS
    groups = np.split(radius[np.argsort(bins)], np.cumsum(np.bincount(bins, minlength=BINS))[:-1])
    radii = np.array([np.median(g) if len(g) >= 2 else np.nan for g in groups])
    good = np.flatnonzero(np.isfinite(radii))
    if len(good) < 0.80 * BINS or np.diff(np.r_[good, good[0]+BINS]).max() > 5:
        return None
    radii = np.interp(np.arange(BINS), good, radii[good], period=BINS)
    outline = radii[:,None] * DIRECTIONS
    area = 0.5 * np.sin(2*np.pi/BINS) * (radii @ np.roll(radii, 1))
    return center, outline, float(area), len(good)


def stations(xyz, axis, display, reference=None):
    vertices, half = axis.vertices, axis.half
    lengths = np.r_[0, np.cumsum(np.linalg.norm(np.diff(vertices, axis=0), axis=1))]
    def position(s):
        return np.array([np.interp(s, lengths, col) for col in vertices.T])

    def crop(cloud):
        low, high = vertices.min(axis=0)-half-1, vertices.max(axis=0)+half+1
        x, y, _ = cloud.T
        return cloud[(x >= low[0]) & (x <= high[0]) & (y >= low[1]) & (y <= high[1])]

    local = crop(xyz)
    prior = crop(reference) if reference is not None else None
    rows, slices = [], []
    for s in range(int(lengths[-1])+1):
        p = position(s)
        t = position(s+2) - position(s-2)
        t /= np.linalg.norm(t)
        right = np.array([t[1], -t[0]])

        def cut(cloud):
            x, y, z = cloud.T
            select = abs((x-p[0])*t[0] + (y-p[1])*t[1]) <= 0.30
            u = (x[select]-p[0])*right[0] + (y[select]-p[1])*right[1]
            return np.column_stack((u, z[select]))[abs(u) <= half]

        points = cut(local)
        result = section(points)
        near_branch = ((axis.start_junction and s <= half) or
                       (axis.end_junction and lengths[-1]-s <= half))
        reason = "疑似交叉口" if near_branch else ""
        if result is None:
            reason = reason or "采样不足"
        row = dict(s=s, count=len(points), reason=reason, valid=not reason,
                   right=right.round(6).tolist(), area=None, width=None, height=None,
                   outline=[], previous=[], center=None)
        detail = []
        if result is not None:
            center, ring, area, coverage = result
            xyz0 = np.r_[p + right * center[0], center[1]]
            width, height = np.ptp(ring, axis=0)
            row.update(center=(xyz0-display).round(4).tolist(), coverage=coverage,
                       outline=ring.round(4).tolist(), width=round(width,4),
                       height=round(height,4), area=round(area,5))
            detail = (points[::max(1, len(points)//600)]-center).round(4).tolist()
            if prior is not None and not reason:
                old = section(cut(prior), center)
                if old is not None:
                    row["previous"] = old[1].round(4).tolist()
        rows.append(row)
        slices.append(detail)
    return dict(stations=rows), slices


def analyze(path, reference=None):
    xyz, rgb, origin = read_las(path)
    prior = read_las(reference, origin)[0] if reference else None
    low, high = xyz.min(axis=0), xyz.max(axis=0)
    display = np.array([(low[0]+high[0])/2, low[1], high[2]+12])
    axes = detect_axes(xyz)
    if sum(np.linalg.norm(np.diff(a.vertices, axis=0), axis=1).sum() for a in axes) > 5000:
        raise ValueError("巷道总长超过分析上限，请分区导入")
    segments = []
    for axis in axes:
        route, details = stations(xyz, axis, display, prior)
        rows = route["stations"]
        usable = sum(a["valid"] and b["valid"] for a, b in zip(rows, rows[1:]))
        if usable:
            route["covered"] = usable
            segments.append((route, details))
    if not segments:
        raise ValueError("未识别到连续有效巷道，请检查点云密度、覆盖和米制坐标")
    segments.sort(key=lambda pair: -pair[0]["covered"])
    routes, slices = zip(*segments)
    for i, route in enumerate(routes, 1):
        route["name"] = f"巷段 {i:02d}"
    info = dict(count=len(xyz), routes=routes, reference=reference is not None, rgb=rgb is not None,
                candidates=len(axes), minimum=float(origin[2]+low[2]), maximum=float(origin[2]+high[2]),
                bounds=[(low-display).tolist(), (high-display).tolist()])
    packed = np.empty((len(xyz),16), dtype="u1")
    packed[:,:12].view("<f4")[:] = xyz - display
    packed[:,12:15] = rgb if rgb is not None else 160
    packed[:,15] = 255
    return info, slices, packed.tobytes()

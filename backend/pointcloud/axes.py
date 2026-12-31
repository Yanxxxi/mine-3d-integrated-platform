"""从平面占据栅格提取巷道骨架，跟踪相邻节点之间的独立巷段。"""
from dataclasses import dataclass

import numpy as np

CELL = .25  # m
PADDING = 6
DIRECTIONS = ((-1, 0), (-1, 1), (0, 1), (1, 1), (1, 0), (1, -1), (0, -1), (-1, -1))


@dataclass
class Axis:
    vertices: np.ndarray
    half: float
    start_junction: bool
    end_junction: bool


def _neighbors(mask):
    return [mask[1+y:mask.shape[0]-1+y, 1+x:mask.shape[1]-1+x] for y, x in DIRECTIONS]


def _morph(mask, dilate):
    out = np.zeros_like(mask)
    core = mask[1:-1, 1:-1].copy()
    for n in _neighbors(mask):
        (np.logical_or if dilate else np.logical_and)(core, n, out=core)
    out[1:-1, 1:-1] = core
    return out


def _thin(mask):
    """Zhang-Suen 双子迭代细化，保留细线连接和端点。"""
    mask = mask.copy()
    core = mask[1:-1, 1:-1]
    for _ in range(64):
        changed = False
        for phase in (0, 1):
            ring = _neighbors(mask)
            count = sum(ring)
            rises = sum(~a & b for a, b in zip(ring, ring[1:] + ring[:1]))
            n, e, s, w = ring[::2]
            preserve = (n & w & (e | s)) if phase else (e & s & (n | w))
            remove = core & (count >= 2) & (count <= 6) & (rises == 1) & ~preserve
            if remove.any():
                core[remove] = False
                changed = True
        if not changed:
            return mask
    raise ValueError("点云平面覆盖过宽，未形成巷道骨架")


def _chains(skeleton):
    # 如果两个像元已经由直角边相连，跳过多余的对角边。
    pixels = set(zip(*np.nonzero(skeleton)))
    if len(pixels) > 30000:
        raise ValueError("骨架过于复杂，请分区导入")
    graph = {}
    for y, x in sorted(pixels):
        graph[y, x] = [(y+dy, x+dx) for dy, dx in DIRECTIONS
                       if (y+dy, x+dx) in pixels and not
                       (dy and dx and ((y+dy, x) in pixels or (y, x+dx) in pixels))]
    seen = set()
    # 从节点出发，每条边只访问一次。第二轮处理没有端点的环形通道。
    nodes = [p for p in graph if len(graph[p]) != 2]
    for first in nodes + list(graph):
        for second in graph[first]:
            if (first, second) in seen:
                continue
            path = [first]
            prev, cur = first, second
            while True:
                seen.update(((prev, cur), (cur, prev)))
                path.append(cur)
                if len(graph[cur]) != 2 or cur == first:
                    break
                a, b = graph[cur]
                prev, cur = cur, b if a == prev else a
            if len(path) >= 10:
                yield np.array(path)[:, ::-1], len(graph[first]) > 2, len(graph[cur]) > 2


def _smooth(points):
    # 约 2 m 的移动平均，端点不动。
    smooth = points.copy()
    for i in range(1, len(points)-1):
        w = min(4, i, len(points)-1-i)
        smooth[i] = points[i-w:i+w+1].mean(axis=0)
    return smooth


def _reach(mask, xy, direction):
    probes = xy + np.arange(1, 30)[:, None] * direction
    x, y = np.rint(probes).astype(int).T
    inside = mask[y.clip(0, mask.shape[0]-1), x.clip(0, mask.shape[1]-1)]
    return int(np.argmax(np.r_[~inside, True]))


def detect_axes(xyz):
    xy = xyz[:, :2]
    low = xy.min(axis=0)
    size = np.ceil((xy.max(axis=0)-low)/CELL) + 2*PADDING + 1
    if not np.isfinite(size).all() or size.prod() > 4_000_000:
        raise ValueError("点云平面范围过大，请检查米制单位或分区导入")
    w, h = size.astype(int)
    x, y = np.floor((xy-low)/CELL).astype(np.int32).T + PADDING
    density = np.bincount(y*w+x, minlength=h*w).reshape(h,w)
    mask = density >= 2
    # 闭运算连接局部漏扫，再开运算移除孤立点。
    for dilate in (True, True, False, False, False, True):
        mask = _morph(mask, dilate)
    axes = []
    for chain, start, end in _chains(_thin(mask)):
        path = _smooth(chain.astype(float))
        # 两端沿切线补回细化缩短的距离，分叉点不延伸。
        for i, j, junction in [(0, 6, start), (-1, -7, end)]:
            if junction or np.array_equal(chain[0], chain[-1]):
                continue
            tangent = path[i]-path[j]
            tangent /= max(np.linalg.norm(tangent), 1e-6)
            path[i] += tangent * _reach(mask, path[i], tangent)
        if np.linalg.norm(np.diff(path, axis=0), axis=1).sum()*CELL < 4:
            continue
        widths = []
        for i in range(3, len(path)-3, 3):
            dx, dy = path[i+3]-path[i-3]
            normal = np.array([dy, -dx]) / max(np.hypot(dx, dy), 1e-6)
            widths.append((_reach(mask, path[i], normal)+_reach(mask, path[i], -normal)+1)*CELL)
        half = float(np.clip(np.median(widths)*.5 + .45, 1, 7))
        vertices = (path-PADDING+.5)*CELL + low
        axes.append(Axis(vertices, half, start, end))
    if len(axes) > 150:
        raise ValueError("分支过多，请先裁剪点云")
    return axes

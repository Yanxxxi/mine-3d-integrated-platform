"""三维展示曲面回归：合成破洞、交叉、立交分离、导入隔离与工程结果不变。"""

from __future__ import annotations

import os
import struct
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components

from backend.pointcloud import api, surface

ROOT = Path(__file__).resolve().parents[1]
REAL = ROOT / "山东泰安井巷数据1.las"


def tube(p0, p1, radius, step=0.25, ntheta=64):
    """沿任意轴线的圆管壁采样点（局部东、北、高坐标）。"""
    p0 = np.asarray(p0, float)
    p1 = np.asarray(p1, float)
    axis = p1 - p0
    length = np.linalg.norm(axis)
    tangent = axis / length
    side = np.cross(tangent, [0, 0, 1.0])
    if np.linalg.norm(side) < 1e-8:
        side = np.cross(tangent, [0, 1.0, 0])
    side /= np.linalg.norm(side)
    other = np.cross(tangent, side)
    steps = np.arange(0, length + step / 2, step)
    angles = np.linspace(0, 2 * np.pi, ntheta, endpoint=False)
    return (p0[None, None, :] + steps[:, None, None] * tangent[None, None, :]
            + radius * (np.cos(angles)[None, :, None] * side[None, None, :]
                        + np.sin(angles)[None, :, None] * other[None, None, :])).reshape(-1, 3)


def pack(points):
    records = np.zeros((len(points), 16), np.uint8)
    records[:, :12].view("<f4").reshape(-1, 3)[:] = np.asarray(points, np.float32)
    return records.tobytes()


def write_las(path, points):
    points = np.asarray(points, float)
    header = bytearray(227)
    header[:4] = b"LASF"
    header[24:26] = bytes([1, 2])
    struct.pack_into("<HIIBHI", header, 94, 227, 227, 0, 0, 20, len(points))
    struct.pack_into("<6d", header, 131, .001, .001, .001, 0, 0, 0)
    records = np.zeros((len(points), 20), np.uint8)
    records[:, :12].view("<i4")[:] = np.rint(points * 1000)
    path.write_bytes(bytes(header) + records.tobytes())


def decode(payload):
    verts, faces = surface.unpack_surface(payload)
    return np.asarray(verts), np.asarray(faces).astype(np.int64)


def components(verts, faces):
    edges = np.concatenate((faces[:, (0, 1)], faces[:, (1, 2)], faces[:, (2, 0)]))
    graph = coo_matrix((np.ones(len(edges), np.int8), (edges[:, 0], edges[:, 1])),
                       shape=(len(verts), len(verts)))
    count, labels = connected_components(graph, directed=False)
    return count, labels


def volume(verts, faces):
    tri = verts.astype(np.float64)[faces]
    return float(np.einsum("ij,ij->i", tri[:, 0], np.cross(tri[:, 1], tri[:, 2])).sum() / 6.0)


def euler_characteristic(verts, faces):
    edges = np.concatenate((faces[:, (0, 1)], faces[:, (1, 2)], faces[:, (2, 0)]))
    keys = (np.minimum(edges[:, 0], edges[:, 1]).astype(np.int64) * len(verts)
            + np.maximum(edges[:, 0], edges[:, 1]))
    return len(verts) - len(np.unique(keys)) + len(faces)


def assert_watertight(verts, faces):
    assert len(verts) > 0 and len(faces) > 0
    assert np.isfinite(verts).all()
    assert faces.min() >= 0 and faces.max() < len(verts)
    assert (faces[:, 0] != faces[:, 1]).all()
    assert (faces[:, 1] != faces[:, 2]).all()
    assert (faces[:, 2] != faces[:, 0]).all()
    edges = np.concatenate((faces[:, (0, 1)], faces[:, (1, 2)], faces[:, (2, 0)]))
    lo = np.minimum(edges[:, 0], edges[:, 1]).astype(np.int64)
    hi = np.maximum(edges[:, 0], edges[:, 1]).astype(np.int64)
    _, counts = np.unique(lo * len(verts) + hi, return_counts=True)
    assert (counts == 2).all(), "存在边界边或非流形边"
    directed = edges[:, 0].astype(np.int64) * len(verts) + edges[:, 1]
    assert len(np.unique(directed)) == len(directed), "三角形绕向不一致"
    assert volume(verts, faces) > 0, "曲面法向未朝外"


def make_client(tmp_path, monkeypatch, points, name="cloud.las"):
    source = tmp_path / name
    write_las(source, points)
    monkeypatch.setenv("MINE_CLOUD_FILE", str(source))
    monkeypatch.delenv("MINE_CLOUD_REFERENCE", raising=False)
    app = FastAPI()
    app.include_router(api.create_router())
    return TestClient(app)


def test_surface_binary_layout_and_watertight_tube():
    points = tube([0, 0, 0], [20, 0, 0], 1.5)
    payload = surface.build_surface(pack(points))
    nv, nf = struct.unpack_from("<II", payload, 0)
    assert nv > 1000 and nf > 2000
    assert len(payload) == 8 + 12 * nv + 12 * nf
    verts, faces = decode(payload)
    assert verts.dtype == np.float32 and faces.dtype == np.int64
    assert_watertight(verts, faces)
    assert components(verts, faces)[0] == 1
    assert np.allclose(verts.min(0), points.min(0), atol=.6)
    assert np.allclose(verts.max(0), points.max(0), atol=.6)
    radius = np.hypot(verts[:, 1], verts[:, 2])
    assert 1.3 < float(radius.max()) < 1.9
    assert 120 < volume(verts, faces) < 180


def test_surface_closes_synthetic_hole():
    points = tube([0, 0, 0], [20, 0, 0], 1.5)
    hole = np.array([10.0, 0.0, 1.5])
    keep = np.linalg.norm(points - hole, axis=1) > 1.2
    assert len(points) - int(keep.sum()) > 100
    intact = surface.build_surface(pack(points))
    patched = surface.build_surface(pack(points[keep]))
    iv, iff = decode(intact)
    hv, hf = decode(patched)
    assert_watertight(hv, hf)
    assert components(hv, hf)[0] == 1
    gap = np.min(np.linalg.norm(hv.astype(np.float64) - hole, axis=1))
    assert gap < 1.0, "破洞没有在三维体素中被封闭"
    assert abs(volume(hv, hf) - volume(iv, iff)) / volume(iv, iff) < .1


def test_surface_fuses_crossing_junction():
    points = np.vstack([tube([-10, 0, 0], [10, 0, 0], 1.5),
                        tube([0, -10, 0], [0, 10, 0], 1.5)])
    payload = surface.build_surface(pack(points))
    verts, faces = decode(payload)
    assert_watertight(verts, faces)
    assert components(verts, faces)[0] == 1, "交叉口应融合成单一连续曲面"
    for arm in ([9.5, 0, 0], [-9.5, 0, 0], [0, 9.5, 0], [0, -9.5, 0]):
        nearest = np.min(np.linalg.norm(verts.astype(np.float64) - arm, axis=1))
        assert nearest < .6, f"未覆盖支巷 {arm}"
    assert 220 < volume(verts, faces) < 320


def test_surface_keeps_loop_open_and_covers_all_branches():
    ring = np.vstack([tube([-10, -5, 0], [10, -5, 0], 1.5),
                      tube([10, -5, 0], [10, 5, 0], 1.5),
                      tube([10, 5, 0], [-10, 5, 0], 1.5),
                      tube([-10, 5, 0], [-10, -5, 0], 1.5)])
    verts, faces = decode(surface.build_surface(pack(ring)))
    assert_watertight(verts, faces)
    assert components(verts, faces)[0] == 1
    assert euler_characteristic(verts, faces) == 0, "环路中间的洞不应被填实"

    branch = np.vstack([tube([-10, 0, 0], [10, 0, 0], 1.5),
                        tube([0, 0, 0], [0, 10, 0], 1.5)])
    verts, faces = decode(surface.build_surface(pack(branch)))
    assert_watertight(verts, faces)
    assert components(verts, faces)[0] == 1
    for probe in ([9.5, 0, 0], [-9.5, 0, 0], [0, 9.5, 0]):
        assert np.min(np.linalg.norm(verts.astype(np.float64) - probe, axis=1)) < .6
    assert 160 < volume(verts, faces) < 260


def test_surface_keeps_overpass_separated():
    lower = tube([-10, 0, 0], [10, 0, 0], 1.2)
    upper = tube([0, -10, 4.8], [0, 10, 4.8], 1.2)
    payload = surface.build_surface(pack(np.vstack([lower, upper])))
    verts, faces = decode(payload)
    assert_watertight(verts, faces)
    count, labels = components(verts, faces)
    assert count == 2, "立交上下两层应各自闭合，不能粘连成一个实体"
    assert min(np.bincount(labels)) > 1000
    for label in range(count):
        z = verts[labels == label, 2]
        assert z.max() < 2.4 or z.min() > 3.0


def test_surface_keeps_parallel_drifts_separated():
    points = np.vstack([tube([0, -10, 0], [0, 10, 0], 1.2),
                        tube([4.8, -10, 0], [4.8, 10, 0], 1.2)])
    verts, faces = decode(surface.build_surface(pack(points)))
    assert_watertight(verts, faces)
    count, labels = components(verts, faces)
    assert count == 2, "相邻平行巷之间的岩柱不应被闭运算误黏"
    for label in range(count):
        x = verts[labels == label, 0]
        assert x.max() < 2.4 or x.min() > 2.4


def test_surface_endpoint_cache_and_engineering_unchanged(tmp_path, monkeypatch):
    points = tube([0, 0, 0], [20, 0, 0], 1.5)
    client = make_client(tmp_path, monkeypatch, points)
    info = client.get("/api/cloud").json()
    packed_points = client.get("/api/cloud/points").content
    section = client.get("/api/cloud/section/0/1").json()
    csv = client.get("/api/cloud/stations/0.csv").content
    interval = dict(route=0, start=0, end=5, reference_area=np.pi * 1.5 ** 2)
    measured = client.post("/api/cloud/volume", json=interval).json()
    assert measured["covered"] > 0

    calls = []
    original = api.build_surface

    def counted(payload):
        calls.append(1)
        return original(payload)

    monkeypatch.setattr(api, "build_surface", counted)
    first = client.get("/api/cloud/surface")
    assert first.status_code == 200
    assert first.headers["content-type"] == "application/octet-stream"
    verts, faces = decode(first.content)
    assert_watertight(verts, faces)
    again = client.get("/api/cloud/surface")
    assert again.content == first.content
    assert len(calls) == 1, "同一 dataset 的曲面应命中缓存"

    assert client.get("/api/cloud").json() == info
    assert client.get("/api/cloud/points").content == packed_points
    assert client.get("/api/cloud/section/0/1").json() == section
    assert client.get("/api/cloud/stations/0.csv").content == csv
    assert client.post("/api/cloud/volume", json=interval).json() == measured


def test_surface_import_isolation_and_eviction(tmp_path, monkeypatch):
    client = make_client(tmp_path, monkeypatch, tube([0, 0, 0], [20, 0, 0], 1.5))
    calls = []
    original = api.build_surface

    def counted(payload):
        calls.append(1)
        return original(payload)

    monkeypatch.setattr(api, "build_surface", counted)
    base = client.get("/api/cloud/surface")
    assert base.status_code == 200 and len(calls) == 1

    def import_points(points):
        path = tmp_path / f"import-{len(calls)}.las"
        write_las(path, points)
        response = client.post("/api/cloud/import", content=path.read_bytes(),
                               headers={"content-type": "application/octet-stream"})
        assert response.status_code == 200, response.text
        return response.json()["dataset_id"]

    first = import_points(tube([0, 0, 0], [20, 0, 0], 1.0))
    one = client.get("/api/cloud/surface", params={"dataset_id": first})
    assert one.status_code == 200 and one.content != base.content
    assert len(calls) == 2
    assert client.get("/api/cloud/surface", params={"dataset_id": first}).content == one.content
    assert len(calls) == 2
    assert client.get("/api/cloud/surface").content == base.content
    assert client.get("/api/cloud/points", params={"dataset_id": first}).content != \
        client.get("/api/cloud/points").content

    import_points(tube([0, 0, 0], [20, 0, 0], 1.2))
    third = import_points(tube([0, 0, 0], [20, 0, 0], 1.1))
    # 临时数据集只保留最近两份，被淘汰数据的曲面缓存一并清除
    assert client.get("/api/cloud/surface", params={"dataset_id": first}).status_code == 410
    assert client.get("/api/cloud/points", params={"dataset_id": first}).status_code == 410
    newest = client.get("/api/cloud/surface", params={"dataset_id": third})
    assert newest.status_code == 200
    assert client.get("/api/cloud/surface").content == base.content
    assert client.get("/api/cloud/surface", params={"dataset_id": "missing"}).status_code == 410


def test_surface_failure_is_isolated_and_retryable(tmp_path, monkeypatch):
    client = make_client(tmp_path, monkeypatch, tube([0, 0, 0], [20, 0, 0], 1.5))
    base = client.get("/api/cloud/surface")
    assert base.status_code == 200
    source = tmp_path / "other.las"
    write_las(source, tube([0, 0, 0], [20, 0, 0], 1.2))
    imported = client.post("/api/cloud/import", content=source.read_bytes(),
                           headers={"content-type": "application/octet-stream"})
    dataset_id = imported.json()["dataset_id"]

    calls = []
    original = api.build_surface

    def broken(payload):
        calls.append(1)
        raise ValueError("模拟曲面重建失败")

    monkeypatch.setattr(api, "build_surface", broken)
    failed = client.get("/api/cloud/surface", params={"dataset_id": dataset_id})
    assert failed.status_code == 422
    assert "模拟曲面重建失败" in failed.json()["detail"]
    assert len(calls) == 1
    again = client.get("/api/cloud/surface", params={"dataset_id": dataset_id})
    assert again.status_code == 422 and len(calls) == 2, "失败不应写缓存，再次请求必须重试"
    assert client.get("/api/cloud/points", params={"dataset_id": dataset_id}).status_code == 200
    assert client.get("/api/cloud/section/0/1", params={"dataset_id": dataset_id}).status_code == 200
    assert client.get("/api/cloud/surface").content == base.content, "导入失败不应影响默认工程"
    monkeypatch.setattr(api, "build_surface", original)
    retried = client.get("/api/cloud/surface", params={"dataset_id": dataset_id})
    assert retried.status_code == 200
    retried_verts, retried_faces = decode(retried.content)
    assert_watertight(retried_verts, retried_faces)


def test_surface_rejects_invalid_points():
    with pytest.raises(ValueError):
        surface.build_surface(b"\x00")
    with pytest.raises(ValueError):
        surface.build_surface(bytes(16 * 20))
    points = np.zeros((100, 3), np.float32)
    points[0, 0] = np.nan
    with pytest.raises(ValueError):
        surface.build_surface(pack(points))
    with pytest.raises(ValueError):
        surface.unpack_surface(b"")


def test_surface_cache_respects_entry_limit(tmp_path, monkeypatch):
    monkeypatch.setattr(api, "SURFACE_CACHE_ENTRIES", 1)
    client = make_client(tmp_path, monkeypatch, tube([0, 0, 0], [20, 0, 0], 1.5))
    calls = []
    original = api.build_surface

    def counted(payload):
        calls.append(1)
        return original(payload)

    monkeypatch.setattr(api, "build_surface", counted)
    assert client.get("/api/cloud/surface").status_code == 200
    assert len(calls) == 1
    assert client.get("/api/cloud/surface").status_code == 200
    assert len(calls) == 1

    source = tmp_path / "other.las"
    write_las(source, tube([0, 0, 0], [20, 0, 0], 1.2))
    imported = client.post("/api/cloud/import", content=source.read_bytes(),
                           headers={"content-type": "application/octet-stream"})
    dataset_id = imported.json()["dataset_id"]
    assert client.get("/api/cloud/surface", params={"dataset_id": dataset_id}).status_code == 200
    assert len(calls) == 2
    # 条目上限为 1，默认数据的曲面已被淘汰，需重新计算
    assert client.get("/api/cloud/surface").status_code == 200
    assert len(calls) == 3


def test_surface_builds_are_serialized(tmp_path, monkeypatch):
    client = make_client(tmp_path, monkeypatch, tube([0, 0, 0], [20, 0, 0], 1.5))
    source = tmp_path / "other.las"
    write_las(source, tube([0, 0, 0], [20, 0, 0], 1.2))
    imported = client.post("/api/cloud/import", content=source.read_bytes(),
                           headers={"content-type": "application/octet-stream"})
    dataset_id = imported.json()["dataset_id"]

    state = {"active": 0, "peak": 0}
    guard = threading.Lock()
    original = api.build_surface

    def slow(payload):
        with guard:
            state["active"] += 1
            state["peak"] = max(state["peak"], state["active"])
        try:
            time.sleep(.2)
            return original(payload)
        finally:
            with guard:
                state["active"] -= 1

    monkeypatch.setattr(api, "build_surface", slow)
    barrier = threading.Barrier(2)

    def fetch(params):
        barrier.wait()
        return client.get("/api/cloud/surface", params=params)

    with ThreadPoolExecutor(2) as pool:
        results = [pool.submit(fetch, {}), pool.submit(fetch, {"dataset_id": dataset_id})]
        responses = [future.result(timeout=60) for future in results]
    assert all(response.status_code == 200 for response in responses)
    assert state["peak"] == 1, "曲面重建应串行执行，限制内存峰值"


def test_surface_padded_grid_memory_is_bounded(monkeypatch):
    points = tube([0, 0, 0], [20, 0, 0], 1.5)
    monkeypatch.setattr(surface, "MAX_PADDED_VOXELS", 50_000)
    with pytest.raises(ValueError, match="内存限制"):
        surface.build_surface(pack(points))


@pytest.mark.skipif(not (os.environ.get("MINE_SURFACE_REAL") and REAL.exists()),
                    reason="设置 MINE_SURFACE_REAL=1 后跑泰安实测曲面")
def test_real_taian_cloud_is_single_watertight_surface():
    from backend.pointcloud.analysis import analyze

    info, _, packed_points = analyze(REAL)
    started = time.perf_counter()
    payload = surface.build_surface(packed_points)
    elapsed = time.perf_counter() - started
    verts, faces = decode(payload)
    assert_watertight(verts, faces)
    count, labels = components(verts, faces)
    assert count == 1, "泰安主网应为单一连续外表面"
    genus = (2 - euler_characteristic(verts, faces)) / 2
    assert genus == 5, f"泰安应保留 5 个真实环路，而不是薄壳残留的小穿孔（实际亏格 {genus}）"
    assert np.allclose(verts.min(0), np.min(np.frombuffer(packed_points, "<f4")
                                            .reshape(-1, 4)[:, :3], axis=0), atol=.6)
    assert np.allclose(verts.max(0), np.max(np.frombuffer(packed_points, "<f4")
                                            .reshape(-1, 4)[:, :3], axis=0), atol=.6)
    # 每一台有效断面附近都应有曲面，且投影覆盖接近全部点云
    stations = [np.asarray(s["center"]) for route in info["routes"] for s in route["stations"]
                if s["valid"] and s["center"]]
    radii = []
    for station in stations[::5]:
        radii.append(float(np.min(np.linalg.norm(verts.astype(np.float64) - station, axis=1))))
    assert max(radii) < 3.0
    points = np.frombuffer(packed_points, "<f4").reshape(-1, 4)[:, :3]
    cell = .5
    offset = points.min(0)[:2]
    point_cells = set(map(tuple, np.floor((points[:, :2] - offset) / cell).astype(np.int64).tolist()))
    mesh_cells = set(map(tuple, np.floor((verts[:, :2] - offset) / cell).astype(np.int64).tolist()))
    assert len(point_cells & mesh_cells) / len(point_cells) > .95
    assert elapsed < 120, f"泰安曲面重建耗时 {elapsed:.1f}s"
    print(f"泰安曲面: {len(verts)} 顶点, {len(faces)} 三角形, {elapsed:.1f}s, "
          f"连通块 {count}, 亏格 {genus:.0f}, 体积 {volume(verts, faces):.0f} m3")

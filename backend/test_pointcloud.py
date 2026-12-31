"""不依赖实测数据的 LAS 读取、断面、双期比较及工程接口回归。"""
import struct

import numpy as np
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend.pointcloud import analysis, api


def tube(radius):
    angles = np.tile(np.linspace(0, 2*np.pi, 480, endpoint=False), 21)
    return np.column_stack((
        radius*np.cos(angles),
        np.repeat(np.arange(21), 480),
        150 + radius*np.sin(angles),
    ))


def write_las(path, radius, shift=0, points=None):
    if points is None:
        points = tube(radius)
    header = bytearray(227)
    header[:4] = b"LASF"
    header[24:26] = bytes([1, 2])
    struct.pack_into("<HIIBHI", header, 94, 227, 227, 0, 3, 62, len(points))
    struct.pack_into("<6d", header, 131, .001, .001, .001, 800+shift, 600., 100.)
    records = np.zeros((len(points), 62), dtype="u1")
    records[:, :12].view("<i4")[:] = np.rint((points - [shift, 0, 100]) * 1000)
    records[:, 28:34].view("<u2")[:] = [256, 1024, 65535]
    path.write_bytes(bytes(header) + records.tobytes())


def test_las_layout_and_bounds(tmp_path):
    path = tmp_path / "current.las"
    write_las(path, 2)
    xyz, rgb, origin = analysis.read_las(path)
    assert np.allclose(xyz + origin - [800,600,0], tube(2), atol=.00051)
    assert list(rgb[0]) == [1, 4, 255]
    assert list(origin) == [798, 600, 148]
    path.write_bytes(path.read_bytes()[:-1])
    with pytest.raises(ValueError):
        analysis.read_las(path)


def test_reject_gaps():
    scan = tube(2)[:, [0,2]]
    assert analysis.section(scan[scan[:,0] > 0]) is None
    assert analysis.section(scan[:30]) is None


def test_repeat_survey_and_volume(tmp_path, monkeypatch):
    path, reference = tmp_path/"now.las", tmp_path/"before.las"
    write_las(path, 2)
    write_las(reference, 1.95, shift=2)
    monkeypatch.setenv("MINE_CLOUD_FILE", str(path))
    monkeypatch.setenv("MINE_CLOUD_REFERENCE", str(reference))
    app = FastAPI()
    app.include_router(api.create_router())
    c = TestClient(app)
    info = c.get("/api/cloud").json()
    assert info["reference"] and info["count"] == 10080
    rows = info["routes"][0]["stations"]
    row = rows[1]
    assert row["area"] == pytest.approx(4*np.pi, rel=.005)
    assert row["height"] == pytest.approx(4, abs=.002)
    assert len(rows) >= 19
    displacement = np.linalg.norm(row["outline"], axis=1) - np.linalg.norm(row["previous"], axis=1)
    assert np.allclose(displacement, .05, atol=.001)
    assert len(c.get("/api/cloud/points").content) == 10080*16
    assert len(c.get("/api/cloud/section/0/1").json()) == 480
    assert c.get("/api/cloud/section/0/-1").status_code == 404
    assert c.get("/api/cloud/stations/0.csv").content.startswith(b"\xef\xbb\xbf")
    params = dict(route=0, start=0, end=4, reference_area=12.)
    result = c.post("/api/cloud/volume", json=params).json()
    assert result["covered"] == 4 and result["skipped"] == 0
    assert result["volume"] == pytest.approx(16*np.pi, rel=.005)
    assert c.post("/api/cloud/volume", json=dict(params, end=25)).status_code == 422


def test_unconfigured(tmp_path, monkeypatch):
    monkeypatch.setattr(api, "DEFAULT", tmp_path/"missing.las")
    monkeypatch.delenv("MINE_CLOUD_FILE", raising=False)
    app = FastAPI()
    app.include_router(api.create_router())
    assert TestClient(app).get("/api/cloud").json() is None

def test_rotated_tunnel_and_junction(tmp_path):
    path = tmp_path / "other.las"
    straight = tube(2)
    # 不同走向、位置和长度。轴线只从坐标估计。
    straight = np.vstack([straight + [0, dy, 0] for dy in [0, .25, .5, .75]])
    theta = np.deg2rad(130)
    straight[:, :2] = straight[:, :2] @ [[np.cos(theta), np.sin(theta)],
                                         [-np.sin(theta), np.cos(theta)]]
    write_las(path, 2, points=straight + [2000, 500, 8])
    info, _, _ = analysis.analyze(path)
    assert len(info["routes"]) == 1
    route = info["routes"][0]
    assert route["covered"] >= 15
    assert np.median([r["area"] for r in route["stations"] if r["valid"]]) == pytest.approx(4*np.pi, rel=.02)

    vertical = tube(1.5) - [0, 10, 0]
    cross = np.concatenate([vertical, vertical[:, [1, 0, 2]]])
    write_las(path, 1.5, points=cross)
    info, _, _ = analysis.analyze(path)
    assert len(info["routes"]) == 4
    for route in info["routes"]:
        assert any(s["reason"] == "疑似交叉口" and not s["valid"] for s in route["stations"])


def test_import_uses_independent_dataset(tmp_path, monkeypatch):
    source = tmp_path / "test.las"
    write_las(source, 2)
    monkeypatch.setenv("MINE_CLOUD_FILE", str(source))
    monkeypatch.delenv("MINE_CLOUD_REFERENCE", raising=False)
    app = FastAPI()
    app.include_router(api.create_router())
    c = TestClient(app)
    initial = c.get("/api/cloud").json()
    data = tmp_path / "new.las"
    write_las(data, 1.5)
    headers = {"content-type": "application/octet-stream"}
    imported = c.post("/api/cloud/import", content=data.read_bytes(), headers=headers)
    assert imported.status_code == 200, imported.text
    query = {"dataset_id": imported.json()["dataset_id"]}
    assert imported.json()["routes"][0]["stations"][5]["area"] == pytest.approx(2.25*np.pi, rel=.01)
    assert c.get("/api/cloud/points", params=query).content != c.get("/api/cloud/points").content
    assert c.get("/api/cloud/section/0/5", params=query).is_success
    assert c.get("/api/cloud/stations/0.csv", params=query).is_success
    result = c.post("/api/cloud/volume", params=query, json=dict(route=0, start=0, end=5, reference_area=10))
    assert result.json()["volume"] == pytest.approx(5*2.25*np.pi, rel=.01)
    assert c.post("/api/cloud/import", content=b"corrupt", headers=headers).status_code == 422
    assert c.get("/api/cloud").json() == initial
    assert c.get("/api/cloud/points?dataset_id=missing").status_code == 410
    monkeypatch.setattr(api, "MAX_UPLOAD", 10)
    assert c.post("/api/cloud/import", content=b"too many bytes", headers=headers).status_code == 413

from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from backend.main import create_app
from backend.topics import load_snapshot, read_topic
from backend.topics.surface_deformation.prepare_snapshot import build

ENV = "MINE_TOPIC_SURFACE_DEFORMATION_FILE"


def test_demo_and_query(tmp_path, monkeypatch):
    monkeypatch.delenv(ENV, raising=False)
    topic = read_topic(Path(__file__).parent)
    data = load_snapshot(topic)
    assert data.demo and data.unit == "mm"
    assert data.points[2].value == -1.5 and data.points[3].value is None
    assert all(point.abnormal is None for point in data.points)
    client = TestClient(create_app(tmp_path))
    current = client.get("/api/topics/surface_deformation").json()
    for question, expected in [("平均值", "0.5 mm"), ("D2", "-1.5 mm"), ("D3", "缺测")]:
        payload = dict(topic_id=topic.id, revision=current["revision"], text=question)
        result = client.post("/api/query", json=payload)
        assert result.status_code == 200 and expected in result.json()["answer"]


def test_registered_subset(tmp_path, monkeypatch):
    campus, local = tmp_path / "c.csv", tmp_path / "l.csv"
    campus.write_text("point_id,LOS_mm_20261218,rate_mm_yr\nB,,8\nA,-3.1,3\nC,4,6\n")
    local.write_text("point_id,east_m,north_m,height_m\nB,12,1,-2\nA,3,5,7\n")
    data = build(campus, local)
    assert not data.demo and data.coordinates == "mine_local_enh_m"
    assert [p.id for p in data.points] == ["A", "B"]
    assert data.points[0].pos == [3, 5, 7] and data.points[0].value == -3.1
    assert data.points[1].value is None
    path = tmp_path / "external.json"
    path.write_text(data.model_dump_json(), encoding="utf8")
    monkeypatch.setenv(ENV, str(path))
    assert load_snapshot(read_topic(Path(__file__).parent)) == data


@pytest.mark.parametrize("rows", ["", "A,0,1,2\nA,1,2,3", "A,nan,1,2", "C,1,2,3", "A,1,2"])
def test_reject_invalid_registration(tmp_path, rows):
    campus, local = tmp_path / "c.csv", tmp_path / "l.csv"
    campus.write_text("point_id,LOS_mm_20261218\nA,0\n")
    local.write_text("point_id,east_m,north_m,height_m\n" + rows)
    with pytest.raises(ValueError):
        build(campus, local)


def test_absolute_coordinates_are_not_registration(tmp_path):
    campus = tmp_path / "c.csv"
    campus.write_text("point_id,E4548_m,N4548_m,LOS_mm_20261218\nA,500000,3500000,0\n")
    with pytest.raises(ValueError):
        build(campus, campus)

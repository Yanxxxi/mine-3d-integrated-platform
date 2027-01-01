"""把 2026 年校内点表与另行配准的井口局部坐标按编号关联。离线执行。"""
import argparse
import csv
from pathlib import Path
from tempfile import NamedTemporaryFile

from backend.topics import Snapshot


def read_table(path: Path, fields: set[str]) -> dict[str, dict[str, str]]:
    with path.open(encoding="utf-8-sig", newline="") as src:
        reader = csv.DictReader(src)
        if not fields.issubset(reader.fieldnames or []):
            raise ValueError(f"{path.name} 表头需包含 {sorted(fields)}")
        rows = {}
        for row in reader:
            key = (row["point_id"] or "").strip()
            if not key or key in rows or None in row or None in row.values():
                raise ValueError(f"{path.name} 第 {reader.line_num} 行错列、编号为空或重复")
            rows[key] = row
    return rows


def build(campus_csv: Path, registered_csv: Path) -> Snapshot:
    column = "LOS_mm_20261218"
    campus = read_table(campus_csv, {"point_id", column})
    local = read_table(registered_csv, {"point_id", "east_m", "north_m", "height_m"})
    if not local or local.keys() - campus.keys():
        raise ValueError("配准表应含至少一个点，且所有编号都应存在于校园点表")
    points = []
    for key, row in sorted(local.items()):
        value = campus[key][column].strip()
        points.append({
            "id": key,
            "pos": [float(row[k]) for k in ("east_m", "north_m", "height_m")],
            "value": float(value) if value else None,
        })
    return Snapshot(
        schema_version="1", topic_id="surface_deformation", unit="mm",
        coordinates="mine_local_enh_m", demo=False, epoch="2026-12-18",
        source="2026 年南湖校区 Sentinel-1 升轨。仅包含已配准像元，首期为 2026-01-09。",
        algorithm="SBAS v1，HyP3 和 MintPy 1.6.4。视线向位移，正值朝向卫星。",
        points=points,
    )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("campus_csv", type=Path)
    parser.add_argument("registered_csv", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    target = args.output.resolve()
    if target.suffix.lower() != ".json" or target.is_relative_to(Path(__file__).resolve().parents[3]):
        parser.error("请使用仓库外的私有 JSON 路径")
    data = build(args.campus_csv, args.registered_csv)
    target.parent.mkdir(exist_ok=True, parents=True)
    with NamedTemporaryFile(dir=target.parent, delete=False, mode="w", encoding="utf8") as tmp:
        tmp.write(data.model_dump_json(indent=2))
    Path(tmp.name).replace(target)
    print(f"已写入 {len(data.points)} 个已配准点。")


if __name__ == "__main__":
    main()

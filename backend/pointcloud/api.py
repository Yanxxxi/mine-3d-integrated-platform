"""默认工程和临时导入分开存储。浏览器只能传文件内容，不能指定服务器路径。"""
from collections import OrderedDict
import csv
import io
import logging
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Lock
from uuid import uuid4

from fastapi import APIRouter, HTTPException, Request, Response
from fastapi.responses import JSONResponse
from starlette.concurrency import run_in_threadpool
from pydantic import BaseModel, ConfigDict, Field

from ..cloud_volume import integrate
from .analysis import analyze
from .surface import build_surface

MAX_UPLOAD = 256 * 1024 * 1024
DEFAULT = Path(__file__).resolve().parents[2] / "山东泰安井巷数据1.las"
SURFACE_CACHE_ENTRIES = 4
SURFACE_CACHE_BYTES = 64 * 1024 * 1024


class Interval(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)
    route: int = Field(ge=0)
    start: float
    end: float
    reference_area: float = Field(gt=0, le=10000)


def create_router():
    router = APIRouter(prefix="/api/cloud", tags=["点云工程"])
    path = Path(os.environ.get("MINE_CLOUD_FILE", DEFAULT))
    prior = os.environ.get("MINE_CLOUD_REFERENCE")
    lock = Lock()
    compute = Lock()
    surface_lock = Lock()
    imports = OrderedDict()
    cache = None
    surface_cache = OrderedDict()

    def process(source, reference=None):
        with compute:
            try:
                return analyze(source, reference)
            except ValueError as exc:
                raise HTTPException(422, str(exc)) from exc
            except OSError as exc:
                logging.getLogger(__name__).warning("LAS 读取失败 %s", type(exc).__name__)
                raise HTTPException(422, "请检查点云及参考期文件路径") from exc

    def dataset(dataset_id: str = ""):
        nonlocal cache
        with lock:
            if dataset_id:
                if dataset_id not in imports:
                    raise HTTPException(410, "该临时点云已失效，请重新导入")
                imports.move_to_end(dataset_id)
                return imports[dataset_id]
            if cache is None:
                cache = process(path, Path(prior) if prior else None)
            return cache

    def rows(route, dataset_id):
        routes = dataset(dataset_id)[0]["routes"]
        if not 0 <= route < len(routes):
            raise HTTPException(404, "不存在该巷段")
        return routes[route]["stations"]

    @router.post("/import")
    async def import_cloud(request: Request):
        if request.headers.get("content-type") != "application/octet-stream":
            raise HTTPException(415, "请以二进制方式导入 LAS 文件")
        with TemporaryDirectory(prefix="mine-las-") as tmp:
            source = Path(tmp) / "scan.las"
            size = 0
            with source.open("wb") as file:
                async for chunk in request.stream():
                    size += len(chunk)
                    if size > MAX_UPLOAD:
                        raise HTTPException(413, "LAS 文件不能超过 256 MiB")
                    file.write(chunk)
            result = await run_in_threadpool(process, source)
        key = uuid4().hex
        with lock:
            imports[key] = result
            while len(imports) > 2:
                old, _ = imports.popitem(last=False)
                surface_cache.pop(old, None)
        return JSONResponse(dict(result[0], dataset_id=key))

    @router.get("")
    def info():
        if path == DEFAULT and not path.exists():
            return None
        return JSONResponse(dict(dataset()[0], filename=path.name))

    @router.get("/points")
    def points(dataset_id: str = ""):
        return Response(dataset(dataset_id)[2], media_type="application/octet-stream")

    @router.get("/surface")
    def surface(dataset_id: str = ""):
        """展示用三维表面；与工程分析/方量互不影响，按 dataset_id 缓存。"""
        source = dataset(dataset_id)
        with lock:
            entry = surface_cache.get(dataset_id)
            if entry is not None:
                surface_cache.move_to_end(dataset_id)
                payload, error = entry
                if error:
                    raise HTTPException(422, error)
                return Response(payload, media_type="application/octet-stream")
        with surface_lock:
            with lock:
                entry = surface_cache.get(dataset_id)
                if entry is not None:
                    surface_cache.move_to_end(dataset_id)
                    payload, error = entry
                    if error:
                        raise HTTPException(422, error)
                    return Response(payload, media_type="application/octet-stream")
            try:
                payload, error = build_surface(source[2]), ""
            except ValueError as exc:
                payload, error = None, str(exc) or "三维展示曲面重建失败"
            except MemoryError:
                payload, error = None, "三维展示曲面重建内存不足，请分区导入"
                logging.getLogger(__name__).warning("三维展示曲面重建内存不足")
            except Exception:
                payload, error = None, "三维展示曲面重建失败，请重新导入"
                logging.getLogger(__name__).exception("三维展示曲面重建失败")
            # 失败不写缓存：再次请求会重试，不会把一次偶发失败永久钉死。
            if payload is not None:
                with lock:
                    if not dataset_id or dataset_id in imports:
                        surface_cache[dataset_id] = (payload, "")
                        surface_cache.move_to_end(dataset_id)
                        total = sum(len(value[0]) for value in surface_cache.values() if value[0])
                        while (len(surface_cache) > SURFACE_CACHE_ENTRIES
                               or total > SURFACE_CACHE_BYTES) and len(surface_cache) > 1:
                            _, (old, _) = surface_cache.popitem(last=False)
                            total -= len(old) if old else 0
            if error:
                raise HTTPException(422, error)
            return Response(payload, media_type="application/octet-stream")

    @router.get("/section/{route}/{station}")
    def section(route: int, station: int, dataset_id: str = ""):
        if not 0 <= station < len(rows(route, dataset_id)):
            raise HTTPException(404, "不存在该断面")
        return JSONResponse(dataset(dataset_id)[1][route][station])

    @router.post("/volume")
    def volume(interval: Interval, dataset_id: str = ""):
        try:
            return integrate(rows(interval.route, dataset_id), interval.start, interval.end, interval.reference_area)
        except ValueError as exc:
            raise HTTPException(422, "请输入巷段范围内递增的起止里程") from exc

    @router.get("/stations/{route}.csv")
    def stations(route: int, dataset_id: str = ""):
        buf = io.StringIO()
        writer = csv.writer(buf)
        writer.writerow(["水平里程(m)", "水平跨度(m)", "竖向跨度(m)", "净空面积(m²)", "切片点数", "状态"])
        for row in rows(route, dataset_id):
            writer.writerow([row["s"], row["width"], row["height"], row["area"], row["count"],
                             row["reason"] or "有效"])
        return Response(buf.getvalue().encode("utf-8-sig"), media_type="text/csv",
                        headers={"Content-Disposition": f'attachment; filename="sections-{route}.csv"'})

    return router

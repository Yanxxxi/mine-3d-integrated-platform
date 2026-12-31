"""三维平台的公共服务。各组只需提供独立的专题成果。"""
import hashlib
import logging
import os
from pathlib import Path

from fastapi import FastAPI, HTTPException
from fastapi.staticfiles import StaticFiles
from pydantic import Field
from starlette.concurrency import run_in_threadpool

from .pointcloud.api import create_router as cloud_router
from .exports import Kind, export_files
from .qa import DeepSeekClient, answer
from .topics import Contract, Snapshot, Topic, discover, load_snapshot, module_router

ROOT = Path(__file__).resolve().parent
logger = logging.getLogger(__name__)


class Selection(Contract):
    topic_id: str
    revision: str


class Question(Selection):
    text: str = Field(min_length=1, max_length=500)
    use_ai: bool = False


class Export(Selection):
    kind: Kind


class Reply(Contract):
    answer: str
    mode: str


class Download(Contract):
    name: str
    url: str


class Files(Contract):
    files: list[Download]


class Result(Contract):
    revision: str
    data: Snapshot


def create_app(output_dir=None, web_dist=None, deepseek=None, topics=None):
    app = FastAPI(title="矿井空间信息平台", version="1.0")
    app.include_router(cloud_router())
    registry = discover() if topics is None else topics
    client = deepseek or DeepSeekClient.from_env()
    output = Path(output_dir or os.getenv("MINE_OUTPUT_DIR", ROOT / "output")) / "topics"
    output.mkdir(parents=True, exist_ok=True)

    def read(topic_id: str, revision: str | None = None) -> Result:
        topic = registry.get(topic_id)
        if topic is None:
            raise HTTPException(404, "专题未接入")
        try:
            data = load_snapshot(topic)
            digest = hashlib.sha256(data.model_dump_json().encode()).hexdigest()
        except Exception as exc:
            logger.error("专题加载失败 %s (%s)", topic.id, type(exc).__name__)
            raise HTTPException(503, "专题成果不可用，请联系维护组") from exc
        if revision is not None and revision != digest:
            raise HTTPException(409, "专题成果已更新，请刷新后重试")
        return Result(revision=digest, data=data)

    @app.get("/api/topics")
    def list_topics() -> list[Topic]:
        return list(registry.values())

    @app.get("/api/topics/{topic_id}")
    def get_topic(topic_id: str) -> Result:
        return read(topic_id)

    @app.post("/api/query", response_model=Reply)
    async def query(payload: Question):
        result = await run_in_threadpool(read, payload.topic_id, payload.revision)
        text, mode = await answer(result.data, payload.text.strip(), client, payload.use_ai)
        return {"answer": text, "mode": mode}

    @app.post("/api/exports", response_model=Files)
    def export(payload: Export):
        data = read(payload.topic_id, payload.revision).data
        if not data.points:
            raise HTTPException(409, "当前专题没有点位，无法生成成果")
        try:
            paths = export_files(registry[payload.topic_id], data, payload.kind, output)
        except Exception as exc:
            logger.error("导出失败 %s (%s)", payload.topic_id, type(exc).__name__)
            raise HTTPException(500, "导出失败，请检查服务环境") from exc
        return {"files": [{"name": path.name, "url": "/api/files/" + path.name} for path in paths]}

    for topic in registry.values():
        try:
            router = module_router(topic)
            if router is not None:
                app.include_router(router, prefix=f"/api/modules/{topic.id}", tags=[topic.name])
        except Exception as exc:
            logger.error("专题扩展接口加载失败 %s (%s)", topic.id, type(exc).__name__)

    app.mount("/api/files", StaticFiles(directory=output), name="files")
    dist = Path(web_dist or os.getenv("MINE_WEB_DIST", ROOT.parent / "web" / "dist"))
    if dist.is_dir():
        app.mount("/", StaticFiles(directory=dist, html=True), name="web")
    return app


app = create_app()

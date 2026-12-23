from __future__ import annotations

import os
from typing import Any, Literal

from fastapi import FastAPI, HTTPException
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from . import analytics
from . import lots as lot_figures
from .analytics import AnalyticsError
from .checks import check_collection
from .stats import agreement
from .whisp import DemoWhisp, WhispApi, WhispBackend, WhispError


def choose_backend() -> WhispBackend:
    key = os.getenv("WHISP_API_KEY", "").strip()
    if key:
        return WhispApi(os.getenv("WHISP_BASE_URL", "https://whisp.openforis.org/api"), key)
    return DemoWhisp()


app = FastAPI(title="OIM GIS geo-service", version="0.1.0")
backend: WhispBackend = choose_backend()


class PlotIn(BaseModel):
    id: str
    geometry: dict[str, Any]


class SubmitIn(BaseModel):
    plots: list[PlotIn] = Field(min_length=1, max_length=10_000)


class Reviewed(BaseModel):
    risk: str
    decision: Literal["forest_loss", "no_forest_loss", "unclear"]


class Rows(BaseModel):
    rows: list[dict[str, Any]]


class LotsIn(BaseModel):
    lots: list[dict[str, Any]]
    supplies: list[dict[str, Any]]


class RegressionIn(Rows):
    x: str
    y: str


class ClustersIn(Rows):
    method: Literal["kmeans", "hierarchical", "spatial"]
    variables: list[str] = Field(default=[], max_length=10)
    k: int | None = Field(default=None, ge=2, le=analytics.MAX_CLUSTERS)
    distanceKm: float = Field(default=1.0, gt=0, le=500)


@app.exception_handler(WhispError)
async def whisp_error(_request, exc: WhispError) -> JSONResponse:
    return JSONResponse({"code": exc.code, "message": exc.message}, status_code=exc.status)


@app.exception_handler(AnalyticsError)
async def analytics_error(_request, exc: AnalyticsError) -> JSONResponse:
    return JSONResponse({"code": exc.code, "message": exc.message}, status_code=422)


@app.get("/health")
async def health() -> dict:
    return {"status": "ok", "mode": backend.mode}


@app.post("/plots/check")
async def check(fc: dict[str, Any]) -> dict:
    try:
        return check_collection(fc)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


@app.post("/whisp/jobs", status_code=202)
async def submit(body: SubmitIn) -> dict:
    return {"token": await backend.submit([p.model_dump() for p in body.plots]), "mode": backend.mode}


@app.get("/whisp/jobs/{token}")
async def job(token: str) -> dict:
    return await backend.status(token)


@app.post("/stats/agreement")
async def stats(rows: list[Reviewed]) -> dict:
    return agreement([r.model_dump() for r in rows])


# Plain "def": these are CPU work, so FastAPI runs them in a thread and Whisp polling is not held up.
@app.post("/analytics/overview")
def overview(body: Rows) -> dict:
    return analytics.overview(body.rows)


@app.post("/analytics/regression")
def regression(body: RegressionIn) -> dict:
    return analytics.regression(body.rows, body.x, body.y)


@app.post("/analytics/clusters")
def clusters(body: ClustersIn) -> dict:
    return analytics.clusters(body.rows, body.method, body.variables, body.k, body.distanceKm)


@app.post("/analytics/lots")
def lots(body: LotsIn) -> dict:
    return lot_figures.dashboard(body.lots, body.supplies)

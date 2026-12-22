from __future__ import annotations

import os
from typing import Any, Literal

from fastapi import FastAPI, HTTPException
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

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


@app.exception_handler(WhispError)
async def whisp_error(_request, exc: WhispError) -> JSONResponse:
    return JSONResponse({"code": exc.code, "message": exc.message}, status_code=exc.status)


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

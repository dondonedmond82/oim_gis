"""Client for the Whisp API (https://whisp.openforis.org/api/docs) and an offline demo stand-in."""
from __future__ import annotations

import hashlib
import json
import uuid
from typing import Any, Protocol

import httpx
from shapely.geometry import shape

from .checks import area_ha

EXTERNAL_ID = "external_id"
RISK_FIELDS = ("risk_pcrop", "risk_acrop", "risk_timber")
RUNNING = {"analysis_queued", "analysis_processing"}


class WhispError(Exception):
    def __init__(self, code: str, message: str, status: int = 502):
        super().__init__(message)
        self.code, self.message, self.status = code, message, status


class WhispBackend(Protocol):
    mode: str

    async def submit(self, plots: list[dict]) -> str: ...
    async def status(self, token: str) -> dict: ...


def to_payload(plots: list[dict]) -> dict:
    """Only an opaque ID and the geometry leave the platform.

    Whisp's terms ask users not to submit personal data, so names and other field attributes stay here.
    """
    return {
        "type": "FeatureCollection",
        "features": [
            {"type": "Feature", "properties": {EXTERNAL_ID: str(p["id"])}, "geometry": p["geometry"]}
            for p in plots
        ],
        "analysisOptions": {"externalIdColumn": EXTERNAL_ID, "unitType": "ha", "async": True},
    }


def normalise(feature: dict) -> dict:
    props = feature.get("properties") or {}
    return {
        "id": props.get(EXTERNAL_ID),
        "riskPcrop": props.get("risk_pcrop"),
        "riskAcrop": props.get("risk_acrop"),
        "riskTimber": props.get("risk_timber"),
        "indicators": {k: v for k, v in props.items() if k.startswith("Ind_")},
        "raw": props,
    }


class WhispApi:
    mode = "whisp"

    def __init__(self, base_url: str, api_key: str, transport: httpx.AsyncBaseTransport | None = None):
        self._http = httpx.AsyncClient(
            base_url=base_url.rstrip("/"), timeout=httpx.Timeout(60, connect=15), transport=transport,
            headers={"X-API-KEY": api_key, "Accept": "application/json", "X-Whisp-Agent": "oim-gis"},
        )

    async def _call(self, method: str, path: str, body: Any = None) -> dict:
        try:
            r = await self._http.request(method, path, json=body)
        except httpx.HTTPError as exc:
            raise WhispError("whisp_unreachable", f"Could not reach Whisp: {exc}", 503) from exc
        try:
            payload = r.json()
        except json.JSONDecodeError:
            raise WhispError("whisp_bad_response", f"Whisp answered HTTP {r.status_code} without JSON") from None
        code = payload.get("code", "")
        # Failed analyses arrive as 408/500 *with* an analysis_ code: that is a final job state, not a transport error.
        if code in {"analysis_error", "analysis_timeout", "analysis_job_not_found", "analysis_cancelled"}:
            return payload
        if r.is_error:
            text = payload.get("message", "Whisp rejected the request")
            if payload.get("cause"):
                text += f" ({payload['cause']})"
            raise WhispError(code or "whisp_error", text, r.status_code)
        return payload

    async def submit(self, plots: list[dict]) -> str:
        payload = await self._call("POST", "/submit/geojson", to_payload(plots))
        token = (payload.get("data") or {}).get("token")
        if not token:
            raise WhispError("whisp_bad_response", "Whisp accepted the plots but returned no job token")
        return token

    async def status(self, token: str) -> dict:
        payload = await self._call("GET", f"/status/{token}")
        code, data = payload.get("code"), payload.get("data") or {}
        if code == "analysis_completed":
            return {"state": "completed", "results": [normalise(f) for f in data.get("features", [])]}
        if code in RUNNING:
            return {"state": "running", "percent": data.get("percent")}
        return {"state": "failed", "message": payload.get("cause") or payload.get("message") or code}


class DemoWhisp:
    """INVENTED results so the platform can be tried without an API key or a connection.

    Answers depend only on the plot's coordinates, so they are repeatable. They say nothing about real land.
    """

    mode = "demo"

    def __init__(self) -> None:
        self._jobs: dict[str, list[dict]] = {}

    async def submit(self, plots: list[dict]) -> str:
        token = f"demo-{uuid.uuid4()}"
        self._jobs[token] = [self._invent(p) for p in plots]
        return token

    async def status(self, token: str) -> dict:
        results = self._jobs.get(token)
        if results is None:
            return {"state": "failed", "message": "Demo job lost (the geo-service restarted). Run it again."}
        return {"state": "completed", "results": results}

    @staticmethod
    def _invent(plot: dict) -> dict:
        digest = hashlib.sha256(json.dumps(plot["geometry"], sort_keys=True).encode()).digest()
        tree, crop, before, after = digest[0] < 200, digest[1] < 90, digest[2] < 50, digest[3] < 90
        yn = lambda b: "yes" if b else "no"  # noqa: E731
        if not tree or crop:
            pcrop = acrop = "low"
        else:
            acrop = "high" if after else "more_info_needed"
            pcrop = ("more_info_needed" if after else "low") if before else acrop
        props = {
            EXTERNAL_ID: str(plot["id"]),
            "Ind_01_treecover": yn(tree), "Ind_02_commodities": yn(crop),
            "Ind_03_disturbance_before_2020": yn(before), "Ind_04_disturbance_after_2020": yn(after),
            **DemoWhisp._invent_areas(plot, digest, tree, crop, after),
            "risk_pcrop": pcrop, "risk_acrop": acrop, "risk_timber": acrop, "demo": True,
        }
        return normalise({"properties": props})

    @staticmethod
    def _invent_areas(plot: dict, digest: bytes, tree: bool, crop: bool, after: bool) -> dict:
        """Invented hectares under a few real Whisp column names, so the charts have something to draw."""
        total = area_ha(shape(plot["geometry"]))
        cover = 0.35 + digest[4] / 400 if tree else digest[4] / 2600
        part = lambda b, spread=0.12: max(0.0, min(1.0, cover + (b / 255 - 0.5) * 2 * spread))  # noqa: E731
        return {
            "EUFO_2020": round(total * part(digest[5]), 3),
            "GFC_TC_2020": round(total * part(digest[6]), 3),
            "ESA_TC_2020": round(total * part(digest[7], 0.2), 3),
            "TMF_undist": round(total * cover * digest[8] / 255, 3),
            "GFC_loss_after_2020": round(total * cover * (0.1 + digest[9] / 640), 3) if after else 0.0,
            "Cocoa_ETH": round(total * (0.2 + digest[10] / 400), 3) if crop else 0.0,
        }

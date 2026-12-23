"""Figures behind the traceability dashboard. Refused lots are left out of every weight."""
from __future__ import annotations

from datetime import date, timedelta

import numpy as np

from .analytics import _box, _histogram

MAX_LOTS = 20  # the box plot and the heatmap show the most recent lots


def _day(text: str | None) -> date | None:
    return date.fromisoformat(text[:10]) if text else None


def _bucket(d: date, unit: str) -> date:
    return d - timedelta(days=d.weekday()) if unit == "week" else d.replace(day=1) if unit == "month" else d


def _timeline(lots: list[dict]) -> dict:
    """Lots per period for each step, and the running total of kilos prepared and exported."""
    days = [d for lot in lots for d in (_day(lot[k]) for k in ("initiatedAt", "validatedAt", "exportedAt")) if d]
    if not days:
        return {"unit": "day", "dates": []}
    span = (max(days) - min(days)).days
    unit = "day" if span <= 60 else "week" if span <= 400 else "month"
    dates, d, last = [], _bucket(min(days), unit), _bucket(max(days), unit)
    while d <= last:
        dates.append(d)
        d = d + timedelta(days=1) if unit == "day" else d + timedelta(days=7) if unit == "week" else (d + timedelta(days=32)).replace(day=1)

    def per(key: str, weight: bool) -> list[float]:
        out = dict.fromkeys(dates, 0)
        for lot in lots:
            when = _day(lot[key])
            if when and not (weight and lot["status"] == "rejected"):
                out[_bucket(when, unit)] += lot["kg"] if weight else 1
        return list(out.values())

    prepared, exported = np.cumsum(per("initiatedAt", True)), np.cumsum(per("exportedAt", True))
    return {"unit": unit, "dates": [x.isoformat() for x in dates],
            "initiated": per("initiatedAt", False), "validated": per("validatedAt", False), "exported": per("exportedAt", False),
            "kgExported": exported.tolist(), "kgWaiting": (prepared - exported).tolist()}


def dashboard(lots: list[dict], supplies: list[dict]) -> dict:
    kept = {lot["id"]: lot for lot in lots if lot["status"] != "rejected"}
    used = [s for s in supplies if s["lotId"] in kept]
    recent = lots[-MAX_LOTS:]

    plots: dict[str, dict] = {}
    for s in used:
        p = plots.setdefault(s["plotId"], {"plotCode": s["plotCode"], "areaHa": s["areaHa"], "kg": 0, "lots": []})
        p["kg"] = round(p["kg"] + s["kg"], 2)
        p["lots"].append(kept[s["lotId"]]["code"])

    boxes = []
    for lot in recent:
        density = np.array([s["kg"] / s["areaHa"] for s in used if s["lotId"] == lot["id"] and s["areaHa"] > 0], dtype=float)
        if len(density):
            boxes.append({"code": lot["code"], **_box(density)})

    codes = sorted({(f["level"], f["code"]) for lot in recent for f in lot["findings"]})
    return {
        "timeline": _timeline(lots),
        "histogram": _histogram(np.array([s["kg"] for s in used], dtype=float)) if used else None,
        "boxes": boxes,
        "plots": sorted(plots.values(), key=lambda p: p["plotCode"]),
        "heat": {"findings": [c for _, c in codes], "lots": [lot["code"] for lot in recent],
                 "values": [[next((f["plots"] or 1 for f in lot["findings"] if f["code"] == c), 0) for _, c in codes] for lot in recent]},
    }

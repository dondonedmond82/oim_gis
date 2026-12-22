"""Data quality checks for field plots, run before anything is sent to Whisp.

An *error* makes a plot unusable; a *warning* is shown to the user but does not block analysis.
"""
from __future__ import annotations

from typing import Any

from pyproj import Geod
from shapely import STRtree, make_valid
from shapely.geometry import mapping, shape
from shapely.geometry.base import BaseGeometry

GEOD = Geod(ellps="WGS84")

# Rough bounding box of the Central African Republic (lon/lat). It is a box, not the border:
# it catches gross mistakes such as swapped coordinates, not plots just across a frontier.
CAR_BBOX = (14.3, 2.1, 27.6, 11.1)

MIN_AREA_HA = 0.01
MAX_AREA_HA = 10_000
OVERLAP_SHARE = 0.10
ALLOWED_TYPES = {"Point", "Polygon", "MultiPolygon"}


def area_ha(geom: BaseGeometry) -> float:
    """Geodesic area in hectares, so no projection has to be chosen."""
    if geom.geom_type == "Point":
        return 0.0
    return abs(GEOD.geometry_area_perimeter(geom)[0]) / 10_000


def _in_box(x: float, y: float) -> bool:
    w, s, e, n = CAR_BBOX
    return w <= x <= e and s <= y <= n


def _issue(level: str, code: str, **detail: Any) -> dict:
    return {"level": level, "code": code, **detail}


def _polygons_only(geom: BaseGeometry) -> BaseGeometry | None:
    """make_valid can leave stray lines and points behind; keep only the surfaces."""
    if geom.geom_type in ("Polygon", "MultiPolygon"):
        return geom
    parts = [g for g in getattr(geom, "geoms", []) if g.geom_type in ("Polygon", "MultiPolygon")]
    if not parts:
        return None
    from shapely import unary_union

    return unary_union(parts)


def check_feature(feature: dict, index: int) -> tuple[dict, BaseGeometry | None]:
    props = feature.get("properties") or {}
    code = str(props.get("plot_code") or props.get("id") or feature.get("id") or "").strip()
    issues: list[dict] = []
    if not code:
        code = f"plot-{index + 1:04d}"
        issues.append(_issue("warning", "missing_plot_code", assigned=code))

    out = {"plotCode": code, "properties": props, "geometry": None, "areaHa": None, "issues": issues}

    raw = feature.get("geometry")
    if not raw or raw.get("type") not in ALLOWED_TYPES:
        issues.append(_issue("error", "unsupported_geometry", type=(raw or {}).get("type")))
        return out, None
    try:
        geom = shape(raw)
    except Exception as exc:  # malformed coordinates raise many different types
        issues.append(_issue("error", "unreadable_geometry", detail=str(exc)[:200]))
        return out, None
    if geom.is_empty:
        issues.append(_issue("error", "empty_geometry"))
        return out, None

    minx, miny, maxx, maxy = geom.bounds
    if not (-180 <= minx and maxx <= 180 and -90 <= miny and maxy <= 90):
        issues.append(_issue("error", "not_wgs84_degrees"))
        return out, None

    if not geom.is_valid:
        fixed = _polygons_only(make_valid(geom))
        if fixed is None or fixed.is_empty:
            issues.append(_issue("error", "invalid_geometry"))
            return out, None
        geom = fixed
        issues.append(_issue("warning", "geometry_repaired"))

    centre = geom.representative_point()
    if not _in_box(centre.x, centre.y):
        # Reported, never silently corrected: guessing would move someone's plot.
        swapped = _in_box(centre.y, centre.x)
        issues.append(_issue("error" if swapped else "warning",
                             "coordinates_swapped" if swapped else "outside_country_box"))

    hectares = area_ha(geom)
    if geom.geom_type == "Point":
        issues.append(_issue("warning", "point_only"))
    elif hectares < MIN_AREA_HA:
        issues.append(_issue("warning", "very_small", areaHa=round(hectares, 4)))
    elif hectares > MAX_AREA_HA:
        issues.append(_issue("warning", "very_large", areaHa=round(hectares, 1)))
    if geom.geom_type == "MultiPolygon" and len(geom.geoms) > 1:
        issues.append(_issue("warning", "multipart", parts=len(geom.geoms)))

    out["geometry"] = mapping(geom)
    out["areaHa"] = round(hectares, 4)
    return out, geom


def check_collection(fc: dict) -> dict:
    if fc.get("type") != "FeatureCollection" or not isinstance(fc.get("features"), list):
        raise ValueError("Expected a GeoJSON FeatureCollection")
    crs = str(((fc.get("crs") or {}).get("properties") or {}).get("name", ""))
    if crs and not any(crs.endswith(ok) for ok in ("4326", "CRS84")):
        raise ValueError(f"Coordinates must be WGS84 (EPSG:4326), the file declares {crs}")

    checked = [check_feature(f, i) for i, f in enumerate(fc["features"])]
    plots = [p for p, _ in checked]

    seen: set[str] = set()
    for p in plots:
        if p["plotCode"] in seen:
            p["issues"].append(_issue("error", "duplicate_plot_code"))
        seen.add(p["plotCode"])

    surfaces = [(i, g) for i, (_, g) in enumerate(checked) if g is not None and g.geom_type != "Point"]
    if surfaces:
        geoms = [g for _, g in surfaces]
        left, right = STRtree(geoms).query(geoms, predicate="intersects")
        for a, b in zip(left, right):
            if a >= b:
                continue
            smaller = min(geoms[a].area, geoms[b].area)
            share = geoms[a].intersection(geoms[b]).area / smaller if smaller else 0
            if share > OVERLAP_SHARE:
                pa, pb = plots[surfaces[a][0]], plots[surfaces[b][0]]
                pa["issues"].append(_issue("warning", "overlap", other=pb["plotCode"], share=round(share, 2)))
                pb["issues"].append(_issue("warning", "overlap", other=pa["plotCode"], share=round(share, 2)))

    for p in plots:
        p["valid"] = not any(i["level"] == "error" for i in p["issues"])
    return {
        "plots": plots,
        "summary": {
            "total": len(plots),
            "valid": sum(p["valid"] for p in plots),
            "withWarnings": sum(any(i["level"] == "warning" for i in p["issues"]) for p in plots),
            "areaHa": round(sum(p["areaHa"] or 0 for p in plots if p["valid"]), 2),
        },
    }

"""Statistics behind the Analysis page: chart data, linear regression and clustering.

Input "rows" are the platform's plot features (see Store.features in the Java API).
"""
from __future__ import annotations

import math
from typing import Any

import numpy as np
from pyproj import Geod
from scipy import stats
from shapely.geometry import shape
from sklearn.cluster import DBSCAN, AgglomerativeClustering, KMeans
from sklearn.metrics import silhouette_score
from sklearn.preprocessing import StandardScaler

GEOD = Geod(ellps="WGS84")
EARTH_KM = 6371.0088
RISKS = ("high", "more_info_needed", "low", "not_analysed")
MAX_VARIABLES = 40  # Whisp returns a couple of hundred columns; menus stay usable
MAX_HEATMAP = 10
MAX_CLUSTERS = 6
MAX_HIERARCHICAL = 5_000  # memory grows with the square of the number of plots
# Identifiers, or columns that repeat what the platform already measures.
SKIP = {"plotid", "external_id", "geoid", "geo_id", "area", "centroid_lon", "centroid_lat", "plot_code", "id"}
# Whisp columns listed first when present.
WHISP_FIRST = ("EUFO_2020", "GFC_TC_2020", "ESA_TC_2020", "TMF_undist", "GFC_loss_after_2020", "TMF_def_after_2020",
               "TMF_plant", "Cocoa_ETH", "Cocoa_FDaP")


class AnalyticsError(Exception):
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code, self.message = code, message


def _is_number(v: Any) -> bool:
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)


class Table:
    """One record per plot. Keys: plain = measured here, "attr:" = the user's file, "whisp:" = Whisp."""

    def __init__(self, rows: list[dict]):
        self.records: list[dict] = []
        for f in rows:
            p, geom = f["properties"], shape(f["geometry"])
            at = geom.representative_point()
            rec: dict[str, Any] = {"id": f["id"], "plotCode": p["plotCode"], "risk": p.get("risk") or "not_analysed",
                                   "lon": round(at.x, 6), "lat": round(at.y, 6)}
            if geom.geom_type != "Point" and p["areaHa"]:
                rec["areaHa"] = p["areaHa"]  # a single point has no area: unknown, not zero
                perimeter = abs(GEOD.geometry_area_perimeter(geom)[1])
                rec["perimeterM"] = round(perimeter, 1)
                # 1 = a circle; close to 0 = long, thin or very irregular
                rec["compactness"] = round(4 * math.pi * p["areaHa"] * 10_000 / perimeter**2, 3)
            for key in ("decision", "change"):
                if p.get(key) and p[key] != "none":
                    rec[key] = p[key]
            for prefix, source in (("attr:", p.get("attributes")), ("whisp:", p.get("raw"))):
                for k, v in (source or {}).items():
                    if k.lower() not in SKIP and (_is_number(v) or (isinstance(v, str) and prefix == "attr:")):
                        rec[prefix + k] = v
            self.records.append(rec)
        self.numeric = self._numeric()
        self.categories = self._categories()

    def _numeric(self) -> list[str]:
        values: dict[str, set] = {}
        for r in self.records:
            for k, v in r.items():
                if _is_number(v):
                    values.setdefault(k, set()).add(v)
        first = ["areaHa", "perimeterM", "compactness", "lon", "lat"]

        def rank(k: str) -> tuple:
            if k in first:
                return 0, first.index(k), k
            if k.startswith("attr:"):
                return 1, 0, k
            name = k.removeprefix("whisp:")
            return 2, WHISP_FIRST.index(name) if name in WHISP_FIRST else len(WHISP_FIRST), k

        # A column with a single value cannot be charted against anything.
        return sorted((k for k, seen in values.items() if len(seen) > 1), key=rank)[:MAX_VARIABLES]

    def _categories(self) -> list[str]:
        out = ["risk"]
        for k in sorted({k for r in self.records for k in r} - {"id", "plotCode", "risk"}):
            texts = [r[k] for r in self.records if isinstance(r.get(k), str)]
            if texts and 2 <= len(set(texts)) <= 12 and len(set(texts)) * 2 <= len(texts):
                out.append(k)
        return out

    def matrix(self, keys: list[str]) -> tuple[list[dict], np.ndarray]:
        """Plots that have a value for every requested variable."""
        unknown = [k for k in keys if k not in self.numeric]
        if unknown or not keys:
            raise AnalyticsError("unknown_variable", f"Unknown or constant variable: {', '.join(unknown) or '-'}")
        rows = [r for r in self.records if all(_is_number(r.get(k)) for k in keys)]
        return rows, np.array([[r[k] for k in keys] for r in rows], dtype=float).reshape(len(rows), len(keys))


def _histogram(values: np.ndarray) -> dict:
    bins = min(20, max(5, len(np.histogram_bin_edges(values, "sturges")) - 1))
    counts, edges = np.histogram(values, bins=bins)
    return {"edges": edges.tolist(), "counts": counts.tolist()}


def _box(values: np.ndarray) -> dict:
    """Tukey box: whiskers reach the last value within 1.5 x IQR, the rest are outliers."""
    q1, median, q3 = np.percentile(values, [25, 50, 75])
    reach = 1.5 * (q3 - q1)
    inside = values[(values >= q1 - reach) & (values <= q3 + reach)]
    outliers = values[(values < q1 - reach) | (values > q3 + reach)]
    return {"n": len(values), "box": [float(v) for v in (inside.min(), q1, median, q3, inside.max())],
            "outliers": outliers.tolist()}


def overview(rows: list[dict]) -> dict:
    t = Table(rows)
    variables = {}
    for k in t.numeric:
        by_risk = {risk: np.array([r[k] for r in t.records if r["risk"] == risk and _is_number(r.get(k))], dtype=float)
                   for risk in RISKS}
        everything = np.concatenate(list(by_risk.values()))
        variables[k] = {"histogram": _histogram(everything),
                        "boxes": {risk: _box(v) for risk, v in by_risk.items() if len(v)}}
    keys = t.numeric[:MAX_HEATMAP]
    correlation = [[1.0 if a == b else _pearson(t, a, b) for a in keys] for b in keys]
    keep = {"id", "plotCode", "risk", *t.numeric, *t.categories}
    return {"numeric": t.numeric, "categories": t.categories, "variables": variables,
            "correlation": {"variables": keys, "values": correlation},
            "records": [{k: v for k, v in r.items() if k in keep} for r in t.records]}


def _pearson(t: Table, a: str, b: str) -> float | None:
    _, m = t.matrix([a, b])
    if len(m) < 3 or np.ptp(m[:, 0]) == 0 or np.ptp(m[:, 1]) == 0:
        return None
    return round(float(np.corrcoef(m[:, 0], m[:, 1])[0, 1]), 3)


def regression(rows: list[dict], x: str, y: str) -> dict:
    """Ordinary least squares, y = intercept + slope * x."""
    if x == y:
        raise AnalyticsError("same_variable", "Choose two different variables")
    used, m = Table(rows).matrix([x, y])
    if len(used) < 3 or np.ptp(m[:, 0]) == 0:
        raise AnalyticsError("not_enough_data", "At least 3 plots with different values are needed")
    fit = stats.linregress(m[:, 0], m[:, 1])
    half = float(stats.t.ppf(0.975, len(used) - 2) * fit.stderr)
    ends = [float(m[:, 0].min()), float(m[:, 0].max())]
    return {"n": len(used), "slope": float(fit.slope), "intercept": float(fit.intercept), "r2": float(fit.rvalue**2),
            "p": float(fit.pvalue), "slopeCi95": [float(fit.slope) - half, float(fit.slope) + half],
            "line": [[e, float(fit.intercept + fit.slope * e)] for e in ends]}


def _grouping(method: str, z: np.ndarray, k: int) -> np.ndarray:
    if method == "kmeans":
        return KMeans(n_clusters=k, n_init=10, random_state=0).fit_predict(z)
    return AgglomerativeClustering(n_clusters=k, linkage="ward").fit_predict(z)


def _silhouette(z: np.ndarray, labels: np.ndarray) -> float | None:
    if not 2 <= len(set(labels)) < len(labels):
        return None
    return float(silhouette_score(z, labels, sample_size=min(2000, len(z)), random_state=0))


def clusters(rows: list[dict], method: str, variables: list[str], k: int | None = None,
             distance_km: float = 1.0) -> dict:
    """kmeans / hierarchical group similar plots; spatial (DBSCAN) groups plots that are close together."""
    t = Table(rows)
    if method == "spatial":
        # Position only. Nothing is standardised: the distance is a real one, in kilometres.
        used = t.records
        if len(used) < 3:
            raise AnalyticsError("not_enough_data", "At least 3 plots are needed")
        variables = []
        radians = np.radians([[r["lat"], r["lon"]] for r in used])
        labels = DBSCAN(eps=distance_km / EARTH_KM, min_samples=3, metric="haversine",
                        algorithm="ball_tree").fit_predict(radians)
        score = None
    else:
        variables = list(dict.fromkeys(variables))
        used, m = t.matrix(variables)
        if method == "hierarchical" and len(used) > MAX_HIERARCHICAL:
            raise AnalyticsError("too_many_for_method", f"Hierarchical clustering is limited to {MAX_HIERARCHICAL} plots")
        distinct = len(np.unique(m, axis=0))
        if distinct < 4 or (k and k >= distinct):
            raise AnalyticsError("not_enough_data", "Not enough different plots for this number of groups")
        z = StandardScaler().fit_transform(m)  # otherwise the variable with the largest numbers decides alone
        tries = [k] if k else range(2, min(MAX_CLUSTERS, distinct - 1) + 1)
        scored = [(_silhouette(z, lab), lab) for lab in (_grouping(method, z, n) for n in tries)]
        score, labels = max(scored, key=lambda s: s[0] if s[0] is not None else -2)

    # Group 1 is the largest. Label 0 means "isolated": near no group.
    found, sizes = np.unique(labels[labels >= 0], return_counts=True)
    order = {int(old): i + 1 for i, old in enumerate(found[np.argsort(-sizes, kind="stable")])}
    names = [order.get(int(label), 0) for label in labels]
    groups = []
    for g in sorted(set(names), key=lambda n: (n == 0, n)):
        members = [r for r, name in zip(used, names) if name == g]
        groups.append({"group": g, "plots": len(members), "areaHa": round(sum(r.get("areaHa", 0) for r in members), 2),
                       "highRisk": sum(r["risk"] == "high" for r in members),
                       "means": {v: float(np.mean([r[v] for r in members])) for v in variables}})
    return {"method": method, "variables": variables, "groups": groups, "silhouette": score,
            "ignored": len(t.records) - len(used), "assignments": {r["id"]: n for r, n in zip(used, names)}}

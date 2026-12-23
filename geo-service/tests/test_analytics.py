import math

import numpy as np
import pytest

from app.analytics import AnalyticsError, Table, clusters, overview, regression


def plot(i, area=1.0, lon=18.0, lat=4.0, risk="low", attributes=None, raw=None):
    s = 0.0005
    ring = [[lon - s, lat - s], [lon + s, lat - s], [lon + s, lat + s], [lon - s, lat + s], [lon - s, lat - s]]
    return {"id": f"p{i}", "geometry": {"type": "Polygon", "coordinates": [ring]},
            "properties": {"plotCode": f"P{i}", "areaHa": area, "risk": risk, "attributes": attributes or {}, "raw": raw}}


def test_regression_recovers_a_known_line():
    rows = [plot(i, attributes={"a": i, "b": 3 + 2 * i}) for i in range(10)]
    r = regression(rows, "attr:a", "attr:b")
    assert r["slope"] == pytest.approx(2) and r["intercept"] == pytest.approx(3) and r["r2"] == pytest.approx(1)


def test_regression_matches_anscombe_first_set():
    x = [10, 8, 13, 9, 11, 14, 6, 4, 12, 7, 5]
    y = [8.04, 6.95, 7.58, 8.81, 8.33, 9.96, 7.24, 4.26, 10.84, 4.82, 5.68]
    r = regression([plot(i, attributes={"x": a, "y": b}) for i, (a, b) in enumerate(zip(x, y))], "attr:x", "attr:y")
    assert (round(r["slope"], 3), round(r["intercept"], 2), round(r["r2"], 3)) == (0.5, 3.0, 0.667)
    assert r["p"] == pytest.approx(0.00217, abs=1e-5) and r["slopeCi95"][0] > 0


def test_regression_refuses_nonsense():
    rows = [plot(i, attributes={"a": i, "flat": 7}) for i in range(5)]
    for x, y, code in (("attr:a", "attr:a", "same_variable"), ("attr:a", "attr:flat", "unknown_variable"),
                       ("attr:a", "nope", "unknown_variable")):
        with pytest.raises(AnalyticsError) as e:
            regression(rows, x, y)
        assert e.value.code == code


@pytest.mark.parametrize("method", ["kmeans", "hierarchical"])
def test_three_obvious_groups_are_found(method):
    rng = np.random.default_rng(1)
    rows, truth = [], []
    for g, (a, b, n) in enumerate([(0, 0, 12), (100, 0, 9), (0, 5000, 6)]):
        for _ in range(n):
            rows.append(plot(len(rows), attributes={"a": a + rng.normal(0, 2), "b": b + rng.normal(0, 60)}))
            truth.append(g + 1)
    r = clusters(rows, method, ["attr:a", "attr:b"])
    assert [g["plots"] for g in r["groups"]] == [12, 9, 6] and r["silhouette"] > 0.8
    assert [r["assignments"][f"p{i}"] for i in range(len(rows))] == truth
    assert r == clusters(rows, method, ["attr:a", "attr:b"])  # repeatable


def test_spatial_uses_real_distances():
    near = [plot(i, lon=18 + i * 0.004) for i in range(4)]  # about 440 m apart
    other = [plot(10 + i, lon=18.5 + i * 0.004) for i in range(3)]
    rows = near + other + [plot(99, lon=20)]
    r = clusters(rows, "spatial", [], distance_km=0.5)
    assert [(g["group"], g["plots"]) for g in r["groups"]] == [(1, 4), (2, 3), (0, 1)]
    assert clusters(rows, "spatial", [], distance_km=0.3)["groups"][0]["group"] == 0


def test_clusters_need_enough_different_plots():
    with pytest.raises(AnalyticsError):
        clusters([plot(i, area=1 + i % 2) for i in range(10)], "kmeans", ["areaHa"])


def test_missing_values_are_left_out_and_counted():
    rows = [plot(i, area=i + 1, attributes={"a": i * i} if i else {}) for i in range(8)]
    assert clusters(rows, "kmeans", ["areaHa", "attr:a"], k=2)["ignored"] == 1


def test_overview_and_variable_selection():
    rows = [plot(i, area=i + 1, risk=["high", "low"][i % 2],
                 attributes={"land_use": ["Coffee", "Cocoa"][i % 2], "farmer": f"Name {i}", "flat": 1, "ok": True},
                 raw={"plotId": i, "EUFO_2020": i / 2, "risk_pcrop": "low"}) for i in range(12)]
    o = overview(rows)
    assert "areaHa" in o["numeric"] and "whisp:EUFO_2020" in o["numeric"]
    assert not {"whisp:plotId", "attr:flat", "attr:ok"} & set(o["numeric"])
    assert o["categories"] == ["risk", "attr:land_use"] and "attr:farmer" not in o["records"][0]
    assert sum(o["variables"]["areaHa"]["histogram"]["counts"]) == 12
    assert o["variables"]["areaHa"]["boxes"]["high"]["box"] == [1, 3.5, 6, 8.5, 11]


def test_small_or_empty_projects_do_not_fail():
    assert overview([])["records"] == []
    assert overview([plot(1)])["numeric"] == []
    point = plot(1, area=0)
    point["geometry"] = {"type": "Point", "coordinates": [18, 4]}
    assert "compactness" not in Table([point]).records[0]


def test_compactness_of_a_square():
    s = plot(1)
    from app.checks import area_ha
    from shapely.geometry import shape
    s["properties"]["areaHa"] = area_ha(shape(s["geometry"]))
    assert Table([s]).records[0]["compactness"] == pytest.approx(math.pi / 4, abs=0.005)

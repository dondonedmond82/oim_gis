import asyncio
import json

import httpx
import pytest

from app.checks import check_collection
from app.stats import agreement, wilson
from app.whisp import DemoWhisp, WhispApi, WhispError


def square(x=18.0, y=3.9, size=0.002, **props):
    ring = [[x, y], [x + size, y], [x + size, y + size], [x, y + size], [x, y]]
    return {"type": "Feature", "properties": props, "geometry": {"type": "Polygon", "coordinates": [ring]}}


def codes(plot):
    return {i["code"] for i in plot["issues"]}


def check(*features):
    return check_collection({"type": "FeatureCollection", "features": list(features)})["plots"]


def test_clean_plot_and_area():
    (p,) = check(square(plot_code="A"))
    assert p["valid"] and not p["issues"]
    assert p["areaHa"] == pytest.approx(4.91, abs=0.05)  # about 222 m x 221 m


def test_swapped_coordinates_are_rejected_not_fixed():
    # A plot at lon 18, lat 3.9 typed as lat/lon
    (p,) = check(square(x=3.9, y=18.0, plot_code="A"))
    assert not p["valid"] and "coordinates_swapped" in codes(p)


def test_bowtie_is_repaired():
    f = square(plot_code="A")
    f["geometry"]["coordinates"] = [[[18, 3.9], [18.002, 3.902], [18.002, 3.9], [18, 3.902], [18, 3.9]]]
    (p,) = check(f)
    assert p["valid"] and "geometry_repaired" in codes(p) and p["areaHa"] > 0


def test_duplicates_overlaps_and_metres():
    a, b, c, d = check(square(plot_code="A"), square(x=18.0005, plot_code="B"),
                       square(x=18.1, plot_code="A"), square(x=600000, y=430000, plot_code="M"))
    assert "overlap" in codes(a) and "overlap" in codes(b)
    assert not c["valid"] and "duplicate_plot_code" in codes(c)
    assert not d["valid"] and "not_wgs84_degrees" in codes(d)


def test_other_crs_refused():
    with pytest.raises(ValueError):
        check_collection({"type": "FeatureCollection", "features": [],
                          "crs": {"properties": {"name": "urn:ogc:def:crs:EPSG::32633"}}})


def api(handler):
    return WhispApi("https://whisp.test/api", "k", transport=httpx.MockTransport(handler))


def test_submit_sends_no_personal_data():
    seen = {}

    def handler(req):
        seen.update(json.loads(req.content), key=req.headers["x-api-key"], path=req.url.path)
        return httpx.Response(202, json={"code": "analysis_queued", "data": {"token": "t1"}})

    plot = {"id": "p1", "geometry": square()["geometry"], "farmer": "Someone"}
    assert asyncio.run(api(handler).submit([plot])) == "t1"
    assert seen["path"] == "/api/submit/geojson" and seen["key"] == "k"
    assert seen["features"][0]["properties"] == {"external_id": "p1"}
    assert seen["analysisOptions"]["async"] is True


@pytest.mark.parametrize("http,body,state", [
    (202, {"code": "analysis_processing", "data": {"percent": 42.0}}, "running"),
    (200, {"code": "analysis_completed", "data": {"features": []}}, "completed"),
    (500, {"code": "analysis_error", "message": "x"}, "failed"),
    (408, {"code": "analysis_timeout", "message": "x"}, "failed"),
    (404, {"code": "analysis_job_not_found", "message": "x"}, "failed"),
])
def test_status_mapping(http, body, state):
    assert asyncio.run(api(lambda r: httpx.Response(http, json=body)).status("t"))["state"] == state


def test_rate_limit_is_an_error_not_a_failed_job():
    limited = api(lambda r: httpx.Response(429, json={"code": "auth_rate_limit_exceeded", "message": "wait"}))
    with pytest.raises(WhispError) as e:
        asyncio.run(limited.status("t"))
    assert e.value.status == 429


def test_demo_is_repeatable_and_labelled():
    async def run():
        d = DemoWhisp()
        plot = {"id": "p", "geometry": square()["geometry"]}
        return [(await d.status(await d.submit([plot])))["results"][0] for _ in range(2)]
    one, two = asyncio.run(run())
    assert one == two and one["raw"]["demo"] is True


def test_agreement_statistics():
    rows = [{"risk": "high", "decision": "forest_loss"}] * 8 + [{"risk": "high", "decision": "no_forest_loss"}] * 2
    out = agreement(rows + [{"risk": "high", "decision": "unclear"}])
    assert out["high"]["checked"] == 10 and out["high"]["rate"] == 0.8 and out["low"]["rate"] is None
    assert wilson(8, 10) == (0.49, 0.943)  # published Wilson value for 8/10

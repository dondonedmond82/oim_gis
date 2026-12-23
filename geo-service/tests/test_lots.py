from app.lots import dashboard


def lot(i, status="draft", kg=100, initiated="2026-12-01T08:00:00Z", validated=None, exported=None, findings=()):
    return {"id": f"l{i}", "code": f"LOT-{i}", "status": status, "kg": kg, "initiatedAt": initiated,
            "validatedAt": validated, "exportedAt": exported, "findings": list(findings)}


def supply(i, plot, kg, area=1.0):
    return {"lotId": f"l{i}", "plotId": plot, "plotCode": plot.upper(), "areaHa": area, "kg": kg}


def test_empty_project():
    d = dashboard([], [])
    assert d["timeline"]["dates"] == [] and d["histogram"] is None and d["boxes"] == [] and d["plots"] == []


def test_running_totals():
    lots = [lot(1, "exported", 100, validated="2026-12-02T08:00:00Z", exported="2026-12-03T08:00:00Z"),
            lot(2, "checked", 50, "2026-12-03T09:00:00Z"), lot(3, "rejected", 999)]
    t = dashboard(lots, [])["timeline"]
    assert t["dates"] == ["2026-12-01", "2026-12-02", "2026-12-03"]
    assert t["initiated"] == [2, 0, 1] and t["validated"] == [0, 1, 0] and t["exported"] == [0, 0, 1]
    assert t["kgExported"] == [0, 0, 100] and t["kgWaiting"] == [100, 100, 50]  # the refused 999 kg never count


def test_long_periods_are_grouped():
    t = dashboard([lot(1, initiated="2025-01-15T00:00:00Z"), lot(2, initiated="2026-12-15T00:00:00Z")], [])["timeline"]
    assert t["unit"] == "month" and len(t["dates"]) == 24 and sum(t["initiated"]) == 2
    assert dashboard([lot(1, initiated="2026-09-01T00:00:00Z"), lot(2)], [])["timeline"]["unit"] == "week"


def test_a_plot_used_twice_is_added_up():
    d = dashboard([lot(1), lot(2), lot(3, "rejected")], [supply(1, "a", 60), supply(2, "a", 40), supply(3, "a", 500), supply(1, "b", 10, 0)])
    assert d["plots"][0] == {"plotCode": "A", "areaHa": 1.0, "kg": 100, "lots": ["LOT-1", "LOT-2"]}
    assert sum(d["histogram"]["counts"]) == 3
    assert [b["n"] for b in d["boxes"]] == [1, 1]  # a plot without an area has no yield


def test_heatmap_counts_plots():
    found = [{"code": "high_unreviewed", "level": "blocking", "plots": 3}, {"code": "no_legal_ref", "level": "warning", "plots": 0}]
    h = dashboard([lot(1, findings=found), lot(2)], [])["heat"]
    assert h["findings"] == ["high_unreviewed", "no_legal_ref"] and h["values"] == [[3, 1], [0, 0]]

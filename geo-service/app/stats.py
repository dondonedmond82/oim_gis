"""How often did Whisp agree with the people who looked at the plots?"""
from __future__ import annotations

from math import sqrt


def wilson(successes: int, n: int, z: float = 1.96) -> tuple[float, float] | None:
    """95% Wilson interval: behaves sensibly for the small samples typical of field checks."""
    if n == 0:
        return None
    p = successes / n
    centre = (p + z * z / (2 * n)) / (1 + z * z / n)
    half = z * sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / (1 + z * z / n)
    return round(max(0.0, centre - half), 3), round(min(1.0, centre + half), 3)


def agreement(rows: list[dict]) -> dict:
    """rows: {"risk": low|high|more_info_needed, "decision": forest_loss|no_forest_loss|unclear}"""
    table = {r: {"forest_loss": 0, "no_forest_loss": 0, "unclear": 0}
             for r in ("high", "low", "more_info_needed")}
    for row in rows:
        if row["risk"] in table and row["decision"] in table[row["risk"]]:
            table[row["risk"]][row["decision"]] += 1

    def rate(risk: str, expected: str) -> dict:
        n = table[risk]["forest_loss"] + table[risk]["no_forest_loss"]
        k = table[risk][expected]
        return {"checked": n, "agreed": k, "rate": round(k / n, 3) if n else None, "ci95": wilson(k, n)}

    return {"table": table, "high": rate("high", "forest_loss"), "low": rate("low", "no_forest_loss")}

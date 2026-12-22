"""Writes sample_plots.geojson: INVENTED plots placed around Mbaiki (Lobaye) to try the platform. Not real farms."""
import json
import math
import random
from pathlib import Path

random.seed(2026)
features = []
for i in range(24):
    cx, cy = 17.985 + (i % 6) * 0.008 + random.uniform(-.001, .001), 3.865 + (i // 6) * 0.008 + random.uniform(-.001, .001)
    n = random.randint(5, 8)
    ring = []
    for k in range(n):
        a, r = 2 * math.pi * k / n, random.uniform(.0009, .0022)
        ring.append([round(cx + r * math.cos(a), 6), round(cy + r * math.sin(a), 6)])
    features.append({"type": "Feature", "properties": {"plot_code": f"LOB-{i + 1:03d}"},
                     "geometry": {"type": "Polygon", "coordinates": [ring + ring[:1]]}})

# Deliberate mistakes, to show the quality checks at work
features[4]["geometry"]["coordinates"][0][1:3] = features[4]["geometry"]["coordinates"][0][2:0:-1]  # crossed outline
swapped = [[y, x] for x, y in features[5]["geometry"]["coordinates"][0]]
features.append({"type": "Feature", "properties": {"plot_code": "LOB-025"}, "geometry": {"type": "Polygon", "coordinates": [swapped]}})
features.append({**features[0]})  # duplicate code
features.append({"type": "Feature", "properties": {"plot_code": "LOB-027"}, "geometry": {"type": "Point", "coordinates": [18.04, 3.87]}})

Path(__file__).with_name("sample_plots.geojson").write_text(json.dumps({"type": "FeatureCollection", "features": features}, indent=1))

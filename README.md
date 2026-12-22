# OIM GIS

Web GIS platform that checks plots in the Central African Republic for signs of deforestation after 2020,
using the open-source [Whisp](https://github.com/forestdatapartnership/whisp) API (Open Foris, FAO).

**Status: prototype, in development.** Not an official product of IOM or FAO.

| Part | Technology | Role |
|---|---|---|
| `platform-api/` | Java 21, JDBC | REST API, projects, monitoring cycles, reviews, exports, background jobs |
| `geo-service/` | Python, FastAPI, Shapely, pyproj | Geometry checks, Whisp API client, agreement statistics |
| `db/` | PostgreSQL 16, PostGIS | Schema |
| `web/` | JavaScript, Leaflet | French/English map |

The browser talks to the Java API; Java stores data in PostGIS and calls the Python service, which calls Whisp.

## Start

1. Install Docker Desktop (or Docker Engine with Compose).
2. In this folder, copy `.env.example` to `.env` and choose a database password.
3. Run `docker compose up --build`. The first start downloads images and libraries, so it needs a connection.
4. Open http://localhost:8080, create a project and add `sample-data/sample_plots.geojson`.

The sample plots are invented. Three contain deliberate mistakes: LOB-005 has a crossed outline (repaired),
LOB-025 has latitude and longitude swapped (rejected) and LOB-001 appears twice (second one rejected).

## Demo mode and real results

Without an API key the platform runs in **demo mode: every risk result is invented**, and a yellow banner says so.
For real results:

1. Sign in at https://whisp.openforis.org, open **API Keys** in the user menu and generate a key.
2. Put it in `.env` as `WHISP_API_KEY=...` and run `docker compose up -d`.
3. Run a new analysis. Demo cycles are never compared with real ones.

Never commit `.env` to GitHub.

## Your own plots

GeoJSON `FeatureCollection`, WGS84 longitude/latitude (EPSG:4326), with a unique `plot_code` on each polygon or point.
QGIS: *Export > Save Features As > GeoJSON, EPSG:4326*. An existing code is never overwritten; use a new code if a boundary changes.

Only an internal ID and the geometry are sent to Whisp. Other attributes stay in your database, because Whisp's terms
forbid sending personal data. Get permission before uploading locations that could put people at risk, such as
displacement sites.

## Reading the results

- **High**: tree cover in 2020 and signs of loss since. Not proof: check imagery or visit.
- **Low**: no tree cover in 2020, agriculture already present, or (for perennial crops) disturbance only before the cut-off.
- **More info needed**: the maps cannot settle it.

Whisp supports assessment; it is not a certification. When this was written, Whisp had no national datasets for the
Central African Republic, so results rest on global maps and local checking matters.

## Tests

    cd geo-service && pip install -r requirements.txt -r requirements-dev.txt && python -m pytest
    cd platform-api && mvn test

## Not done yet

- **Login and user roles.** Until then Docker only accepts connections from the same computer. Do not put it online.
- Editing or deleting plots and projects in the interface
- Shapefile and KML import, PDF report, database backups
- HTTPS and server deployment

Whisp and Leaflet are open source (MIT and BSD-2-Clause). Satellite and street map tiles have their own terms of use.

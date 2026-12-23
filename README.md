# OIM GIS

**A web GIS platform that helps teams find out which plots of land in the Central African Republic may have been deforested after 2020, and which ones to check first.**

> **Status:** prototype, in development. This is not an official product of IOM or FAO.

## The problem

Someone who has to say whether a plot of land was deforested faces several difficulties:

- **Field visits are slow and costly.** Teams cannot visit every plot, so they need to know where to go first.
- **Maps disagree.** Satellite-based maps define and detect forest in different ways, so no single map gives a reliable answer.
- **Field data contains mistakes.** Swapped coordinates, crossed outlines and duplicate codes can make an analysis wrong without anyone noticing.
- **One check is not enough.** Land changes, so results must be repeated and compared over time.
- **Results are hard to trust without verification.** An automatic result needs to be compared with what people see on imagery or in the field.

## The objective

Give teams one place to go from a list of plots to a short, prioritised list of places to verify, and keep a record of what was found.

The platform helps answer four questions:

1. Is the plot data good enough to use?
2. Does the plot show signs of deforestation after 2020?
3. Has its risk changed since the last analysis?
4. Do human checks agree with the automatic result?
5. Which plots resemble each other, and which variables are linked?

## How it solves the problem

| Problem | What the platform does |
|---|---|
| Too many plots to visit | Lists the plots to verify, highest risk first |
| Maps disagree | Uses [Whisp](https://github.com/forestdatapartnership/whisp), the open-source tool from FAO's Open Foris, which combines many public datasets |
| Mistakes in field data | Checks each plot on import, repairs crossed outlines, and rejects swapped coordinates and duplicate codes |
| Land changes over time | Keeps every analysis cycle and shows whether the risk went up or down |
| Results need verification | Shows plots on satellite imagery, records human checks and measures how often they agree with Whisp |
| Results are hard to read as a list | Draws charts, fits linear regressions and groups similar or nearby plots |
| Teams work in different languages | Offers the interface in French and English |

## Who it is for

- Teams monitoring forests, land use or the environment
- Agricultural and forestry projects that work with plot boundaries
- GIS officers who prepare and check field data

## How it works

1. **Create a project** and choose the commodity, such as coffee, cocoa or timber.
2. **Import plots** as a GeoJSON file. The platform reports any errors.
3. **Run the analysis.** Whisp gives each plot a risk level.
4. **Verify** the priority plots on imagery or in the field, and record the conclusion.
5. **Repeat later** to compare cycles, and export the results as CSV or GeoJSON.

### The Analysis page

| Tool | What it shows |
|---|---|
| Pie, bar | Share of plots by risk, area by category |
| Histogram, box plot, horizontal bar | How a variable is distributed, how it differs by risk, its highest values |
| Line, area | Plots and hectares per risk level, cycle after cycle |
| Heatmap | Correlations between variables |
| Scatter with linear regression | Link between two variables: equation, R², p-value, 95% interval of the slope |
| K-means, hierarchical clustering | Groups of plots with similar values, with a silhouette score |
| Spatial clustering (DBSCAN) | Groups of plots that are close to each other, by distance in km |

Variables come from the plot shapes, the numeric attributes in your GeoJSON file and Whisp.
Groups can be shown on the map, and every chart has a table with its numbers.

Read these results with care. A regression shows a link, not a cause. K-means and hierarchical clustering always
find groups, even weak ones, so check the silhouette score. In demo mode the Whisp values are invented.

### What the risk levels mean

| Risk | Meaning |
|---|---|
| **High** | Tree cover in 2020 and signs of loss since. This is a warning, not proof. |
| **Low** | No tree cover in 2020, agriculture already present, or (for perennial crops) disturbance only before the end of 2020. |
| **More info needed** | The maps cannot settle the question, so a person has to check. |

These explanations are simplified. Timber follows a more detailed set of rules.

## Limits

- The platform supports a decision; it does not certify that a plot is deforestation-free.
- When this was written, Whisp had no national datasets for the Central African Republic. Results rest on global maps, so local checks matter.
- There is no login yet. Use it only on your own computer and do not put it online.

## Architecture

```mermaid
flowchart LR
    B["Web map<br/>JavaScript, Leaflet"] --> J["Platform API<br/>Java 21"]
    J --> D[("PostgreSQL<br/>PostGIS")]
    J --> P["Geo-service<br/>Python, FastAPI"]
    P --> W["Whisp API<br/>Open Foris, FAO"]
```

| Folder | Role |
|---|---|
| `web/` | French/English map and forms |
| `platform-api/` | Projects, analysis cycles, reviews and exports |
| `geo-service/` | Geometry checks, connection to Whisp, regression and clustering (scikit-learn) |
| `db/` | Database structure |
| `geojson-file/` | Invented plots for three example projects |
| `sample-data/` | Invented plots for trying the platform |

## Getting started

You need [Docker Desktop](https://www.docker.com/products/docker-desktop/) and an internet connection for the first start.

1. Copy `.env.example` to `.env` and choose a database password.
2. Start the platform:

   ```
   docker compose up --build
   ```

3. Open http://localhost:8080, create a project and import `sample-data/sample_plots.geojson`.

### Demo mode and real results

Without an API key, the platform runs in **demo mode and every risk result is invented**. A yellow banner says so.

For real results, sign in at https://whisp.openforis.org, open **API Keys** in the user menu and generate a key. Add it to `.env` as `WHISP_API_KEY=...`, run `docker compose up -d`, then start a new analysis.

Never publish your `.env` file.

### Your own plots

Use a GeoJSON `FeatureCollection` in WGS84 (EPSG:4326), with a unique `plot_code` for each polygon or point.

## Data protection

Only an internal ID and the plot geometry are sent to Whisp. Names and other details stay in your database. Get permission before analysing locations that could put people at risk, such as displacement sites.

## Tests

```
cd geo-service
pip install -r requirements.txt -r requirements-dev.txt
python -m pytest
```

```
cd platform-api
mvn test
```

## Next steps

- Login and user roles
- Editing and deleting plots and projects in the interface
- Shapefile and KML import
- PDF reports
- Database backups and secure server deployment

## Credits

Risk analysis by [Whisp](https://whisp.openforis.org) (Open Foris, FAO; MIT License). Web map built with [Leaflet](https://leafletjs.com) (BSD-2-Clause License). Charts drawn with [Apache ECharts](https://echarts.apache.org) (Apache License 2.0). Satellite and street map tiles have their own terms of use.

## Author

[dondonedmond82](https://github.com/dondonedmond82)

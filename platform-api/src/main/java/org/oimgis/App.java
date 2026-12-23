package org.oimgis;

import static org.oimgis.Web.Reply.file;
import static org.oimgis.Web.Reply.json;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.math.BigDecimal;
import java.math.RoundingMode;
import java.nio.file.Path;
import java.time.LocalDate;
import java.time.format.DateTimeParseException;
import java.util.LinkedHashMap;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.postgresql.ds.PGSimpleDataSource;

public final class App {
    private static final int MAX_PLOTS = 10_000; // Whisp's limit for one asynchronous job
    private static final Set<String> COUNTRIES = Set.of(Locale.getISOCountries());
    private static final Set<String> DECISIONS = Set.of("forest_loss", "no_forest_loss", "unclear");

    private final Store store;
    private final GeoClient geo;
    private final LotStore lots;

    private App(Store store, GeoClient geo, LotStore lots) {
        this.store = store;
        this.lots = lots;
        this.geo = geo;
    }

    public static void main(String[] args) throws Exception {
        PGSimpleDataSource db = new PGSimpleDataSource();
        db.setUrl(env("DB_URL", "jdbc:postgresql://localhost:5432/oimgis"));
        db.setUser(env("DB_USER", "oimgis"));
        db.setPassword(env("DB_PASSWORD", "oimgis"));

        Store store = new Store(db);
        GeoClient geo = new GeoClient(env("GEO_URL", "http://localhost:8001"));
        new AnalysisRunner(store, geo).start(Integer.parseInt(env("POLL_SECONDS", "5")));

        LotStore lots = new LotStore(db, store);
        lots.createTables();
        App app = new App(store, geo, lots);
        int port = Integer.parseInt(env("PORT", "8080"));
        new Web(Path.of(env("WEB_DIR", "../web")))
                .on("GET", "/api/status", (id, b) -> json(200, Json.object().put("mode", geo.mode())))
                .on("GET", "/api/projects", (id, b) -> app.projects())
                .on("POST", "/api/projects", (id, b) -> app.createProject(b))
                .on("GET", "/api/projects/{id}/plots", (id, b) -> json(200, app.collection(id)))
                .on("POST", "/api/projects/{id}/plots", app::addPlots)
                .on("GET", "/api/projects/{id}/runs", (id, b) -> json(200, store.runs(store.project(id).id())))
                .on("POST", "/api/projects/{id}/runs", (id, b) -> app.startRun(id))
                .on("GET", "/api/projects/{id}/summary", (id, b) -> app.summary(id))
                .on("GET", "/api/projects/{id}/analytics", (id, b) -> app.overview(id))
                .on("POST", "/api/projects/{id}/analytics/regression", (id, b) -> app.analytics(id, "regression", b))
                .on("POST", "/api/projects/{id}/analytics/clusters", (id, b) -> app.analytics(id, "clusters", b))
                .on("GET", "/api/projects/{id}/export.csv", (id, b) -> app.csv(id))
                .on("GET", "/api/projects/{id}/export.geojson", (id, b) ->
                        file("application/geo+json", app.collection(id).toString(), "plots.geojson"))
                .on("POST", "/api/plots/{id}/reviews", app::review)
                .on("GET", "/api/countries", (id, b) -> json(200, Json.MAPPER.valueToTree(Locale.getISOCountries())))
                .on("GET", "/api/projects/{id}/lots", (id, b) -> json(200, lots.list(store.project(id).id())))
                .on("POST", "/api/projects/{id}/lots", app::initiateLot)
                .on("GET", "/api/lots/{id}", (id, b) -> json(200, lots.view(id)))
                .on("POST", "/api/lots/{id}/revise", app::reviseLot)
                .on("POST", "/api/lots/{id}/check", (id, b) -> app.advance(id, "checked", b, Json.object()))
                .on("POST", "/api/lots/{id}/validate", (id, b) -> app.advance(id, "validated", b, Json.object()))
                .on("POST", "/api/lots/{id}/reject", app::rejectLot)
                .on("POST", "/api/lots/{id}/export", app::exportLot)
                .on("GET", "/api/lots/{id}/plots.geojson", (id, b) -> {
                    ObjectNode fc = lots.geojson(id);
                    return file("application/geo+json", fc.toString(), fc.path("name").asText() + ".geojson");
                })
                .start(port);
        System.out.println("OIM GIS is ready on http://localhost:" + port);
    }

    private static String env(String name, String fallback) {
        String value = System.getenv(name);
        return value == null || value.isBlank() ? fallback : value;
    }

    private static String required(JsonNode body, String field, int max) {
        String value = body.path(field).asText("").trim();
        if (value.isEmpty() || value.length() > max) {
            throw new ApiException(400, "invalid_" + field, field + " must have 1 to " + max + " characters");
        }
        return value;
    }

    private static ObjectNode view(Store.Project p) {
        return Json.object().put("id", p.id().toString()).put("name", p.name()).put("commodity", p.commodity().key());
    }

    private Web.Reply projects() {
        ArrayNode out = Json.array();
        store.projects().forEach(p -> out.add(view(p)));
        return json(200, out);
    }

    private Web.Reply createProject(JsonNode body) {
        Commodity commodity = Commodity.of(body.path("commodity").asText())
                .orElseThrow(() -> new ApiException(400, "invalid_commodity", "Unknown commodity"));
        return json(201, view(store.createProject(required(body, "name", 200), commodity)));
    }

    private Web.Reply addPlots(UUID id, JsonNode featureCollection) {
        store.project(id);
        if (featureCollection.path("features").size() > MAX_PLOTS) {
            throw new ApiException(413, "too_many_plots", "At most " + MAX_PLOTS + " plots per file");
        }
        JsonNode report = geo.check(featureCollection);
        int added = store.addPlots(id, report.path("plots"));
        ObjectNode summary = ((ObjectNode) report.path("summary")).put("added", added);
        summary.put("alreadyPresent", summary.path("valid").asInt() - added);
        ArrayNode rejected = Json.array();
        for (JsonNode p : report.path("plots")) {
            if (!p.path("valid").asBoolean()) {
                rejected.addObject().put("plotCode", p.path("plotCode").asText()).set("issues", p.path("issues"));
            }
        }
        summary.set("rejected", rejected);
        return json(200, summary);
    }

    private Web.Reply startRun(UUID id) {
        store.project(id);
        int plots = store.plotsForWhisp(id).size();
        if (plots == 0) throw new ApiException(409, "no_plots", "Add plots before running an analysis");
        if (plots > MAX_PLOTS) {
            throw new ApiException(409, "too_many_plots", "Split projects above " + MAX_PLOTS + " plots");
        }
        store.startRun(id);
        return json(202, store.runs(id).get(0));
    }

    private ObjectNode collection(UUID id) {
        ObjectNode fc = Json.object().put("type", "FeatureCollection");
        fc.set("features", store.features(store.project(id)));
        return fc;
    }

    private Web.Reply summary(UUID id) {
        ObjectNode risks = Json.object();
        ArrayNode reviewed = Json.array();
        int toReview = 0;
        ObjectNode changes = Json.object();
        for (JsonNode f : store.features(store.project(id))) {
            JsonNode p = f.path("properties");
            String risk = p.path("risk").asText("not_analysed");
            if (risk.equals("null")) risk = "not_analysed";
            ObjectNode r = risks.withObject("/" + risk);
            r.put("plots", r.path("plots").asInt() + 1).put("areaHa", r.path("areaHa").asDouble() + p.path("areaHa").asDouble());
            String change = p.path("change").asText();
            changes.put(change, changes.path(change).asInt() + 1);
            if (p.path("priority").asInt() > 0) toReview++;
            if (p.hasNonNull("decision") && p.hasNonNull("risk")) {
                reviewed.addObject().put("risk", risk).put("decision", p.path("decision").asText());
            }
        }
        ObjectNode out = Json.object().put("toReview", toReview).put("reviewed", reviewed.size());
        out.set("risks", risks);
        out.set("changes", changes);
        out.set("agreement", geo.agreement(reviewed));
        return json(200, out);
    }

    private Web.Reply overview(UUID id) {
        ObjectNode out = (ObjectNode) analyticsNode(id, "overview", Json.object());
        out.set("history", store.history(store.project(id)));
        return json(200, out);
    }

    private Web.Reply analytics(UUID id, String kind, JsonNode options) {
        return json(200, analyticsNode(id, kind, (ObjectNode) options));
    }

    private JsonNode analyticsNode(UUID id, String kind, ObjectNode body) {
        body.set("rows", store.features(store.project(id), true)); // always from the database, never from the browser
        return geo.analytics(kind, body);
    }

    private Web.Reply review(UUID plotId, JsonNode body) {
        String decision = body.path("decision").asText();
        if (!DECISIONS.contains(decision)) throw new ApiException(400, "invalid_decision", "Unknown decision");
        String note = body.path("note").asText("").trim();
        if (note.length() > 2000) throw new ApiException(400, "invalid_note", "The note is too long");
        store.addReview(plotId, decision, required(body, "interpreter", 120), note);
        return json(201, Json.object().put("saved", true));
    }

    private Web.Reply csv(UUID id) {
        String[] columns = {"plotCode", "areaHa", "risk", "previousRisk", "change", "priority", "source", "analysedAt",
            "decision", "interpreter", "note", "reviewedAt"};
        // The byte order mark makes Excel read accents correctly.
        StringBuilder out = new StringBuilder("\uFEFF").append(String.join(",", columns)).append("\r\n");
        for (JsonNode f : store.features(store.project(id))) {
            for (int i = 0; i < columns.length; i++) {
                JsonNode v = f.path("properties").path(columns[i]);
                if (i > 0) out.append(',');
                out.append(Rules.csv(v.isNull() ? null : v.isNumber() ? v.numberValue() : v.asText()));
            }
            out.append("\r\n");
        }
        return file("text/csv; charset=utf-8", out.toString(), "plots.csv");
    }

    // ---- traceability

    private Web.Reply initiateLot(UUID projectId, JsonNode body) {
        store.project(projectId);
        UUID id = lots.initiate(projectId, required(body, "actor", 120), optional(body, "note", 2000), header(body), quantities(body));
        return json(201, lots.view(id));
    }

    private Web.Reply reviseLot(UUID id, JsonNode body) {
        lots.revise(id, required(body, "actor", 120), optional(body, "note", 2000), header(body), quantities(body));
        return json(200, lots.view(id));
    }

    private Web.Reply rejectLot(UUID id, JsonNode body) {
        required(body, "note", 2000); // a refusal always says why
        return advance(id, "rejected", body, Json.object());
    }

    private Web.Reply exportLot(UUID id, JsonNode body) {
        LocalDate day = date(body, "exportDate");
        if (day.isAfter(LocalDate.now().plusDays(1))) {
            throw new ApiException(400, "invalid_exportDate", "Record the export once it has happened");
        }
        if (day.isBefore(LocalDate.parse(lots.view(id).path("harvestFrom").asText()))) {
            throw new ApiException(400, "invalid_exportDate", "The export cannot be earlier than the harvest");
        }
        return advance(id, "exported", body, Json.object().put("exportDate", day.toString())
                .put("exitPoint", required(body, "exitPoint", 200)).put("transportRef", required(body, "transportRef", 200))
                .put("statementRef", optional(body, "statementRef", 200)));
    }

    private Web.Reply advance(UUID id, String step, JsonNode body, ObjectNode extra) {
        lots.advance(id, step, required(body, "actor", 120), optional(body, "note", 2000), extra);
        return json(200, lots.view(id));
    }

    private static LotStore.Header header(JsonNode b) {
        String hs = optional(b, "hsCode", 12);
        if (!hs.matches("|\\d{4,10}")) throw new ApiException(400, "invalid_hsCode", "An HS code has 4 to 10 digits");
        LocalDate from = date(b, "harvestFrom"), to = date(b, "harvestTo");
        if (to.isBefore(from) || to.isAfter(LocalDate.now().plusDays(1))) {
            throw new ApiException(400, "invalid_harvest", "The harvest must end after it starts, and not in the future");
        }
        String origin = country(b, "origin"), destination = country(b, "destination");
        if (origin.equals(destination)) throw new ApiException(400, "same_country", "Origin and destination must differ");
        return new LotStore.Header(required(b, "description", 300), hs, origin, destination, required(b, "exporter", 200),
                required(b, "buyer", 200), from, to, optional(b, "legalRef", 500));
    }

    private static Map<UUID, BigDecimal> quantities(JsonNode b) {
        Map<UUID, BigDecimal> out = new LinkedHashMap<>();
        for (JsonNode p : b.path("plots")) {
            JsonNode kg = p.path("quantityKg");
            BigDecimal value = kg.isNumber() ? kg.decimalValue().setScale(2, RoundingMode.HALF_UP) : BigDecimal.ZERO;
            if (value.signum() <= 0 || value.compareTo(new BigDecimal("100000000")) > 0) {
                throw new ApiException(400, "invalid_quantity", "Each plot needs a quantity above 0 kg");
            }
            try {
                if (out.put(UUID.fromString(p.path("plotId").asText()), value) != null) {
                    throw new ApiException(400, "unknown_plot", "A plot is listed twice");
                }
            } catch (IllegalArgumentException e) {
                throw new ApiException(400, "unknown_plot", "Unknown plot");
            }
        }
        if (out.isEmpty()) throw new ApiException(400, "no_lot_plots", "Choose at least one plot");
        return out;
    }

    private static String optional(JsonNode body, String field, int max) {
        String value = body.path(field).asText("").trim();
        if (value.length() > max) throw new ApiException(400, "invalid_" + field, field + " is too long");
        return value;
    }

    private static String country(JsonNode body, String field) {
        String code = body.path(field).asText();
        if (!COUNTRIES.contains(code)) throw new ApiException(400, "invalid_country", "Unknown country");
        return code;
    }

    private static LocalDate date(JsonNode body, String field) {
        try {
            return LocalDate.parse(body.path(field).asText());
        } catch (DateTimeParseException e) {
            throw new ApiException(400, "invalid_" + field, "A date is missing or not valid");
        }
    }
}

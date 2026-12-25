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
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.oimgis.Web.Access;
import org.postgresql.ds.PGSimpleDataSource;

public final class App {
    private static final int MAX_LOTS = 2000;
    private static final int MAX_PLOTS = 10_000; // Whisp's limit for one asynchronous job
    private static final Set<String> COUNTRIES = Set.of(Locale.getISOCountries());
    private static final Set<String> DECISIONS = Set.of("forest_loss", "no_forest_loss", "unclear");

    private final Store store;
    private final GeoClient geo;
    private final LotStore lots;

    private final Auth auth;
    private final boolean secureCookie;

    private App(Store store, GeoClient geo, LotStore lots, Auth auth, boolean secureCookie) {
        this.auth = auth;
        this.secureCookie = secureCookie;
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
        Auth auth = new Auth(db);
        auth.prepare();
        App app = new App(store, geo, lots, auth, env("COOKIE_SECURE", "false").equals("true"));
        int port = Integer.parseInt(env("PORT", "8080"));
        app.routes(new Web(Path.of(env("WEB_DIR", "../web")), auth)).start(port);
        System.out.println("OIM GIS is ready on http://localhost:" + port);
    }

    /** Every address of the API and the right it needs. The interface hides what is not allowed; this is what enforces it. */
    private Web routes(Web web) {
        Access map = Access.any("view_map"), data = Access.any("manage_data"), analysis = Access.any("view_analysis"),
                trace = Access.any("view_trace"), prepare = Access.any("prepare_lots"), validate = Access.any("validate_lots"),
                accounts = Access.any("manage_users"), plots = Access.any("view_map", "view_trace");
        return web
                .post("/api/login", Access.OPEN, null, this::login)
                .post("/api/logout", Access.SELF, "logout", c -> {
                    auth.logout(c.token);
                    return json(200, Json.object()).withCookie(cookie("", 0));
                })
                .get("/api/me", Access.SELF, c -> json(200, Auth.view(c.user)))
                .post("/api/me/password", Access.SELF, "password_changed", c -> {
                    auth.changePassword(c.user, c.token, c.body.path("current").asText(), c.body.path("next").asText());
                    return json(200, Json.object());
                })
                .get("/api/users", accounts, c -> json(200, auth.users()))
                .post("/api/users", accounts, "user_created", c -> {
                    c.detail = c.body.path("username").asText().trim().toLowerCase();
                    auth.create(c.detail, c.body.path("fullName").asText().trim(), c.body.path("password").asText(), permissions(c.body));
                    return json(201, auth.users());
                })
                .post("/api/users/{id}", accounts, "user_changed", c -> {
                    c.detail = auth.modify(c.id, c.body.path("fullName").asText().trim(), permissions(c.body),
                            c.body.path("active").asBoolean(), c.body.path("password").asText(""));
                    return json(200, auth.users());
                })
                .get("/api/activity", accounts, c -> json(200, auth.activity()))

                .get("/api/status", Access.SIGNED_IN, c -> json(200, Json.object().put("mode", geo.mode())))
                .get("/api/countries", Access.SIGNED_IN, c -> json(200, Json.MAPPER.valueToTree(Locale.getISOCountries())))
                .get("/api/projects", Access.SIGNED_IN, c -> projects())
                .post("/api/projects", data, "project_created", c -> {
                    c.detail = c.body.path("name").asText();
                    return createProject(c.body);
                })
                .get("/api/projects/{id}/plots", plots, c -> json(200, collection(c.id)))
                .post("/api/projects/{id}/plots", data, "plots_added", this::addPlots)
                .get("/api/projects/{id}/runs", map, c -> json(200, store.runs(store.project(c.id).id())))
                .post("/api/projects/{id}/runs", data, "analysis_started", c -> {
                    c.detail = store.project(c.id).name();
                    return startRun(c.id);
                })
                .get("/api/projects/{id}/summary", map, c -> summary(c.id))
                .get("/api/projects/{id}/export.csv", map, c -> csv(c.id))
                .get("/api/projects/{id}/export.geojson", map, c ->
                        file("application/geo+json", collection(c.id).toString(), "plots.geojson"))
                .post("/api/plots/{id}/reviews", Access.any("review_plots"), "plot_reviewed", this::review)

                .get("/api/projects/{id}/analytics", analysis, c -> overview(c.id))
                .post("/api/projects/{id}/analytics/regression", analysis, null, c -> analytics(c.id, "regression", c.body))
                .post("/api/projects/{id}/analytics/clusters", analysis, null, c -> analytics(c.id, "clusters", c.body))

                .get("/api/projects/{id}/lots", trace, c -> json(200, lots.list(store.project(c.id).id())))
                .get("/api/projects/{id}/lots/dashboard", trace, c -> dashboard(c.id))
                .post("/api/projects/{id}/lots", prepare, "lot_initiated", this::initiateLot)
                .get("/api/lots/{id}", trace, c -> json(200, lots.view(c.id)))
                .post("/api/projects/{id}/lots/import", prepare, "lots_imported", this::importLots)
                .post("/api/projects/{id}/lots/check", prepare, "lots_checked", c -> {
                    ObjectNode result = lots.checkNext(c.id, c.user.signature(), optional(c.body, "after", 40));
                    c.detail = store.project(c.id).name() + ": " + (result.path("passed").asInt() + result.path("blocked").asInt());
                    return json(200, result);
                })
                .post("/api/lots/{id}/revise", prepare, "lot_revised", this::reviseLot)
                .post("/api/lots/{id}/check", prepare, "lot_checked", c -> advance(c, "checked", Json.object()))
                .post("/api/lots/{id}/validate", validate, "lot_validated", c -> advance(c, "validated", Json.object()))
                .post("/api/lots/{id}/reject", validate, "lot_rejected", this::rejectLot)
                .post("/api/lots/{id}/export", Access.any("export_lots"), "lot_exported", this::exportLot)
                .get("/api/lots/{id}/plots.geojson", trace, c -> {
                    ObjectNode fc = lots.geojson(c.id);
                    return file("application/geo+json", fc.toString(), fc.path("name").asText() + ".geojson");
                });
    }

    private String cookie(String token, long seconds) {
        // HttpOnly: scripts cannot read it. SameSite=Strict: other websites cannot use it.
        return Web.COOKIE + "=" + token + "; Path=/; Max-Age=" + seconds + "; HttpOnly; SameSite=Strict" + (secureCookie ? "; Secure" : "");
    }

    private Web.Reply login(Web.Call c) {
        String token = auth.login(c.body.path("username").asText(), c.body.path("password").asText());
        return json(200, Auth.view(auth.user(token))).withCookie(cookie(token, Auth.sessionSeconds()));
    }

    private static List<String> permissions(JsonNode body) {
        List<String> out = new ArrayList<>();
        body.path("permissions").forEach(p -> out.add(p.asText()));
        return out;
    }

    private Web.Reply dashboard(UUID projectId) {
        ObjectNode facts = lots.facts(store.project(projectId).id());
        ObjectNode out = Json.object();
        out.set("charts", geo.analytics("lots", facts));
        out.setAll(facts);
        return json(200, out);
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

    private Web.Reply addPlots(Web.Call c) {
        UUID id = c.id;
        JsonNode featureCollection = c.body;
        Store.Project project = store.project(id);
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
        c.detail = project.name() + ": +" + added;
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

    private Web.Reply review(Web.Call c) {
        JsonNode body = c.body;
        String decision = body.path("decision").asText();
        if (!DECISIONS.contains(decision)) throw new ApiException(400, "invalid_decision", "Unknown decision");
        String note = body.path("note").asText("").trim();
        if (note.length() > 2000) throw new ApiException(400, "invalid_note", "The note is too long");
        c.detail = store.addReview(c.id, decision, c.user.signature(), note) + ": " + decision;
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

    // The author of each step is the account that is signed in, never a name sent by the browser.

    private Web.Reply lot(Web.Call c, UUID lotId, int status) {
        ObjectNode lot = lots.view(lotId);
        c.detail = lot.path("code").asText() + ": " + lot.path("status").asText();
        return json(status, lot);
    }

    private Web.Reply initiateLot(Web.Call c) {
        store.project(c.id);
        return lot(c, lots.initiate(c.id, c.user.signature(), optional(c.body, "note", 2000), header(c.body), quantities(c.body)), 201);
    }

    private Web.Reply importLots(Web.Call c) {
        Store.Project project = store.project(c.id);
        JsonNode sent = c.body.path("lots");
        if (sent.isEmpty() || sent.size() > MAX_LOTS) {
            throw new ApiException(400, "invalid_lots", "A file holds 1 to " + MAX_LOTS + " lots");
        }
        List<LotStore.Draft> drafts = new ArrayList<>();
        for (JsonNode lot : sent) {
            try {
                drafts.add(new LotStore.Draft(required(lot, "fileRef", 60), header(lot), quantities(lot)));
            } catch (ApiException e) {
                throw new ApiException(e.status, e.code, lot.path("fileRef").asText() + ": " + e.getMessage());
            }
        }
        int saved = lots.initiateAll(project.id(), c.user.signature(), optional(c.body, "note", 2000), drafts);
        c.detail = project.name() + ": +" + saved;
        return json(201, Json.object().put("saved", saved));
    }

    private Web.Reply reviseLot(Web.Call c) {
        lots.revise(c.id, c.user.signature(), optional(c.body, "note", 2000), header(c.body), quantities(c.body));
        return lot(c, c.id, 200);
    }

    private Web.Reply rejectLot(Web.Call c) {
        required(c.body, "note", 2000); // a refusal always says why
        return advance(c, "rejected", Json.object());
    }

    private Web.Reply exportLot(Web.Call c) {
        LocalDate day = date(c.body, "exportDate");
        if (day.isAfter(LocalDate.now().plusDays(1))) {
            throw new ApiException(400, "invalid_exportDate", "Record the export once it has happened");
        }
        if (day.isBefore(LocalDate.parse(lots.view(c.id).path("harvestFrom").asText()))) {
            throw new ApiException(400, "invalid_exportDate", "The export cannot be earlier than the harvest");
        }
        return advance(c, "exported", Json.object().put("exportDate", day.toString())
                .put("exitPoint", required(c.body, "exitPoint", 200)).put("transportRef", required(c.body, "transportRef", 200))
                .put("statementRef", optional(c.body, "statementRef", 200)));
    }

    private Web.Reply advance(Web.Call c, String step, ObjectNode extra) {
        lots.advance(c.id, step, c.user.signature(), optional(c.body, "note", 2000), extra);
        return lot(c, c.id, 200);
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

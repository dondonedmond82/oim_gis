package org.oimgis;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.io.IOException;
import java.io.InputStream;
import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.sql.Connection;
import java.sql.SQLException;
import java.sql.Statement;
import java.time.Instant;
import java.time.LocalDate;
import java.time.Year;
import java.time.temporal.ChronoUnit;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.stream.Collectors;
import javax.sql.DataSource;

/** Export lots and their history. Every change of a lot and its line of history are saved together, or not at all. */
final class LotStore extends Db {
    record Header(String description, String hsCode, String origin, String destination, String exporter, String buyer,
                  LocalDate harvestFrom, LocalDate harvestTo, String legalRef) {}

    /** One lot to create. fileRef is its reference in an imported file, or empty. */
    record Draft(String fileRef, Header header, Map<UUID, BigDecimal> plots) {}

    record Lot(UUID id, UUID projectId, String code, String status, String legalRef) {}

    record Event(int seq, String step, String status, String actor, String note, String data, String at, String prev, String hash) {}

    private final Store store;

    LotStore(DataSource db, Store store) {
        super(db);
        this.store = store;
    }

    void createTables() throws IOException {
        try (InputStream in = LotStore.class.getResourceAsStream("/db/traceability.sql")) {
            String sql = new String(in.readAllBytes(), StandardCharsets.UTF_8);
            transaction(c -> {
                try (Statement s = c.createStatement()) {
                    return s.execute(sql);
                }
            });
        }
    }

    // ---- steps

    UUID initiate(UUID projectId, String actor, String note, Header h, Map<UUID, BigDecimal> plots) {
        return transaction(c -> insert(c, projectId, actor, note, new Draft("", h, plots)));
    }

    /** All the lots of a file, or none of them. */
    int initiateAll(UUID projectId, String actor, String note, List<Draft> drafts) {
        try {
            return transaction(c -> {
                for (Draft d : drafts) insert(c, projectId, actor, note, d);
                return drafts.size();
            });
        } catch (DbException e) {
            if ("23505".equals(e.state)) throw new ApiException(409, "refs_exist", "Some of these lots were imported before");
            throw e;
        }
    }

    private static UUID insert(Connection c, UUID projectId, String actor, String note, Draft d) throws SQLException {
        Header h = d.header;
        long number = query(c, "SELECT nextval('lot_number')", rs -> rs.getLong(1)).get(0);
        UUID id = query(c, """
                INSERT INTO lot (project_id, lot_code, status, description, hs_code, origin, destination, exporter,
                                 buyer, harvest_from, harvest_to, legal_ref, file_ref)
                VALUES (?, ?, 'draft', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id""", rs -> rs.getObject(1, UUID.class),
                projectId, String.format("LOT-%d-%04d", Year.now().getValue(), number), h.description, h.hsCode, h.origin,
                h.destination, h.exporter, h.buyer, h.harvestFrom, h.harvestTo, h.legalRef, d.fileRef).get(0);
        savePlots(c, id, projectId, d.plots);
        append(c, id, "initiated", "draft", actor, note, content(c, id));
        return id;
    }

    void revise(UUID id, String actor, String note, Header h, Map<UUID, BigDecimal> plots) {
        transaction(c -> {
            Lot lot = lock(c, id, "revised");
            update(c, """
                    UPDATE lot SET description = ?, hs_code = ?, origin = ?, destination = ?, exporter = ?, buyer = ?,
                        harvest_from = ?, harvest_to = ?, legal_ref = ? WHERE id = ?""", h.description, h.hsCode, h.origin,
                    h.destination, h.exporter, h.buyer, h.harvestFrom, h.harvestTo, h.legalRef, id);
            update(c, "DELETE FROM lot_plot WHERE lot_id = ?", id);
            savePlots(c, id, lot.projectId, plots);
            return append(c, id, "revised", "draft", actor, note, content(c, id));
        });
    }

    /** Checking, validation and export all look at the plots again: something may have changed since the last step. */
    void advance(UUID id, String step, String actor, String note, ObjectNode extra) {
        advance(id, step, actor, note, extra, store.features(store.project(lot(id).projectId)));
    }

    private static final int CHECK_BATCH = 100;

    /**
     * Checks the next prepared lots of a project, starting after the lot code given. The answer's "after" is where to
     * continue, or is absent at the end. Each lot is saved on its own, so one problem does not stop the others.
     */
    ObjectNode checkNext(UUID projectId, String actor, String after) {
        ArrayNode features = store.features(store.project(projectId));
        int passed = 0, blocked = 0, seen = 0;
        String last = null;
        ArrayNode failed = Json.array();
        for (Lot l : query("SELECT * FROM lot WHERE project_id = ? AND status = 'draft' AND lot_code > ?"
                + " ORDER BY lot_code LIMIT " + CHECK_BATCH, LotStore::lot, projectId, after)) {
            last = l.code;
            seen++;
            try {
                advance(l.id, "checked", actor, "", Json.object(), features);
                if (lot(l.id).status.equals("blocked")) blocked++;
                else passed++;
            } catch (ApiException e) {
                failed.add(l.code);
            }
        }
        ObjectNode out = Json.object().put("passed", passed).put("blocked", blocked);
        if (seen == CHECK_BATCH) out.put("after", last);
        out.set("failed", failed);
        return out;
    }

    private void advance(UUID id, String step, String actor, String note, ObjectNode extra, ArrayNode features) {
        transaction(c -> {
            Lot lot = lock(c, id, step);
            if (step.equals("validated")) {
                Set<String> preparedBy = history(c, id).stream().filter(e -> Set.of("initiated", "revised").contains(e.step))
                        .map(Event::actor).collect(Collectors.toSet());
                if (preparedBy.stream().anyMatch(p -> Trace.samePerson(p, actor))) {
                    throw new ApiException(409, "same_person", "Someone who prepared the lot cannot validate it");
                }
            }
            if (!step.equals("rejected") && !integrity(c, id).path("valid").asBoolean()) {
                throw new ApiException(409, "integrity_failed", "This lot was changed outside the platform");
            }
            ObjectNode data = check(c, lot, features);
            boolean blocked = data.path("blocked").asBoolean();
            data.setAll(extra);
            if (step.equals("rejected")) return append(c, id, "rejected", "rejected", actor, note, data);
            if (blocked) return append(c, id, "checked", "blocked", actor, note, data);
            return append(c, id, step, step, actor, note, data);
        });
    }

    private ObjectNode check(Connection c, Lot lot, ArrayNode features) throws SQLException {
        Set<String> ids = Set.copyOf(query(c, "SELECT plot_id FROM lot_plot WHERE lot_id = ?", rs -> rs.getString(1), lot.id));
        List<JsonNode> mine = new java.util.ArrayList<>();
        for (JsonNode f : features) if (ids.contains(f.path("id").asText())) mine.add(f.path("properties"));
        if (mine.size() != ids.size()) throw new ApiException(409, "plots_missing", "Some plots of this lot no longer exist");
        List<String> elsewhere = query(c, """
                SELECT DISTINCT p.plot_code FROM lot_plot mine
                JOIN lot me ON me.id = mine.lot_id
                JOIN lot_plot other ON other.plot_id = mine.plot_id AND other.lot_id <> mine.lot_id
                JOIN lot o ON o.id = other.lot_id AND o.status <> 'rejected'
                    AND o.harvest_from <= me.harvest_to AND o.harvest_to >= me.harvest_from
                JOIN plot p ON p.id = mine.plot_id
                WHERE mine.lot_id = ? ORDER BY 1""", rs -> rs.getString(1), lot.id);
        return Trace.check(mine, elsewhere, !lot.legalRef.isEmpty(), Instant.now());
    }

    // ---- reading

    ArrayNode list(UUID projectId) {
        ArrayNode out = Json.array();
        query("""
                SELECT l.id, l.lot_code, l.file_ref, l.status, l.destination, l.buyer, sum(lp.quantity_kg) AS kg, count(*) AS plots
                FROM lot l JOIN lot_plot lp ON lp.lot_id = l.id WHERE l.project_id = ?
                GROUP BY l.id ORDER BY l.created_at DESC, l.lot_code DESC""", rs -> {
            out.addObject().put("id", rs.getString("id")).put("code", rs.getString("lot_code")).put("status", rs.getString("status"))
                    .put("destination", rs.getString("destination")).put("buyer", rs.getString("buyer"))
                    .put("quantityKg", rs.getBigDecimal("kg")).put("plots", rs.getInt("plots")).put("fileRef", rs.getString("file_ref"));
            return null;
        }, projectId);
        return out;
    }

    /** What the dashboard is drawn from: each lot with its dates and last findings, and who supplied what. */
    ObjectNode facts(UUID projectId) {
        ObjectNode out = Json.object();
        ArrayNode lots = out.putArray("lots"), supplies = out.putArray("supplies");
        query("""
                SELECT l.*, (SELECT sum(quantity_kg) FROM lot_plot WHERE lot_id = l.id) AS kg,
                       (SELECT count(*) FROM lot_plot WHERE lot_id = l.id) AS plots,
                       (SELECT max(at) FROM lot_event WHERE lot_id = l.id AND step = 'initiated') AS initiated_at,
                       (SELECT max(at) FROM lot_event WHERE lot_id = l.id AND status = 'validated') AS validated_at,
                       (SELECT max(at) FROM lot_event WHERE lot_id = l.id AND status = 'exported') AS exported_at,
                       (SELECT data FROM lot_event WHERE lot_id = l.id AND step NOT IN ('initiated', 'revised')
                        ORDER BY seq DESC LIMIT 1) AS last_check
                FROM lot l WHERE l.project_id = ? ORDER BY l.created_at, l.lot_code""", rs -> {
            ObjectNode n = lots.addObject().put("id", rs.getString("id")).put("code", rs.getString("lot_code"))
                    .put("status", rs.getString("status")).put("destination", rs.getString("destination"))
                    .put("exporter", rs.getString("exporter")).put("buyer", rs.getString("buyer")).put("fileRef", rs.getString("file_ref"))
                    .put("kg", rs.getBigDecimal("kg")).put("plots", rs.getInt("plots"))
                    .put("initiatedAt", rs.getString("initiated_at")).put("exportedAt", rs.getString("exported_at"));
            // A lot sent back after validation is no longer validated.
            boolean validated = Set.of("validated", "exported").contains(rs.getString("status"));
            n.put("validatedAt", validated ? rs.getString("validated_at") : null);
            ArrayNode findings = n.putArray("findings");
            // After a correction, the old findings no longer describe the lot.
            JsonNode last = Json.parse("draft".equals(rs.getString("status")) ? null : rs.getString("last_check"));
            for (JsonNode f : last.path("findings")) {
                findings.addObject().put("code", f.path("code").asText()).put("level", f.path("level").asText())
                        .put("plots", f.path("plots").size());
            }
            return null;
        }, projectId);
        query("""
                SELECT lp.lot_id, lp.plot_id, p.plot_code, p.area_ha, lp.quantity_kg FROM lot_plot lp
                JOIN lot l ON l.id = lp.lot_id JOIN plot p ON p.id = lp.plot_id
                WHERE l.project_id = ? ORDER BY p.plot_code""", rs -> {
            supplies.addObject().put("lotId", rs.getString("lot_id")).put("plotId", rs.getString("plot_id"))
                    .put("plotCode", rs.getString("plot_code")).put("areaHa", rs.getDouble("area_ha"))
                    .put("kg", rs.getBigDecimal("quantity_kg"));
            return null;
        }, projectId);
        return out;
    }

    ObjectNode view(UUID id) {
        return transaction(c -> {
            Lot lot = query(c, "SELECT * FROM lot WHERE id = ?", LotStore::lot, id).stream().findFirst()
                    .orElseThrow(() -> new ApiException(404, "lot_not_found", "Lot not found"));
            ObjectNode out = Json.object().put("id", id.toString()).put("projectId", lot.projectId.toString())
                    .put("status", lot.status);
            out.setAll(content(c, id));
            ArrayNode events = out.putArray("events");
            for (Event e : history(c, id)) {
                events.addObject().put("seq", e.seq).put("step", e.step).put("status", e.status).put("actor", e.actor)
                        .put("note", e.note).put("at", e.at).put("hash", e.hash).set("data", Json.parse(e.data));
            }
            out.set("integrity", integrity(c, id));
            return out;
        });
    }

    ObjectNode geojson(UUID id) {
        ObjectNode lot = view(id);
        ObjectNode fc = Json.object().put("type", "FeatureCollection").put("name", lot.path("code").asText());
        fc.put("lotStatus", lot.path("status").asText()).put("originCountry", lot.path("origin").asText());
        ArrayNode features = fc.putArray("features");
        query("""
                SELECT p.plot_code, p.area_ha, lp.quantity_kg, ST_AsGeoJSON(p.geom, 6) AS g
                FROM lot_plot lp JOIN plot p ON p.id = lp.plot_id WHERE lp.lot_id = ? ORDER BY p.plot_code""", rs -> {
            ObjectNode f = features.addObject().put("type", "Feature");
            f.putObject("properties").put("lot", lot.path("code").asText()).put("plotCode", rs.getString("plot_code"))
                    .put("areaHa", rs.getDouble("area_ha")).put("quantityKg", rs.getBigDecimal("quantity_kg"));
            f.set("geometry", Json.parse(rs.getString("g")));
            return null;
        }, id);
        return fc;
    }

    /**
     * Is the history unbroken, and does the lot still say what the history says?
     * Someone with full access to the database could rebuild everything: keeping the last fingerprint elsewhere
     * (it is printed on the traceability document) is what makes that visible.
     */
    private static ObjectNode integrity(Connection c, UUID id) throws SQLException {
        String previous = "", content = null, status = null;
        boolean valid = true;
        int expected = 1;
        for (Event e : history(c, id)) {
            valid &= e.seq == expected++ && e.prev.equals(previous)
                    && e.hash.equals(Trace.hash(id.toString(), e.seq, e.step, e.status, e.actor, e.note, e.data, e.at, e.prev));
            previous = e.hash;
            status = e.status;
            if (e.step.equals("initiated") || e.step.equals("revised")) content = e.data;
        }
        Lot lot = query(c, "SELECT * FROM lot WHERE id = ?", LotStore::lot, id).get(0);
        valid &= content(c, id).toString().equals(content) && lot.status.equals(status);
        return Json.object().put("valid", valid).put("fingerprint", previous);
    }

    /** Left out when empty: lots saved before references existed must still match their history. */
    private static ObjectNode withRef(String fileRef) {
        return fileRef.isEmpty() ? Json.object() : Json.object().put("fileRef", fileRef);
    }

    /** Everything a person declared about the lot, with a fingerprint of each plot's outline. */
    private static ObjectNode content(Connection c, UUID id) throws SQLException {
        ObjectNode out = query(c, "SELECT * FROM lot WHERE id = ?", rs -> withRef(rs.getString("file_ref"))
                .put("code", rs.getString("lot_code")).put("description", rs.getString("description"))
                .put("hsCode", rs.getString("hs_code")).put("origin", rs.getString("origin"))
                .put("destination", rs.getString("destination")).put("exporter", rs.getString("exporter"))
                .put("buyer", rs.getString("buyer")).put("harvestFrom", rs.getString("harvest_from"))
                .put("harvestTo", rs.getString("harvest_to")).put("legalRef", rs.getString("legal_ref")), id).get(0);
        ArrayNode plots = out.putArray("plots");
        BigDecimal[] total = {BigDecimal.ZERO};
        query(c, """
                SELECT p.id, p.plot_code, p.area_ha, lp.quantity_kg, md5(ST_AsBinary(p.geom)) AS outline
                FROM lot_plot lp JOIN plot p ON p.id = lp.plot_id WHERE lp.lot_id = ? ORDER BY p.plot_code, p.id""", rs -> {
            total[0] = total[0].add(rs.getBigDecimal("quantity_kg"));
            plots.addObject().put("plotId", rs.getString("id")).put("plotCode", rs.getString("plot_code"))
                    .put("areaHa", rs.getDouble("area_ha")).put("quantityKg", rs.getBigDecimal("quantity_kg"))
                    .put("outline", rs.getString("outline"));
            return null;
        }, id);
        return out.put("quantityKg", total[0]);
    }

    // ---- helpers

    private Lot lot(UUID id) {
        return query("SELECT * FROM lot WHERE id = ?", LotStore::lot, id).stream().findFirst()
                .orElseThrow(() -> new ApiException(404, "lot_not_found", "Lot not found"));
    }

    private static Lot lot(java.sql.ResultSet rs) throws SQLException {
        return new Lot(rs.getObject("id", UUID.class), rs.getObject("project_id", UUID.class), rs.getString("lot_code"),
                rs.getString("status"), rs.getString("legal_ref"));
    }

    /** Holds the lot until the transaction ends, so two people cannot act on it at the same moment. */
    private static Lot lock(Connection c, UUID id, String step) throws SQLException {
        Lot lot = query(c, "SELECT * FROM lot WHERE id = ? FOR UPDATE", LotStore::lot, id).stream().findFirst()
                .orElseThrow(() -> new ApiException(404, "lot_not_found", "Lot not found"));
        if (!Trace.allowed(step, lot.status)) {
            throw new ApiException(409, "step_not_allowed", "Not possible while the lot is " + lot.status);
        }
        return lot;
    }

    private static void savePlots(Connection c, UUID lot, UUID project, Map<UUID, BigDecimal> plots) throws SQLException {
        for (var e : new LinkedHashMap<>(plots).entrySet()) {
            // Only plots of the lot's own project can be added.
            int rows = update(c, "INSERT INTO lot_plot SELECT ?, id, ? FROM plot WHERE id = ? AND project_id = ?",
                    lot, e.getValue(), e.getKey(), project);
            if (rows == 0) throw new ApiException(400, "unknown_plot", "A plot does not belong to this project");
        }
    }

    private static List<Event> history(Connection c, UUID id) throws SQLException {
        return query(c, "SELECT * FROM lot_event WHERE lot_id = ? ORDER BY seq", rs -> new Event(rs.getInt("seq"),
                rs.getString("step"), rs.getString("status"), rs.getString("actor"), rs.getString("note"), rs.getString("data"),
                rs.getString("at"), rs.getString("prev_hash"), rs.getString("hash")), id);
    }

    private static Void append(Connection c, UUID id, String step, String status, String actor, String note, JsonNode data)
            throws SQLException {
        List<Event> past = history(c, id);
        String previous = past.isEmpty() ? "" : past.get(past.size() - 1).hash;
        int seq = past.size() + 1;
        String at = Instant.now().truncatedTo(ChronoUnit.MILLIS).toString(), text = data.toString();
        update(c, "INSERT INTO lot_event VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", id, seq, step, status, actor, note, text, at,
                previous, Trace.hash(id.toString(), seq, step, status, actor, note, text, at, previous));
        update(c, "UPDATE lot SET status = ? WHERE id = ?", status, id);
        return null;
    }
}

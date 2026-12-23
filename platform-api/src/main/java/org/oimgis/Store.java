package org.oimgis;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import javax.sql.DataSource;

/** All SQL lives here. */
final class Store {
    record Project(UUID id, String name, Commodity commodity) {}

    record Run(UUID id, UUID projectId, String status, String token, long ageSeconds) {}

    private interface Row<T> {
        T read(ResultSet rs) throws SQLException;
    }

    private final DataSource db;

    Store(DataSource db) {
        this.db = db;
    }

    // ---- projects

    Project createProject(String name, Commodity commodity) {
        return query("INSERT INTO project (name, commodity) VALUES (?, ?) RETURNING id, name, commodity",
                Store::project, name, commodity.key()).get(0);
    }

    List<Project> projects() {
        return query("SELECT id, name, commodity FROM project ORDER BY created_at DESC", Store::project);
    }

    Project project(UUID id) {
        return query("SELECT id, name, commodity FROM project WHERE id = ?", Store::project, id).stream()
                .findFirst().orElseThrow(() -> new ApiException(404, "project_not_found", "Project not found"));
    }

    private static Project project(ResultSet rs) throws SQLException {
        return new Project(rs.getObject("id", UUID.class), rs.getString("name"),
                Commodity.of(rs.getString("commodity")).orElseThrow());
    }

    // ---- plots

    /** Adds the valid plots. A code that already exists is left alone, so past results keep their geometry. */
    int addPlots(UUID projectId, JsonNode checkedPlots) {
        String sql = """
                INSERT INTO plot (project_id, plot_code, attributes, geom, area_ha, issues)
                VALUES (?, ?, ?::jsonb, ST_SetSRID(ST_GeomFromGeoJSON(?), 4326), ?, ?::jsonb)
                ON CONFLICT (project_id, plot_code) DO NOTHING""";
        return transaction(c -> {
            int added = 0;
            try (PreparedStatement ps = c.prepareStatement(sql)) {
                for (JsonNode p : checkedPlots) {
                    if (!p.path("valid").asBoolean()) continue;
                    bind(ps, projectId, p.path("plotCode").asText(), p.path("properties").toString(),
                            p.path("geometry").toString(), p.path("areaHa").asDouble(), p.path("issues").toString());
                    added += ps.executeUpdate();
                }
            }
            return added;
        });
    }

    ArrayNode plotsForWhisp(UUID projectId) {
        ArrayNode out = Json.array();
        query("SELECT id, ST_AsGeoJSON(geom, 7) AS g FROM plot WHERE project_id = ? ORDER BY plot_code", rs -> {
            out.addObject().put("id", rs.getString("id")).set("geometry", Json.parse(rs.getString("g")));
            return null;
        }, projectId);
        return out;
    }

    /** Every plot with its latest result, the previous cycle's result and the latest human review. */
    ArrayNode features(Project project) {
        return features(project, false);
    }

    /** With details: also the user's own attributes and every column Whisp returned. Large, so only for statistics. */
    ArrayNode features(Project project, boolean details) {
        // Demo and real cycles are never compared with each other.
        String sql = """
                WITH cur AS (
                    SELECT id, mode, cycle, finished_at FROM run
                    WHERE project_id = ? AND status = 'completed' ORDER BY cycle DESC LIMIT 1
                ), prev AS (
                    SELECT r.id FROM run r JOIN cur ON r.mode = cur.mode AND r.cycle < cur.cycle
                    WHERE r.project_id = ? AND r.status = 'completed' ORDER BY r.cycle DESC LIMIT 1
                )
                SELECT p.id, p.plot_code, p.area_ha, p.issues, ST_AsGeoJSON(p.geom, 7) AS g,
                       cur.mode, cur.cycle, cur.finished_at, rc.RISK AS risk, rp.RISK AS previous_risk, rc.indicators,
                       p.attributes, rc.raw,
                       rv.decision, rv.interpreter, rv.note, rv.created_at AS reviewed_at
                FROM plot p
                LEFT JOIN cur ON true
                LEFT JOIN prev ON true
                LEFT JOIN plot_result rc ON rc.run_id = cur.id AND rc.plot_id = p.id
                LEFT JOIN plot_result rp ON rp.run_id = prev.id AND rp.plot_id = p.id
                LEFT JOIN LATERAL (
                    SELECT v.* FROM review v JOIN run r ON r.id = v.run_id
                    WHERE v.plot_id = p.id AND r.mode = cur.mode ORDER BY v.created_at DESC LIMIT 1
                ) rv ON true
                WHERE p.project_id = ? ORDER BY p.plot_code""".replace("RISK", project.commodity().riskColumn);
        ArrayNode out = Json.array();
        query(sql, rs -> {
            String risk = rs.getString("risk");
            String change = Rules.change(rs.getString("previous_risk"), risk);
            ObjectNode f = out.addObject().put("type", "Feature").put("id", rs.getString("id"));
            f.set("geometry", Json.parse(rs.getString("g")));
            ObjectNode p = f.putObject("properties")
                    .put("plotCode", rs.getString("plot_code"))
                    .put("areaHa", rs.getDouble("area_ha"))
                    .put("risk", risk)
                    .put("previousRisk", rs.getString("previous_risk"))
                    .put("change", change)
                    .put("priority", Rules.priority(risk, change, rs.getString("decision") != null))
                    .put("source", risk == null ? null : rs.getString("mode"))
                    .put("analysedAt", risk == null ? null : rs.getString("finished_at"))
                    .put("decision", rs.getString("decision"))
                    .put("interpreter", rs.getString("interpreter"))
                    .put("note", rs.getString("note"))
                    .put("reviewedAt", rs.getString("reviewed_at"));
            p.set("issues", Json.parse(rs.getString("issues")));
            p.set("indicators", Json.parse(rs.getString("indicators")));
            if (details) {
                p.set("attributes", Json.parse(rs.getString("attributes")));
                p.set("raw", Json.parse(rs.getString("raw")));
            }
            return null;
        }, project.id(), project.id(), project.id());
        return out;
    }

    // ---- monitoring cycles

    void startRun(UUID projectId) {
        try {
            query("""
                    INSERT INTO run (project_id, cycle, status)
                    SELECT ?, coalesce(max(cycle), 0) + 1, 'submitting' FROM run WHERE project_id = ?
                    RETURNING id""", rs -> null, projectId, projectId);
        } catch (DbException e) {
            if ("23505".equals(e.state)) {
                throw new ApiException(409, "run_in_progress", "An analysis is already running for this project");
            }
            throw e;
        }
    }

    List<Run> activeRuns() {
        return query("""
                SELECT id, project_id, status, token, extract(epoch FROM now() - created_at) AS age
                FROM run WHERE status IN ('submitting', 'running') ORDER BY created_at""",
                rs -> new Run(rs.getObject("id", UUID.class), rs.getObject("project_id", UUID.class),
                        rs.getString("status"), rs.getString("token"), rs.getLong("age")));
    }

    void submitted(UUID runId, String token, String mode, int plots) {
        update("UPDATE run SET status = 'running', token = ?, mode = ?, plot_count = ? WHERE id = ?",
                token, mode, plots, runId);
    }

    void failed(UUID runId, String message) {
        update("UPDATE run SET status = 'failed', message = ?, finished_at = now() WHERE id = ?", message, runId);
    }

    void completed(UUID runId, JsonNode results) {
        // The join means a result can only land on a plot of this run's own project.
        String sql = """
                INSERT INTO plot_result (run_id, plot_id, risk_pcrop, risk_acrop, risk_timber, indicators, raw)
                SELECT r.id, p.id, ?, ?, ?, ?::jsonb, ?::jsonb
                FROM run r JOIN plot p ON p.project_id = r.project_id
                WHERE r.id = ? AND p.id::text = ? ON CONFLICT DO NOTHING""";
        transaction(c -> {
            int saved = 0;
            try (PreparedStatement ps = c.prepareStatement(sql)) {
                for (JsonNode r : results) {
                    bind(ps, text(r, "riskPcrop"), text(r, "riskAcrop"), text(r, "riskTimber"),
                            r.path("indicators").toString(), r.path("raw").toString(), runId, text(r, "id"));
                    saved += ps.executeUpdate();
                }
            }
            try (PreparedStatement ps = c.prepareStatement("""
                    UPDATE run SET status = 'completed', finished_at = now(),
                        message = CASE WHEN plot_count > ? THEN (plot_count - ?) || ' plot(s) came back without a result' END
                    WHERE id = ?""")) {
                bind(ps, saved, saved, runId);
                ps.executeUpdate();
            }
            return null;
        });
    }

    ArrayNode runs(UUID projectId) {
        ArrayNode out = Json.array();
        query("SELECT * FROM run WHERE project_id = ? ORDER BY cycle DESC", rs -> {
            ObjectNode n = out.addObject().put("id", rs.getString("id")).put("cycle", rs.getInt("cycle"))
                    .put("status", rs.getString("status")).put("mode", rs.getString("mode"))
                    .put("message", rs.getString("message")).put("createdAt", rs.getString("created_at"))
                    .put("finishedAt", rs.getString("finished_at"));
            n.put("plotCount", (Integer) rs.getObject("plot_count"));
            return null;
        }, projectId);
        return out;
    }

    /** Plots and hectares per risk level for each completed cycle, oldest first. */
    ArrayNode history(Project project) {
        ArrayNode out = Json.array();
        query("""
                SELECT r.cycle, coalesce(pr.RISK, 'not_analysed') AS risk, count(*) AS plots, sum(p.area_ha) AS area
                FROM run r JOIN plot_result pr ON pr.run_id = r.id JOIN plot p ON p.id = pr.plot_id
                WHERE r.project_id = ? AND r.status = 'completed' AND r.mode = (
                    SELECT mode FROM run WHERE project_id = ? AND status = 'completed' ORDER BY cycle DESC LIMIT 1)
                GROUP BY 1, 2 ORDER BY 1, 2""".replace("RISK", project.commodity().riskColumn), rs -> {
            out.addObject().put("cycle", rs.getInt("cycle")).put("risk", rs.getString("risk"))
                    .put("plots", rs.getInt("plots")).put("areaHa", rs.getDouble("area"));
            return null;
        }, project.id(), project.id());
        return out;
    }

    // ---- reviews

    void addReview(UUID plotId, String decision, String interpreter, String note) {
        int rows = update("""
                INSERT INTO review (plot_id, run_id, decision, interpreter, note)
                SELECT p.id, r.id, ?, ?, ? FROM plot p
                JOIN LATERAL (SELECT id FROM run WHERE project_id = p.project_id AND status = 'completed'
                              ORDER BY cycle DESC LIMIT 1) r ON true
                WHERE p.id = ?""", decision, interpreter, note, plotId);
        if (rows == 0) throw new ApiException(409, "not_analysed", "Unknown plot, or its project has no completed analysis");
    }

    // ---- plumbing

    static final class DbException extends RuntimeException {
        final String state;

        DbException(SQLException e) {
            super(e);
            this.state = e.getSQLState();
        }
    }

    private interface Work<T> {
        T run(Connection c) throws SQLException;
    }

    private <T> T transaction(Work<T> work) {
        try (Connection c = db.getConnection()) {
            c.setAutoCommit(false);
            try {
                T result = work.run(c);
                c.commit();
                return result;
            } catch (SQLException | RuntimeException e) {
                c.rollback();
                throw e;
            }
        } catch (SQLException e) {
            throw new DbException(e);
        }
    }

    private <T> List<T> query(String sql, Row<T> row, Object... args) {
        try (Connection c = db.getConnection(); PreparedStatement ps = c.prepareStatement(sql)) {
            bind(ps, args);
            List<T> out = new ArrayList<>();
            try (ResultSet rs = ps.executeQuery()) {
                while (rs.next()) out.add(row.read(rs));
            }
            return out;
        } catch (SQLException e) {
            throw new DbException(e);
        }
    }

    private int update(String sql, Object... args) {
        try (Connection c = db.getConnection(); PreparedStatement ps = c.prepareStatement(sql)) {
            bind(ps, args);
            return ps.executeUpdate();
        } catch (SQLException e) {
            throw new DbException(e);
        }
    }

    private static void bind(PreparedStatement ps, Object... args) throws SQLException {
        for (int i = 0; i < args.length; i++) ps.setObject(i + 1, args[i]);
    }

    private static String text(JsonNode node, String field) {
        return node.hasNonNull(field) ? node.path(field).asText() : null;
    }
}

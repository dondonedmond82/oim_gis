package org.oimgis;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.format.DateTimeFormatter;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** The rules a lot must meet between its preparation and its export. No database, no network. */
final class Trace {
    private static final int OLD_ANALYSIS_DAYS = 365;
    private static final Set<String> WARNINGS = Set.of("cleared_by_review", "point_only", "old_analysis",
            "plot_in_other_lots", "no_legal_ref", "demo_results");
    private static final DateTimeFormatter PG = DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm:ss[.SSSSSS][.SSSSS][.SSSS][.SSS][.SS][.S]x");

    private Trace() {}

    /** Which steps are possible from which status. An exported lot is closed for good. */
    static boolean allowed(String step, String status) {
        return switch (step) {
            case "revised" -> Set.of("draft", "blocked", "rejected").contains(status);
            case "checked" -> Set.of("draft", "blocked", "rejected", "checked").contains(status);
            case "validated", "rejected" -> status.equals("checked");
            case "exported" -> status.equals("validated");
            default -> false;
        };
    }

    /** What is wrong, or worth knowing, about one plot. Empty means nothing to report. */
    static List<String> plotFindings(JsonNode p, Instant now) {
        List<String> out = new ArrayList<>();
        String risk = p.path("risk").asText(""), decision = p.path("decision").asText("");
        if (!p.hasNonNull("risk")) return List.of("not_analysed");
        boolean reviewed = p.hasNonNull("decision");
        Instant analysed = time(p, "analysedAt"), checked = time(p, "reviewedAt");
        // Risk went up after a person looked at the plot: that review no longer answers the question.
        boolean outdated = reviewed && "worse".equals(p.path("change").asText()) && checked.isBefore(analysed);

        if (reviewed && decision.equals("forest_loss")) out.add("forest_loss_confirmed");
        else if (outdated) out.add("review_outdated");
        else if (!risk.equals("low")) {
            if (!reviewed) out.add(risk.equals("high") ? "high_unreviewed" : "info_unreviewed");
            else if (decision.equals("unclear")) out.add("review_unclear");
            else out.add("cleared_by_review");
        }
        if ("demo".equals(p.path("source").asText())) out.add("demo_results");
        if (analysed.isBefore(now.minus(OLD_ANALYSIS_DAYS, ChronoUnit.DAYS))) out.add("old_analysis");
        for (JsonNode issue : p.path("issues")) {
            if (issue.path("code").asText().equals("point_only")) out.add("point_only");
        }
        return out;
    }

    private static Instant time(JsonNode p, String field) {
        return p.hasNonNull(field) ? OffsetDateTime.parse(p.path(field).asText(), PG).toInstant() : Instant.EPOCH;
    }

    /**
     * Checks a whole lot.
     *
     * @param properties current state of each plot in the lot
     * @param elsewhere  codes of plots that also supply another lot for an overlapping harvest period
     */
    static ObjectNode check(Iterable<JsonNode> properties, List<String> elsewhere, boolean hasLegalRef, Instant now) {
        Map<String, ArrayNode> found = new LinkedHashMap<>();
        ArrayNode plots = Json.array();
        for (JsonNode p : properties) {
            String code = p.path("plotCode").asText();
            List<String> findings = plotFindings(p, now);
            findings.forEach(f -> found.computeIfAbsent(f, k -> Json.array()).add(code));
            ObjectNode seen = plots.addObject().put("plotCode", code);
            for (String f : List.of("areaHa", "risk", "decision", "interpreter", "reviewedAt", "analysedAt", "source")) {
                seen.set(f, p.path(f).isMissingNode() ? null : p.path(f));
            }
        }
        if (!elsewhere.isEmpty()) elsewhere.forEach(found.computeIfAbsent("plot_in_other_lots", k -> Json.array())::add);
        if (!hasLegalRef) found.put("no_legal_ref", Json.array());

        ObjectNode out = Json.object();
        ArrayNode findings = Json.array();
        boolean blocked = false;
        for (var e : found.entrySet()) {
            boolean warning = WARNINGS.contains(e.getKey());
            blocked |= !warning;
            findings.addObject().put("code", e.getKey()).put("level", warning ? "warning" : "blocking").set("plots", e.getValue());
        }
        out.put("blocked", blocked).put("demo", found.containsKey("demo_results"));
        out.set("findings", findings);
        out.set("plots", plots);
        return out;
    }

    private static final Pattern SIGNATURE = Pattern.compile("(.*) \\(([a-z0-9._-]+)\\)");

    /** Compares "Full Name (user.name)" by user name. Lots older than the accounts only have a typed name. */
    static boolean samePerson(String a, String b) {
        Matcher x = SIGNATURE.matcher(a), y = SIGNATURE.matcher(b);
        boolean signedA = x.matches(), signedB = y.matches();
        if (signedA && signedB) return x.group(2).equals(y.group(2));
        return normal(signedA ? x.group(1) : a).equals(normal(signedB ? y.group(1) : b));
    }

    private static String normal(String name) {
        return name.trim().replaceAll("\\s+", " ").toLowerCase();
    }

    /** Fingerprint of one line of history. The JSON array keeps the fields apart, whatever they contain. */
    static String hash(String lotId, int seq, String step, String status, String actor, String note, String data,
                       String at, String previous) {
        ArrayNode all = Json.array().add(lotId).add(seq).add(step).add(status).add(actor).add(note).add(data).add(at).add(previous);
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256")
                    .digest(all.toString().getBytes(StandardCharsets.UTF_8)));
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }
}

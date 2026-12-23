package org.oimgis;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.fasterxml.jackson.databind.node.ObjectNode;
import java.time.Instant;
import java.util.List;
import org.junit.jupiter.api.Test;

class TraceTest {
    private static final Instant NOW = Instant.parse("2026-12-23T08:00:00Z");

    private static ObjectNode plot(String risk, String decision) {
        ObjectNode p = Json.object().put("plotCode", "A").put("risk", risk).put("decision", decision).put("change", "same")
                .put("source", "whisp").put("analysedAt", "2026-12-20 10:00:00.12+00");
        if (decision != null) p.put("reviewedAt", "2026-12-21 10:00:00+00");
        return p;
    }

    private static List<String> find(ObjectNode p) {
        return Trace.plotFindings(p, NOW);
    }

    @Test
    void riskDecidesWhatIsNeeded() {
        assertEquals(List.of(), find(plot("low", null)));
        assertEquals(List.of("high_unreviewed"), find(plot("high", null)));
        assertEquals(List.of("info_unreviewed"), find(plot("more_info_needed", null)));
        assertEquals(List.of("not_analysed"), find(plot(null, null)));
    }

    @Test
    void aReviewCanClearOrBlock() {
        assertEquals(List.of("cleared_by_review"), find(plot("high", "no_forest_loss")));
        assertEquals(List.of("review_unclear"), find(plot("high", "unclear")));
        assertEquals(List.of("forest_loss_confirmed"), find(plot("low", "forest_loss")), "even when Whisp says low");
    }

    @Test
    void aReviewOlderThanAWorseResultNoLongerCounts() {
        ObjectNode p = plot("high", "no_forest_loss").put("change", "worse").put("reviewedAt", "2026-12-19 10:00:00+00");
        assertEquals(List.of("review_outdated"), find(p));
        assertEquals(List.of("cleared_by_review"), find(p.put("reviewedAt", "2026-12-21 10:00:00.5+01")));
    }

    @Test
    void warningsDoNotBlock() {
        ObjectNode p = plot("low", null).put("source", "demo").put("analysedAt", "2025-01-01 00:00:00+00");
        p.putArray("issues").addObject().put("code", "point_only");
        ObjectNode r = Trace.check(List.of(p), List.of("A"), false, NOW);
        assertFalse(r.path("blocked").asBoolean());
        assertTrue(r.path("demo").asBoolean());
        assertEquals(5, r.path("findings").size());
        assertTrue(Trace.check(List.of(p, plot("high", null)), List.of(), true, NOW).path("blocked").asBoolean());
    }

    @Test
    void stepsHappenInOrder() {
        assertTrue(Trace.allowed("checked", "draft"));
        assertFalse(Trace.allowed("validated", "draft"));
        assertFalse(Trace.allowed("validated", "blocked"));
        assertFalse(Trace.allowed("exported", "checked"));
        assertTrue(Trace.allowed("exported", "validated"));
        for (String step : List.of("revised", "checked", "validated", "rejected", "exported")) {
            assertFalse(Trace.allowed(step, "exported"));
        }
        assertFalse(Trace.allowed("revised", "validated"));
    }

    @Test
    void peopleAndFingerprints() {
        assertTrue(Trace.samePerson("Awa  Mensah ", "awa mensah"));
        String one = Trace.hash("l", 1, "checked", "checked", "a", "bc", "{}", "t", "");
        assertEquals(64, one.length());
        assertNotEquals(one, Trace.hash("l", 1, "checked", "checked", "ab", "c", "{}", "t", ""));
    }
}

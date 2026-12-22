package org.oimgis;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import org.junit.jupiter.api.Test;

class RulesTest {
    @Test
    void changeBetweenCycles() {
        assertEquals("new", Rules.change(null, "low"));
        assertEquals("worse", Rules.change("low", "high"));
        assertEquals("better", Rules.change("high", "more_info_needed"));
        assertEquals("same", Rules.change("low", "low"));
        assertEquals("none", Rules.change("low", null));
    }

    @Test
    void reviewPriority() {
        assertEquals(1, Rules.priority("high", "same", false));
        assertEquals(2, Rules.priority("more_info_needed", "worse", false));
        assertEquals(3, Rules.priority("more_info_needed", "new", false));
        assertEquals(0, Rules.priority("low", "new", false));
        assertEquals(0, Rules.priority("high", "same", true));
        assertEquals(1, Rules.priority("high", "worse", true), "got worse: look again");
    }

    @Test
    void csvCells() {
        assertEquals("'=1+1", Rules.csv("=1+1"));
        assertEquals("-3.5", Rules.csv(-3.5));
        assertEquals("\"a \"\"b\"\", c\"", Rules.csv("a \"b\", c"));
        assertEquals("", Rules.csv(null));
    }

    @Test
    void commodityChoosesRiskColumn() {
        assertEquals("risk_pcrop", Commodity.of("coffee").orElseThrow().riskColumn);
        assertEquals("risk_timber", Commodity.of("timber").orElseThrow().riskColumn);
        assertTrue(Commodity.of("gold").isEmpty());
    }
}

package org.oimgis;

import java.util.Arrays;
import java.util.Optional;

/** Whisp gives one risk column per type of production; this decides which one a project reads. */
public enum Commodity {
    COFFEE("risk_pcrop"),
    COCOA("risk_pcrop"),
    OIL_PALM("risk_pcrop"),
    RUBBER("risk_pcrop"),
    SOY("risk_acrop"),
    TIMBER("risk_timber");

    /** Column name in plot_result. A constant, so it is safe to place in SQL text. */
    public final String riskColumn;

    Commodity(String riskColumn) {
        this.riskColumn = riskColumn;
    }

    public String key() {
        return name().toLowerCase();
    }

    public static Optional<Commodity> of(String key) {
        return Arrays.stream(values()).filter(c -> c.key().equals(key)).findFirst();
    }
}

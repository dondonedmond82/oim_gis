package org.oimgis;

/** Small decisions the platform makes on top of the Whisp result. No database, no network. */
public final class Rules {
    private Rules() {}

    static int severity(String risk) {
        return switch (risk == null ? "" : risk) {
            case "low" -> 0;
            case "more_info_needed" -> 1;
            case "high" -> 2;
            default -> -1;
        };
    }

    /** How a plot moved between two monitoring cycles. */
    public static String change(String previous, String current) {
        int before = severity(previous), now = severity(current);
        if (now < 0) return "none";
        if (before < 0) return "new";
        return switch (Integer.signum(now - before)) {
            case 1 -> "worse";
            case -1 -> "better";
            default -> "same";
        };
    }

    /**
     * Order in which people should look at plots: 1 first, 0 means nothing to do.
     * A plot whose risk went up since the last cycle is looked at again even if it was reviewed before.
     */
    public static int priority(String risk, String change, boolean reviewed) {
        boolean worse = "worse".equals(change);
        if (severity(risk) <= 0 || (reviewed && !worse)) return 0;
        if ("high".equals(risk)) return 1;
        return worse ? 2 : 3;
    }

    /** CSV cell, quoted, and defused when a spreadsheet would run it as a formula. */
    public static String csv(Object value) {
        if (value == null) return "";
        String s = value.toString();
        if (!(value instanceof Number) && !s.isEmpty() && "=+-@\t\r".indexOf(s.charAt(0)) >= 0) s = "'" + s;
        return s.matches("(?s).*[\",\\r\\n;].*") ? '"' + s.replace("\"", "\"\"") + '"' : s;
    }
}

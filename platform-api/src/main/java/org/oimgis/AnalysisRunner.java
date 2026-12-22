package org.oimgis;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ArrayNode;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

/**
 * Moves analyses forward in the background. State is kept in the database, so a power cut or a restart
 * loses nothing, and a dropped connection only means the next attempt comes a few seconds later.
 */
final class AnalysisRunner {
    private static final long GIVE_UP_AFTER_SECONDS = 6 * 3600;

    private final Store store;
    private final GeoClient geo;

    AnalysisRunner(Store store, GeoClient geo) {
        this.store = store;
        this.geo = geo;
    }

    void start(int everySeconds) {
        Executors.newSingleThreadScheduledExecutor(r -> {
            Thread t = new Thread(r, "analysis-runner");
            t.setDaemon(true);
            return t;
        }).scheduleWithFixedDelay(this::tick, 1, everySeconds, TimeUnit.SECONDS);
    }

    void tick() {
        try {
            for (Store.Run run : store.activeRuns()) advance(run);
        } catch (RuntimeException e) {
            // Must not escape: the scheduler would silently stop.
            System.err.println("analysis-runner: " + e);
        }
    }

    private void advance(Store.Run run) {
        try {
            if (run.status().equals("submitting")) {
                ArrayNode plots = store.plotsForWhisp(run.projectId());
                JsonNode job = geo.submit(plots);
                store.submitted(run.id(), job.path("token").asText(), job.path("mode").asText(), plots.size());
                return;
            }
            JsonNode job = geo.job(run.token());
            switch (job.path("state").asText()) {
                case "completed" -> store.completed(run.id(), job.path("results"));
                case "failed" -> store.failed(run.id(), job.path("message").asText());
                default -> giveUpIfTooOld(run, "Whisp did not finish in time");
            }
        } catch (ApiException e) {
            boolean temporary = e.status >= 500 || e.status == 429;
            if (temporary) giveUpIfTooOld(run, e.getMessage());
            else store.failed(run.id(), e.getMessage());
        }
    }

    private void giveUpIfTooOld(Store.Run run, String reason) {
        if (run.ageSeconds() > GIVE_UP_AFTER_SECONDS) store.failed(run.id(), reason);
    }
}

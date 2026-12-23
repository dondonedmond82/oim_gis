package org.oimgis;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.io.IOException;
import java.net.URI;
import java.net.URLEncoder;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;

/** Talks to the Python geo-service. */
final class GeoClient {
    private final String baseUrl;
    // HTTP/1.1: uvicorn does not speak the HTTP/2 upgrade the Java client tries by default.
    private final HttpClient http = HttpClient.newBuilder()
            .version(HttpClient.Version.HTTP_1_1).connectTimeout(Duration.ofSeconds(5)).build();

    GeoClient(String baseUrl) {
        this.baseUrl = baseUrl;
    }

    String mode() {
        return get("/health").path("mode").asText();
    }

    JsonNode check(JsonNode featureCollection) {
        return post("/plots/check", featureCollection);
    }

    JsonNode submit(ArrayNode plots) {
        return post("/whisp/jobs", Json.object().set("plots", plots));
    }

    JsonNode job(String token) {
        return get("/whisp/jobs/" + URLEncoder.encode(token, StandardCharsets.UTF_8));
    }

    JsonNode agreement(ArrayNode rows) {
        return post("/stats/agreement", rows);
    }

    /** kind: overview, regression or clusters. */
    JsonNode analytics(String kind, ObjectNode body) {
        return post("/analytics/" + kind, body);
    }

    private JsonNode get(String path) {
        return send(HttpRequest.newBuilder(URI.create(baseUrl + path)).GET());
    }

    private JsonNode post(String path, JsonNode body) {
        return send(HttpRequest.newBuilder(URI.create(baseUrl + path))
                .header("Content-Type", "application/json")
                .POST(HttpRequest.BodyPublishers.ofString(body.toString())));
    }

    private JsonNode send(HttpRequest.Builder request) {
        try {
            HttpResponse<String> r = http.send(request.timeout(Duration.ofSeconds(90)).build(),
                    HttpResponse.BodyHandlers.ofString());
            JsonNode body = Json.MAPPER.readTree(r.body());
            if (r.statusCode() < 400) return body;
            // FastAPI errors carry "detail"; our own Whisp errors carry "code" and "message".
            JsonNode detail = body.path("detail");
            String message = body.hasNonNull("message") ? body.path("message").asText()
                    : detail.isTextual() ? detail.asText() : detail.toString();
            throw new ApiException(r.statusCode(), body.path("code").asText("geo_service_error"), message);
        } catch (IOException e) {
            throw new ApiException(503, "geo_service_unavailable", "The geo-service is not answering");
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new ApiException(503, "interrupted", "Interrupted");
        }
    }
}

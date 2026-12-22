package org.oimgis;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.JsonNode;
import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.Executors;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** A very small router on the JDK's own HTTP server: routes, JSON, errors and static files. */
final class Web {
    record Reply(int status, String type, byte[] body, String filename) {
        static Reply json(int status, JsonNode body) {
            return new Reply(status, "application/json", body.toString().getBytes(StandardCharsets.UTF_8), null);
        }

        static Reply file(String type, String text, String filename) {
            return new Reply(200, type, text.getBytes(StandardCharsets.UTF_8), filename);
        }
    }

    interface Handler {
        Reply handle(UUID id, JsonNode body);
    }

    private record Route(String method, Pattern path, Handler handler) {}

    private static final int MAX_BODY = 20 * 1024 * 1024;
    private static final Map<String, String> TYPES = Map.of("html", "text/html; charset=utf-8",
            "js", "text/javascript; charset=utf-8", "css", "text/css; charset=utf-8", "png", "image/png",
            "svg", "image/svg+xml", "geojson", "application/geo+json");

    private final List<Route> routes = new ArrayList<>();
    private final Path root;

    Web(Path root) {
        this.root = root.toAbsolutePath().normalize();
    }

    /** "{id}" in a path stands for a UUID. */
    Web on(String method, String path, Handler handler) {
        routes.add(new Route(method, Pattern.compile(path.replace(".", "\\.").replace("{id}", "([0-9a-fA-F-]{36})")), handler));
        return this;
    }

    void start(int port) throws IOException {
        HttpServer server = HttpServer.create(new InetSocketAddress(port), 0);
        server.setExecutor(Executors.newVirtualThreadPerTaskExecutor());
        server.createContext("/", this::serve);
        server.start();
    }

    private void serve(HttpExchange x) throws IOException {
        Reply reply;
        try {
            reply = dispatch(x);
        } catch (ApiException e) {
            reply = error(e.status, e.code, e.getMessage());
        } catch (Exception e) {
            e.printStackTrace();
            reply = error(500, "internal_error", "Unexpected error; see the server log");
        }
        try (x) {
            var h = x.getResponseHeaders();
            h.set("Content-Type", reply.type());
            h.set("X-Content-Type-Options", "nosniff");
            h.set("Cache-Control", "no-cache");
            h.set("Content-Security-Policy", "default-src 'self'; img-src 'self' data: https:; "
                    + "style-src 'self' 'unsafe-inline'; frame-ancestors 'none'");
            if (reply.filename() != null) {
                h.set("Content-Disposition", "attachment; filename=\"" + reply.filename() + "\"");
            }
            x.sendResponseHeaders(reply.status(), reply.body().length == 0 ? -1 : reply.body().length);
            x.getResponseBody().write(reply.body());
        }
    }

    private Reply dispatch(HttpExchange x) throws IOException {
        String path = x.getRequestURI().getPath();
        if (!path.startsWith("/api/")) return page(path);
        for (Route route : routes) {
            Matcher m = route.path().matcher(path);
            if (!route.method().equals(x.getRequestMethod()) || !m.matches()) continue;
            UUID id = m.groupCount() > 0 ? uuid(m.group(1)) : null;
            return route.handler().handle(id, route.method().equals("POST") ? body(x) : null);
        }
        return error(404, "not_found", "No such address");
    }

    private static UUID uuid(String text) {
        try {
            return UUID.fromString(text);
        } catch (IllegalArgumentException e) {
            throw new ApiException(404, "not_found", "No such address");
        }
    }

    private static JsonNode body(HttpExchange x) throws IOException {
        // Insisting on JSON also stops another website from posting here through the user's browser.
        String type = x.getRequestHeaders().getFirst("Content-Type");
        if (type == null || !type.startsWith("application/json")) {
            throw new ApiException(415, "json_required", "Send Content-Type: application/json");
        }
        byte[] bytes = x.getRequestBody().readNBytes(MAX_BODY + 1);
        if (bytes.length > MAX_BODY) throw new ApiException(413, "file_too_large", "The file is larger than 20 MB");
        try {
            JsonNode node = Json.MAPPER.readTree(bytes);
            if (node.isObject()) return node;
        } catch (JsonProcessingException ignored) {
            // same answer as below
        }
        throw new ApiException(400, "invalid_json", "The request is not a JSON object");
    }

    private Reply page(String path) throws IOException {
        Path file = root.resolve(path.equals("/") ? "index.html" : path.substring(1)).normalize();
        if (!file.startsWith(root) || !Files.isRegularFile(file)) return error(404, "not_found", "No such page");
        String name = file.getFileName().toString();
        String type = TYPES.getOrDefault(name.substring(name.lastIndexOf('.') + 1), "application/octet-stream");
        return new Reply(200, type, Files.readAllBytes(file), null);
    }

    private static Reply error(int status, String code, String message) {
        return Reply.json(status, Json.object().put("code", code).put("message", message));
    }
}

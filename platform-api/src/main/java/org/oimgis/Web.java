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
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.Executors;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** A very small router on the JDK's own HTTP server: routes, JSON, errors and static files. */
final class Web {
    record Reply(int status, String type, byte[] body, String filename, String cookie) {
        static Reply json(int status, JsonNode body) {
            return new Reply(status, "application/json", body.toString().getBytes(StandardCharsets.UTF_8), null, null);
        }

        static Reply file(String type, String text, String filename) {
            return new Reply(200, type, text.getBytes(StandardCharsets.UTF_8), filename, null);
        }

        Reply withCookie(String value) {
            return new Reply(status, type, body, filename, value);
        }
    }

    /** One request: the id in its address, its content and the person who sent it. */
    static final class Call {
        final UUID id;
        final JsonNode body;
        final Auth.User user;
        final String token;
        /** Set by the handler: what the activity log should name. */
        String detail = "";

        Call(UUID id, JsonNode body, Auth.User user, String token) {
            this.id = id;
            this.body = body;
            this.user = user;
            this.token = token;
        }
    }

    interface Handler {
        Reply handle(Call call);
    }

    /** Who may use an address. */
    record Access(boolean open, boolean beforePasswordChange, Set<String> anyOf) {
        /** No account needed. Only for signing in. */
        static final Access OPEN = new Access(true, true, Set.of());
        /** Any account, even one that still has to choose its password. */
        static final Access SELF = new Access(false, true, Set.of());
        /** Any account. */
        static final Access SIGNED_IN = new Access(false, false, Set.of());

        /** An account with at least one of these rights. */
        static Access any(String... permissions) {
            return new Access(false, false, Set.of(permissions));
        }
    }

    private record Route(String method, Pattern path, Access access, String action, Handler handler) {}

    static final String COOKIE = "oimgis_session";
    private static final int MAX_LOGIN_BODY = 4096;

    private static final int MAX_BODY = 20 * 1024 * 1024;
    private static final Map<String, String> TYPES = Map.of("html", "text/html; charset=utf-8",
            "js", "text/javascript; charset=utf-8", "css", "text/css; charset=utf-8", "png", "image/png",
            "svg", "image/svg+xml", "geojson", "application/geo+json");

    private final List<Route> routes = new ArrayList<>();
    private final Path root;

    private final Auth auth;

    Web(Path root, Auth auth) {
        this.auth = auth;
        this.root = root.toAbsolutePath().normalize();
    }

    Web get(String path, Access access, Handler handler) {
        return add("GET", path, access, null, handler);
    }

    /** action: the name in the activity log once the request has succeeded; null to leave it out. */
    Web post(String path, Access access, String action, Handler handler) {
        return add("POST", path, access, action, handler);
    }

    /** "{id}" in a path stands for a UUID. */
    private Web add(String method, String path, Access access, String action, Handler handler) {
        routes.add(new Route(method, Pattern.compile(path.replace(".", "\\.").replace("{id}", "([0-9a-fA-F-]{36})")),
                access, action, handler));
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
            if (reply.cookie() != null) h.set("Set-Cookie", reply.cookie());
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
            // Rights first: nothing is read from, or told to, someone who has none.
            String token = cookie(x);
            Auth.User user = route.access().open() ? null : allow(route.access(), auth.user(token));
            UUID id = m.groupCount() > 0 ? uuid(m.group(1)) : null;
            Call call = new Call(id, route.method().equals("POST") ? body(x, user == null ? MAX_LOGIN_BODY : MAX_BODY) : null, user, token);
            Reply reply = route.handler().handle(call);
            if (route.action() != null && user != null) auth.log(user.username(), route.action(), call.detail);
            return reply;
        }
        return error(404, "not_found", "No such address");
    }

    private static Auth.User allow(Access access, Auth.User user) {
        if (user == null) throw new ApiException(401, "sign_in", "Sign in first");
        if (user.mustChange() && !access.beforePasswordChange()) {
            throw new ApiException(403, "password_change_required", "Choose a new password first");
        }
        if (!access.anyOf().isEmpty() && access.anyOf().stream().noneMatch(user.permissions()::contains)) {
            throw new ApiException(403, "not_permitted", "Your account does not have this right");
        }
        return user;
    }

    private static String cookie(HttpExchange x) {
        for (String header : x.getRequestHeaders().getOrDefault("Cookie", List.of())) {
            for (String part : header.split(";")) {
                String[] kv = part.trim().split("=", 2);
                if (kv.length == 2 && kv[0].equals(COOKIE) && kv[1].matches("[0-9a-f]{64}")) return kv[1];
            }
        }
        return null;
    }

    private static UUID uuid(String text) {
        try {
            return UUID.fromString(text);
        } catch (IllegalArgumentException e) {
            throw new ApiException(404, "not_found", "No such address");
        }
    }

    private static JsonNode body(HttpExchange x, int max) throws IOException {
        // Insisting on JSON also stops another website from posting here through the user's browser.
        String type = x.getRequestHeaders().getFirst("Content-Type");
        if (type == null || !type.startsWith("application/json")) {
            throw new ApiException(415, "json_required", "Send Content-Type: application/json");
        }
        byte[] bytes = x.getRequestBody().readNBytes(max + 1);
        if (bytes.length > max) throw new ApiException(413, "file_too_large", "The file is larger than 20 MB");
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
        return new Reply(200, type, Files.readAllBytes(file), null, null);
    }

    private static Reply error(int status, String code, String message) {
        return Reply.json(status, Json.object().put("code", code).put("message", message));
    }
}

package org.oimgis;

import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.sql.Connection;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.time.Duration;
import java.time.Instant;
import java.util.Arrays;
import java.util.Base64;
import java.util.Collection;
import java.util.HexFormat;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.Semaphore;
import javax.crypto.SecretKeyFactory;
import javax.crypto.spec.PBEKeySpec;
import javax.sql.DataSource;

/** Accounts, passwords, sessions and the activity log. */
final class Auth extends Db {
    /** What an account can be allowed to do, and the page each right needs in order to make sense. */
    static final Map<String, String> PERMISSIONS = Map.of("view_map", "view_map", "manage_data", "view_map",
            "review_plots", "view_map", "view_analysis", "view_analysis", "view_trace", "view_trace",
            "prepare_lots", "view_trace", "validate_lots", "view_trace", "export_lots", "view_trace",
            "manage_users", "manage_users");

    record User(UUID id, String username, String fullName, Set<String> permissions, boolean mustChange) {
        /** How a person is written in histories. The user name never changes, so it identifies them for good. */
        String signature() {
            return fullName + " (" + username + ")";
        }
    }

    private record Failures(int count, Instant last) {}

    private static final Duration SESSION = Duration.ofHours(12), PAUSE = Duration.ofMinutes(5);
    private static final int MAX_FAILURES = 5, ITERATIONS = 600_000, MIN_PASSWORD = 10;
    private static final SecureRandom RANDOM = new SecureRandom();
    // Hashing is slow on purpose; this keeps a flood of attempts from taking every processor.
    private static final Semaphore HASHING = new Semaphore(Math.max(2, Runtime.getRuntime().availableProcessors()));
    private static final String NOBODY = hash("nobody");

    private final Map<String, Failures> failures = new ConcurrentHashMap<>();

    Auth(DataSource db) {
        super(db);
    }

    /** Creates the tables and, when nobody can manage accounts, the default administrator. */
    void prepare() throws IOException {
        try (InputStream in = Auth.class.getResourceAsStream("/db/accounts.sql")) {
            String sql = new String(in.readAllBytes(), StandardCharsets.UTF_8);
            transaction(c -> {
                try (Statement s = c.createStatement()) {
                    s.execute(sql);
                }
                if (managers(c) == 0) {
                    update(c, """
                            INSERT INTO app_user (username, full_name, password_hash, permissions, active, must_change)
                            VALUES ('admin', 'Administrateur', ?, ?, true, true)
                            ON CONFLICT (username) DO UPDATE SET password_hash = excluded.password_hash,
                                permissions = excluded.permissions, active = true, must_change = true""",
                            hash("admin"), array(c, PERMISSIONS.keySet()));
                    update(c, "DELETE FROM app_session WHERE user_id = (SELECT id FROM app_user WHERE username = 'admin')");
                    System.out.println("Default account ready: admin / admin. A new password is required at first sign-in.");
                }
                return null;
            });
        }
    }

    // ---- signing in and out

    /** Returns a new session key. The answer never says whether the user name or the password was wrong. */
    String login(String username, String password) {
        String name = username.trim().toLowerCase();
        Failures f = failures.get(name);
        if (f != null && f.count >= MAX_FAILURES && f.last.plus(PAUSE).isAfter(Instant.now())) {
            throw new ApiException(429, "too_many_attempts", "Too many attempts. Wait 5 minutes");
        }
        record Found(UUID id, String hash, boolean active) {}
        Found user = query("SELECT id, password_hash, active FROM app_user WHERE username = ?",
                rs -> new Found(rs.getObject(1, UUID.class), rs.getString(2), rs.getBoolean(3)), name).stream().findFirst()
                .orElse(new Found(null, NOBODY, false)); // same work, so timing does not reveal which names exist
        boolean ok = verify(password, user.hash) && user.active;
        if (!ok) {
            if (failures.size() > 10_000) failures.clear();
            failures.merge(name, new Failures(1, Instant.now()), (old, one) ->
                    new Failures(old.last.plus(PAUSE).isBefore(Instant.now()) ? 1 : old.count + 1, Instant.now()));
            log(user.id == null ? "?" : name, "login_failed", "");
            throw new ApiException(401, "bad_login", "Wrong user name or password");
        }
        failures.remove(name);
        byte[] key = new byte[32];
        RANDOM.nextBytes(key);
        String token = HexFormat.of().formatHex(key);
        transaction(c -> {
            update(c, "DELETE FROM app_session WHERE expires_at < now()");
            update(c, "INSERT INTO app_session VALUES (?, ?, now() + make_interval(secs => ?))", sha256(token), user.id,
                    (double) SESSION.toSeconds());
            return update(c, "UPDATE app_user SET last_login = now() WHERE id = ?", user.id);
        });
        log(name, "login", "");
        return token;
    }

    static long sessionSeconds() {
        return SESSION.toSeconds();
    }

    /** The person behind a session key, read again at each request so that a change of rights applies at once. */
    User user(String token) {
        if (token == null) return null;
        return query("""
                SELECT u.* FROM app_session s JOIN app_user u ON u.id = s.user_id
                WHERE s.token_hash = ? AND s.expires_at > now() AND u.active""", Auth::user, sha256(token)).stream().findFirst().orElse(null);
    }

    void logout(String token) {
        update("DELETE FROM app_session WHERE token_hash = ?", sha256(token));
    }

    void changePassword(User user, String token, String current, String next) {
        String stored = query("SELECT password_hash FROM app_user WHERE id = ?", rs -> rs.getString(1), user.id).get(0);
        if (!verify(current, stored)) throw new ApiException(400, "wrong_password", "The current password is not right");
        if (current.equals(next)) throw new ApiException(400, "same_password", "Choose a different password");
        checkPassword(next, user.username);
        String hash = hash(next);
        transaction(c -> {
            update(c, "UPDATE app_user SET password_hash = ?, must_change = false WHERE id = ?", hash, user.id);
            return update(c, "DELETE FROM app_session WHERE user_id = ? AND token_hash <> ?", user.id, sha256(token));
        });
    }

    // ---- accounts

    ArrayNode users() {
        ArrayNode out = Json.array();
        query("SELECT * FROM app_user ORDER BY active DESC, full_name", rs -> {
            ObjectNode n = view(user(rs)).put("id", rs.getString("id")).put("active", rs.getBoolean("active"))
                    .put("lastLogin", time(rs, "last_login")).put("createdAt", time(rs, "created_at"));
            out.add(n);
            return null;
        });
        return out;
    }

    static ObjectNode view(User u) {
        ObjectNode n = Json.object().put("username", u.username).put("fullName", u.fullName).put("mustChange", u.mustChange);
        ArrayNode p = n.putArray("permissions");
        u.permissions.forEach(p::add);
        return n;
    }

    void create(String username, String fullName, String password, Collection<String> permissions) {
        if (!username.matches("[a-z0-9][a-z0-9._-]{2,39}")) {
            throw new ApiException(400, "invalid_username", "3 to 40 characters: a-z, 0-9, dot, dash, underscore");
        }
        checkName(fullName);
        checkPassword(password, username);
        String hash = hash(password);
        try {
            transaction(c -> update(c, "INSERT INTO app_user (username, full_name, password_hash, permissions) VALUES (?, ?, ?, ?)",
                    username, fullName, hash, array(c, complete(permissions))));
        } catch (DbException e) {
            if ("23505".equals(e.state)) throw new ApiException(409, "username_taken", "This user name exists already");
            throw e;
        }
    }

    /** Returns the user name. An empty password leaves the current one. */
    String modify(UUID id, String fullName, Collection<String> permissions, boolean active, String password) {
        checkName(fullName);
        String name = query("SELECT username FROM app_user WHERE id = ?", rs -> rs.getString(1), id).stream().findFirst()
                .orElseThrow(() -> new ApiException(404, "user_not_found", "Account not found"));
        if (!password.isEmpty()) checkPassword(password, name);
        String hash = password.isEmpty() ? null : hash(password);
        transaction(c -> {
            update(c, "LOCK TABLE app_user IN SHARE ROW EXCLUSIVE MODE"); // two people removing each other's rights at once
            update(c, """
                    UPDATE app_user SET full_name = ?, permissions = ?, active = ?,
                        password_hash = coalesce(?, password_hash), must_change = must_change OR ? WHERE id = ?""",
                    fullName, array(c, complete(permissions)), active, hash, hash != null, id);
            if (managers(c) == 0) throw new ApiException(409, "last_manager", "At least one active account must manage users");
            if (!active || hash != null) update(c, "DELETE FROM app_session WHERE user_id = ?", id);
            return null;
        });
        return name;
    }

    private static int managers(Connection c) throws SQLException {
        return query(c, "SELECT count(*) FROM app_user WHERE active AND 'manage_users' = ANY (permissions)", rs -> rs.getInt(1)).get(0);
    }

    /** Refuses unknown rights and adds the page that each right needs. */
    static Set<String> complete(Collection<String> wanted) {
        Set<String> out = new TreeSet<>();
        for (String p : wanted) {
            if (!PERMISSIONS.containsKey(p)) throw new ApiException(400, "unknown_permission", "Unknown permission");
            out.add(p);
            out.add(PERMISSIONS.get(p));
        }
        return out;
    }

    private static void checkName(String name) {
        // Brackets are kept for the user name in signatures.
        if (name.isBlank() || name.length() > 80 || name.matches(".*[()\\p{Cntrl}].*")) {
            throw new ApiException(400, "invalid_fullName", "A name has 1 to 80 characters, without brackets");
        }
    }

    static void checkPassword(String password, String username) {
        if (password.length() < MIN_PASSWORD || password.length() > 200 || password.toLowerCase().contains(username)
                || password.chars().distinct().count() < 5) {
            throw new ApiException(400, "weak_password", "At least 10 varied characters, without the user name");
        }
    }

    // ---- activity

    void log(String username, String action, String detail) {
        update("INSERT INTO activity (username, action, detail) VALUES (?, ?, ?)", username, action,
                detail.length() > 300 ? detail.substring(0, 300) : detail);
    }

    ArrayNode activity() {
        ArrayNode out = Json.array();
        query("SELECT * FROM activity ORDER BY id DESC LIMIT 500", rs -> {
            out.addObject().put("at", time(rs, "at")).put("username", rs.getString("username"))
                    .put("action", rs.getString("action")).put("detail", rs.getString("detail"));
            return null;
        });
        return out;
    }

    // ---- helpers

    private static User user(ResultSet rs) throws SQLException {
        return new User(rs.getObject("id", UUID.class), rs.getString("username"), rs.getString("full_name"),
                new TreeSet<>(Arrays.asList((String[]) rs.getArray("permissions").getArray())), rs.getBoolean("must_change"));
    }

    private static String time(ResultSet rs, String column) throws SQLException {
        var t = rs.getTimestamp(column);
        return t == null ? null : t.toInstant().toString();
    }

    private static java.sql.Array array(Connection c, Collection<String> values) throws SQLException {
        return c.createArrayOf("text", values.toArray());
    }

    static String hash(String password) {
        byte[] salt = new byte[16];
        RANDOM.nextBytes(salt);
        Base64.Encoder b = Base64.getEncoder();
        return "pbkdf2-sha256$" + ITERATIONS + "$" + b.encodeToString(salt) + "$" + b.encodeToString(derive(password, salt, ITERATIONS));
    }

    static boolean verify(String password, String stored) {
        String[] p = stored.split("\\$");
        Base64.Decoder b = Base64.getDecoder();
        return password.length() <= 200
                && MessageDigest.isEqual(b.decode(p[3]), derive(password, b.decode(p[2]), Integer.parseInt(p[1])));
    }

    private static byte[] derive(String password, byte[] salt, int iterations) {
        HASHING.acquireUninterruptibly();
        try {
            return SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256")
                    .generateSecret(new PBEKeySpec(password.toCharArray(), salt, iterations, 256)).getEncoded();
        } catch (GeneralSecurityException e) {
            throw new IllegalStateException(e);
        } finally {
            HASHING.release();
        }
    }

    private static String sha256(String text) {
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(text.getBytes(StandardCharsets.UTF_8)));
        } catch (GeneralSecurityException e) {
            throw new IllegalStateException(e);
        }
    }
}
